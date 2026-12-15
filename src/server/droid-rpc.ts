import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { DroidServerMethod, FACTORY_PROTOCOL_VERSION, inspectJsonRpcEnvelope, JSONRPC_VERSION, LEGACY_FACTORY_API_VERSION } from '@factory/droid-sdk/node';
const DROID_ASK_TIMEOUT_MS = 20_000;
const DROID_ASK_MAX_OUTPUT = 4 * 1024 * 1024;
export const DROID_LIST = { models: DroidServerMethod.LIST_MODELS, commands: DroidServerMethod.LIST_COMMANDS, skills: DroidServerMethod.LIST_SKILLS } as const;
type ListMethod = (typeof DROID_LIST)[keyof typeof DROID_LIST];

// Discovery must work with CLI sign-in alone and see project commands and skills without opening a session.
export async function askDroid(command: string, cwd: string, methods: readonly ListMethod[], timeoutMs = DROID_ASK_TIMEOUT_MS): Promise<unknown[]> {
  const ids = methods.map((_, i) => `office-${i}`);
  const results = new Map<string, unknown>();
  const child = spawn(command, ['exec', '--input-format', 'stream-jsonrpc', '--output-format', 'stream-jsonrpc'], { cwd, stdio: ['pipe', 'pipe', 'ignore'] });
  let bytes = 0;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<unknown[]>((resolve, reject) => {
      const exited = () => reject(new Error('droid exited without answering'));
      child.once('error', reject);
      child.stdin.once('error', exited);
      child.stdout.once('error', reject);
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > DROID_ASK_MAX_OUTPUT) reject(new Error('droid output exceeded the limit'));
      });
      const lines = createInterface({ input: child.stdout });
      lines.once('close', exited);
      lines.once('error', reject);
      lines.on('line', (line) => {
        let raw: unknown;
        try {
          raw = JSON.parse(line);
        } catch {
          return;
        }
        const { envelope } = inspectJsonRpcEnvelope(raw);
        if (envelope?.type !== 'response' || typeof envelope.id !== 'string' || !ids.includes(envelope.id) || results.has(envelope.id)) return;
        results.set(envelope.id, envelope.error ? undefined : envelope.result);
        if (results.size === ids.length) resolve(ids.map((id) => results.get(id)));
      });
      for (const [i, method] of methods.entries()) {
        const params = method === DROID_LIST.models ? { includeDisabled: true } : {};
        const request = { factoryApiVersion: LEGACY_FACTORY_API_VERSION, factoryProtocolVersion: FACTORY_PROTOCOL_VERSION, type: 'request', jsonrpc: JSONRPC_VERSION, id: ids[i], method, params };
        child.stdin.write(`${JSON.stringify(request)}\n`);
      }
      timer = setTimeout(() => reject(new Error('droid did not answer in time')), timeoutMs);
    });
  } finally {
    clearTimeout(timer);
    child.kill('SIGKILL');
  }
}
