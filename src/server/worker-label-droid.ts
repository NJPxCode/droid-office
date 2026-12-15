import { AuthenticationError, AutonomyLevel, ConnectionError, DroidInteractionMode, DroidMessageType, OutputFormatType, startDaemon, type ReasoningEffort } from '@factory/droid-sdk/node';
import type { WorkerTask } from '../shared/protocol.js';
import type { LabelEffort } from '../shared/worker-labels.js';
import { LabelModelError, labelValue } from './worker-label-model.js';

export type LabelRequest = { droid: string; model: string; effort: LabelEffort; system: string; prompt: string };
export type LabelReply = { task: WorkerTask } | { error: string };

async function generate({ droid, model, effort, system, prompt }: LabelRequest, signal: AbortSignal): Promise<WorkerTask> {
  signal.throwIfAborted();
  const daemon = await startDaemon({ execPath: droid, env: { ELECTRON_RUN_AS_NODE: '' } });
  const stop = () => daemon.disconnect();
  signal.addEventListener('abort', stop, { once: true });
  try {
    signal.throwIfAborted();
    const models = await daemon.models.list();
    const selected = models.find((m) => m.id === model && !m.disabled);
    if (!selected?.supportedReasoningEfforts?.includes(effort as ReasoningEffort)) throw new LabelModelError('The selected label model or reasoning effort is unavailable. Choose another in Settings.');
    const session = await daemon.sessions.create({
      cwd: process.cwd(),
      modelId: model,
      reasoningEffort: effort as ReasoningEffort,
      systemPrompt: `${system}\nUse only the supplied visible conversation text and previous subject. Never use tools. Return exactly JSON with string fields "name" and "summary".`,
      disableBuiltinSkills: true,
      mcpServers: [],
      autonomyLevel: AutonomyLevel.Off,
      interactionMode: DroidInteractionMode.Auto,
      autoRejectPermissionRequests: true,
      abortSignal: signal,
      tags: [{ name: 'droid-office-worker-label' }, { name: 'local-only' }],
    });
    try {
      if (session.settings.modelId !== model || session.settings.reasoningEffort !== effort) throw new LabelModelError('Droid did not select the requested label model and effort.');
      const [mcps, skills, tools] = await Promise.all([session.listMcpServers(), session.listSkills(), session.listTools()]);
      if (mcps.summary.total || skills.skills.length) throw new LabelModelError('The isolated label session unexpectedly loaded MCP servers or skills.');
      await session.updateSettings({ disabledToolIds: tools.map((tool) => tool.id) });
      if ((await session.listTools()).some((tool) => tool.allowed && tool.id !== 'ToolSearch')) throw new LabelModelError('Droid could not disable tools for the label session.');
      const stream = session.stream(prompt, {
        abortSignal: signal,
        outputFormat: {
          type: OutputFormatType.JsonSchema,
          schema: { type: 'object', properties: { name: { type: 'string' }, summary: { type: 'string' } }, required: ['name', 'summary'], additionalProperties: false },
        },
      });
      let bytes = 0;
      let task: WorkerTask | undefined;
      for await (const message of stream) {
        bytes += Buffer.byteLength(JSON.stringify(message));
        if (bytes > 4 * 1024 * 1024) throw new LabelModelError('Droid label output exceeded the limit.');
        if (message.type === DroidMessageType.ToolCall) throw new LabelModelError('The label model attempted a tool call. No label was published.');
        if (message.type !== DroidMessageType.Result) continue;
        if (!message.success) throw new LabelModelError('The label model did not finish successfully.');
        if (message.messages.some((m) => m.type === 'hook' || m.type === DroidMessageType.ToolCall)) throw new LabelModelError('The label session unexpectedly ran a hook or tool.');
        task = labelValue(message.structuredOutput);
      }
      if (!task) throw new LabelModelError('The label model returned no result.');
      await session.waitForBackgroundWork({ abortSignal: signal });
      return task;
    } finally {
      await session.close().catch(() => {});
    }
  } finally {
    signal.removeEventListener('abort', stop);
    daemon.disconnect();
  }
}

function failure(error: unknown): string {
  if (error instanceof LabelModelError) return error.message;
  if (error instanceof AuthenticationError) return 'The label session could not authenticate. Check the Factory API key in Settings.';
  if (error instanceof ConnectionError) {
    if (error.metadata?.minimumDroidVersion) return 'Update Droid to use worker labels.';
    return 'The isolated Droid process could not start or stopped unexpectedly. Check the local Droid installation.';
  }
  return 'Worker label generation failed. Check the Factory connection and selected model.';
}

const controller = new AbortController();
process.once('disconnect', () => controller.abort());
process.once('message', async (request: LabelRequest) => {
  let reply: LabelReply;
  try {
    reply = { task: await generate(request, controller.signal) };
  } catch (error) {
    reply = { error: failure(error) };
  }
  if (process.connected) {
    process.send?.(reply);
    process.disconnect?.();
  }
});
