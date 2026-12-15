import { fork } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WorkerTask } from '../shared/protocol.js';
import { LABEL_TEXT_CHARS, parseLabelEndpointUrl, type WorkerLabelSettings } from '../shared/worker-labels.js';
import { DROID_SETTINGS_PATH } from './droid-models.js';
import type { LabelRequest, LabelReply } from './worker-label-droid.js';
import { runAsNode } from './worker-runtime/process.js';
export type LabelInput = { text: string; previousSubject?: string };
export class LabelModelError extends Error {}
export function parseLabel(text: string): WorkerTask {
  let value: unknown;
  try {
    value = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
  } catch {
    throw new LabelModelError('The label model returned invalid JSON.');
  }
  return labelValue(value);
}
export function labelValue(value: unknown): WorkerTask {
  const v = value as Partial<WorkerTask> | null;
  const line = (s: unknown, max: number) =>
    typeof s === 'string'
      ? s
          .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
          .trim()
          .slice(0, max)
      : '';
  const name = line(v?.name, 60);
  const summary = line(v?.summary, 140);
  if (!name || !summary) throw new LabelModelError('The label model did not return a subject and summary.');
  return { name, summary, generated: true };
}
export function labelEnvironment(base: NodeJS.ProcessEnv, home: string, key: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(base)) {
    if (value === undefined) continue;
    env[name] = /^(NEBULA_|DROID_OFFICE_|ELECTRON_|VSCODE_)/.test(name) || ['NO_COLOR', 'FORCE_COLOR', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'NODE_OPTIONS', 'PWD', 'OLDPWD'].includes(name) ? '' : value;
  }
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, 'config'),
    XDG_DATA_HOME: path.join(home, 'data'),
    XDG_STATE_HOME: path.join(home, 'state'),
    XDG_CACHE_HOME: path.join(home, 'cache'),
    FACTORY_API_KEY: key,
  };
}
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return void work.catch(() => {}), Promise.reject(new LabelModelError('Worker label generation was cancelled or timed out.'));
  return new Promise((resolve, reject) => {
    const abort = () => reject(new LabelModelError('Worker label generation was cancelled or timed out.'));
    void (signal.addEventListener('abort', abort, { once: true }), work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort)));
  });
}
export type LabelModelOptions = {
  droid: () => string | null;
  key: () => string | undefined;
  endpointApiKey?: (settings: WorkerLabelSettings) => string | undefined;
  fetch?: typeof globalThis.fetch;
  system: () => string;
  settingsPath?: string;
};
const MAX_ENDPOINT_RESPONSE_BYTES = 256 * 1024;
export function extractCompletionLabel(raw: string): WorkerTask {
  const cleaned = raw.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '').trim();
  try {
    return parseLabel(cleaned);
  } catch (err) {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) return parseLabel(cleaned.slice(start, end + 1));
    throw err;
  }
}
function endpointStatusError(status: number, hasKey: boolean, hasEffort: boolean): string {
  if (status === 401 || status === 403) return hasKey ? `The label endpoint rejected the API key (HTTP ${status}). Check the key in Settings.` : `The label endpoint requires an API key (HTTP ${status}). Add one in Settings.`;
  if (status === 404) return 'Endpoint or model not found (HTTP 404). Check the endpoint URL and model slug.';
  if (status === 400 || status === 422)
    return hasEffort
      ? `The label endpoint rejected the request (HTTP ${status}). Check the model slug, or set Reasoning effort to Provider default.`
      : `The label endpoint rejected the request (HTTP ${status}). Check the endpoint URL and model slug.`;
  if (status === 429) return 'The label endpoint rate-limited the request (HTTP 429). Worker labels will retry.';
  return status >= 500 ? `The label endpoint returned a server error (HTTP ${status}). Worker labels will retry.` : `The label endpoint returned HTTP ${status}.`;
}
async function readBoundedText(res: Response, signal: AbortSignal): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const onAbort = () => void reader.cancel().catch(() => {});
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    while (true) {
      const { done, value } = await abortable(reader.read(), signal);
      if (done) break;
      if (!value) continue;
      bytes += value.byteLength;
      if (bytes > MAX_ENDPOINT_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        throw new LabelModelError('The label endpoint exceeded its 256 KiB response limit.');
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
export async function openAiLabel(
  input: LabelInput,
  settings: WorkerLabelSettings,
  apiKey: string | undefined,
  system: string,
  cancelled: AbortSignal,
  timeoutMs = 45_000,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<WorkerTask> {
  const resolved = parseLabelEndpointUrl(settings.baseUrl);
  if ('error' in resolved) throw new LabelModelError(resolved.error);
  if (!settings.model?.trim()) throw new LabelModelError('Enter a model slug for the label endpoint.');
  const signal = AbortSignal.any([cancelled, AbortSignal.timeout(timeoutMs)]);
  if (signal.aborted) throw new LabelModelError('Worker label generation was cancelled or timed out.');
  const headers: Record<string, string> = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (apiKey) {
    if (/[\p{Cc}\p{Cf}]/u.test(apiKey)) throw new LabelModelError('Enter a valid API key without control characters.');
    headers.Authorization = `Bearer ${apiKey}`;
  }
  const body: Record<string, unknown> = {
    model: settings.model.trim(),
    messages: [
      { role: 'system', content: `${system}\nUse only the supplied visible conversation text and previous subject. Never use tools. Return only a JSON object with string fields "name" and "summary".` },
      { role: 'user', content: JSON.stringify({ ...(input.previousSubject ? { previousSubject: input.previousSubject.slice(0, 60) } : {}), conversation: input.text.slice(-LABEL_TEXT_CHARS) }) },
    ],
    stream: false,
    ...(settings.endpointEffort ? { reasoning_effort: settings.endpointEffort } : {}),
  };
  let res: Response;
  try {
    res = await fetchImpl(resolved.completionsUrl, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal });
  } catch (error) {
    if (error instanceof LabelModelError) throw error;
    if (signal.aborted) throw new LabelModelError('Worker label generation was cancelled or timed out.');
    const detail = `${String(error)} ${String((error as { cause?: unknown })?.cause ?? '')}`;
    if (/redirect/i.test(detail)) throw new LabelModelError('The label endpoint returned a redirect. Enter the final endpoint URL directly.');
    throw new LabelModelError(`Could not reach the label endpoint (${resolved.host}). Check that the server is running and the URL is right.`);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new LabelModelError(endpointStatusError(res.status, !!apiKey, !!settings.endpointEffort));
  }
  let rawText: string;
  try {
    rawText = await readBoundedText(res, signal);
  } catch (error) {
    if (error instanceof LabelModelError) throw error;
    throw new LabelModelError(signal.aborted ? 'Worker label generation was cancelled or timed out.' : 'Failed while reading the label endpoint response.');
  }
  let payload: unknown;
  try {
    payload = JSON.parse(rawText);
  } catch {
    throw new LabelModelError('The label endpoint did not return valid JSON. Check that the URL points to an OpenAI-compatible completions endpoint.');
  }
  const envelope = payload as { error?: unknown; choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown } }> } | null;
  if (envelope?.error) throw new LabelModelError('The label endpoint returned an error response. Check the model slug and API key.');
  const choice = Array.isArray(envelope?.choices) ? envelope.choices[0] : undefined;
  const rawContent = choice?.message?.content;
  let content = '';
  if (typeof rawContent === 'string') content = rawContent;
  else if (Array.isArray(rawContent))
    content = rawContent
      .filter((part): part is { type?: unknown; text: string } => !!part && typeof part === 'object' && (part.type === 'text' || part.type === undefined) && typeof (part as { text?: unknown }).text === 'string')
      .map((part) => part.text)
      .join('\n');
  if (!content.trim()) throw new LabelModelError(choice?.finish_reason === 'length' ? 'The label model ran out of output tokens before returning a label.' : 'The label endpoint returned an empty completion.');
  return extractCompletionLabel(content);
}
export class WorkerLabelModel {
  constructor(private options: LabelModelOptions) {}
  async generate(input: LabelInput, settings: WorkerLabelSettings, cancelled: AbortSignal): Promise<WorkerTask> {
    if (settings.implementation === 'openai') return openAiLabel(input, settings, this.options.endpointApiKey?.(settings), this.options.system(), cancelled, 45_000, this.options.fetch);
    const droid = this.options.droid();
    const key = this.options.key();
    if (!droid || !path.isAbsolute(droid)) throw new LabelModelError('Install Droid to generate worker labels.');
    if (!key) throw new LabelModelError('Connect a Factory API key in Settings to generate worker labels.');
    const signal = AbortSignal.any([cancelled, AbortSignal.timeout(45_000)]);
    if (signal.aborted) throw new LabelModelError('Worker label generation was cancelled or timed out.');
    const home = await mkdtemp(path.join(os.tmpdir(), 'office-worker-label-'));
    try {
      signal.throwIfAborted();
      const isolated: Record<string, unknown> = { hooksDisabled: true, cloudSessionSync: false };
      if (settings.model.startsWith('custom:')) {
        const saved = JSON.parse(await readFile(this.options.settingsPath ?? DROID_SETTINGS_PATH, 'utf8')) as { customModels?: { id?: string }[] };
        const selected = saved.customModels?.find((m) => m.id === settings.model);
        if (!selected) throw new LabelModelError('The selected custom label model is no longer configured.');
        isolated.customModels = [selected];
      }
      await mkdir(path.join(home, '.factory'), { mode: 0o700 });
      await writeFile(path.join(home, '.factory', 'settings.json'), JSON.stringify(isolated), { mode: 0o600 });
      const request: LabelRequest = {
        droid,
        model: settings.model,
        effort: settings.effort,
        system: this.options.system(),
        prompt: JSON.stringify({ previousSubject: input.previousSubject?.slice(0, 60), conversation: input.text.slice(-LABEL_TEXT_CHARS) }),
      };
      signal.throwIfAborted();
      // startDaemon inherits process.cwd(), and disconnect() returns before its last HOME writes.
      // Let a dedicated Node process own that cwd and drain the daemon before removing the directory.
      const ext = path.extname(fileURLToPath(import.meta.url));
      const child = fork(new URL(`./worker-label-droid${ext}`, import.meta.url), {
        cwd: home,
        detached: process.platform !== 'win32',
        env: { ...labelEnvironment(process.env, home, key), ...(runAsNode().sh ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
        execArgv: ext === '.ts' ? ['--import', import.meta.resolve('tsx')] : [],
        stdio: 'ignore',
      });
      return await new Promise<WorkerTask>((resolve, reject) => {
        let reply: LabelReply | undefined;
        let force: NodeJS.Timeout | undefined;
        const abort = () => {
          if (child.connected) child.disconnect();
          // startDaemon has no abort signal. A stalled startup must not hold a scheduler slot until its own timeout.
          force = setTimeout(() => {
            if (process.platform === 'win32' || !child.pid) child.kill('SIGKILL');
            else {
              try {
                process.kill(-child.pid, 'SIGKILL');
              } catch {
                // The process group already exited.
              }
            }
          }, 3000);
        };
        signal.addEventListener('abort', abort, { once: true });
        child.once('message', (message: LabelReply) => {
          reply = message;
        });
        child.once('error', reject);
        // Parent-initiated IPC disconnect can suppress 'close'; the helper has no stdio pipes to drain.
        child.once('exit', (code) => {
          clearTimeout(force);
          signal.removeEventListener('abort', abort);
          if (signal.aborted || code !== 0 || !reply) reject(new LabelModelError('The isolated label process stopped unexpectedly.'));
          else if ('error' in reply) reject(new LabelModelError(reply.error));
          else resolve(reply.task);
        });
        child.send(request);
      });
    } catch (error) {
      if (signal.aborted) throw new LabelModelError('Worker label generation was cancelled or timed out.');
      if (error instanceof LabelModelError) throw error;
      throw new LabelModelError('Worker label generation failed. Check the Factory connection and selected model.');
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }
}
