import type { Menu } from './asks.js';
import type { WorkerAction, WorkerStatus } from './protocol.js';
import { toolAction } from './actions.js';
export type CloudWorker = {
  computerId: string;
  computerName: string;
  provider?: string;
  cwd?: string;
  autonomy: CloudAutonomy;
  error?: string;
  modelMismatchWarned?: boolean;
  environmentId?: string;
  environmentName?: string;
  instance?: boolean;
  intro?: boolean;
  catchUp?: boolean;
  menu?: Menu;
};
export type CloudHire = { computerId?: string; environmentId?: string; cwd?: string };
export type SshWorker = { computerId: string; computerName: string; provider?: string; cwd?: string; remoteUser?: string; environmentId?: string; environmentName?: string; instance?: boolean };
export function cloudHire(pick: { computerId: string; environmentId?: string; cwd: string }): CloudHire {
  const cwd = pick.cwd.trim();
  return { ...(pick.environmentId ? { environmentId: pick.environmentId } : { computerId: pick.computerId }), ...(cwd ? { cwd } : {}) };
}
export type FactoryCloudState = { fetchedAt: number; error?: string };
export const emptyCloud = (): FactoryCloudState => ({ fetchedAt: 0 });
export type CloudAutonomy = 'off' | 'low' | 'medium' | 'high';
export const officeAutonomy = (_agentArgs?: readonly string[]): CloudAutonomy => 'high';
export type CloudComputer = { id: string; name: string; providerType: string; status: string; remoteUser?: string };
export const canHost = (c: Pick<CloudComputer, 'status'>) => c.status === 'active';
export const computerHome = (c: Pick<CloudComputer, 'providerType' | 'remoteUser'>): string | undefined => (c.providerType === 'byom' || !c.remoteUser || !/^[\w.-]+$/.test(c.remoteUser) ? undefined : `/home/${c.remoteUser}`);
const CWD_MAX = 4096;
export function sessionCwd(typed: string, c: Pick<CloudComputer, 'name' | 'providerType' | 'remoteUser'>): { cwd?: string } | string {
  const t = typed.trim();
  if (!t || t === '~' || t === '~/') return {};
  if (t.length > CWD_MAX) return 'That folder is too long';
  if (/\p{Cc}/u.test(t)) return 'That folder has control characters in it';
  if (t.startsWith('~/')) {
    const home = computerHome(c);
    return !home ? `Type the full path on ${c.name}, or leave the folder empty for its home folder` : { cwd: `${home}/${t.slice(2).replace(/\/+$/, '')}` };
  }
  return !t.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(t) ? `Type the full path on ${c.name} (or ~/…), or leave it empty for its home folder` : { cwd: t };
}
export const cloudSessionUrl = (sessionId: string) => `https://app.factory.ai/sessions/${encodeURIComponent(sessionId)}`;
export const cloudBadge = (c: Pick<CloudWorker, 'computerName' | 'environmentName'>) => `☁ ${c.environmentName || c.computerName}`;
export const sshWhere = (s: Pick<SshWorker, 'computerName' | 'environmentName'>) => s.environmentName || s.computerName;
export type WorkerPlace = { kind: 'cloud' | 'ssh'; host: string; title: string };
export function workerPlace(w: { cloud?: CloudWorker; ssh?: SshWorker }): WorkerPlace | undefined {
  if (w.cloud) {
    const host = w.cloud.environmentName || w.cloud.computerName;
    return { kind: 'cloud', host, title: `Runs on ${host}, a Factory computer` };
  }
  if (w.ssh) {
    const host = sshWhere(w.ssh);
    return { kind: 'ssh', host, title: `Runs on ${host} over SSH` };
  }
  return undefined;
}
export function sshSendHomeCopy(name: string, ssh: Pick<SshWorker, 'computerName' | 'environmentName' | 'instance'>): string {
  const where = ssh.computerName || 'its computer';
  if (ssh.instance) return `${name} leaves the desk, and the computer the office started for it from ${ssh.environmentName || 'its Environment'} (${where}) is deleted.`;
  return `This stops ${name}'s remote Droid CLI on ${where} and frees the desk. Its checkout and Droid session stay there.`;
}
export type CloudTurn = { sentAt?: number; countAtSend?: number; seenBusy?: boolean; replyBy?: number; replyAfter?: number; backgroundSince?: number; completedAt?: number };
export const CLOCK_SKEW_MS = 2000;
export const SEND_SETTLE_MS = 90_000;
export const CLOUD_INSTANCE_MAX_MS = 4 * 60_000;
export const CLOUD_HIRE_CONFIRM_MS = CLOUD_INSTANCE_MAX_MS + 2 * 60_000;
export function cloudStatus(session: { status: string; messageCount?: number }, turn: CloudTurn, now: number): { status?: WorkerStatus; turn: CloudTurn } {
  if (session.status === 'running' || session.status === 'pending') return { status: 'working', turn: { ...turn, seenBusy: true } };
  if (session.status !== 'idle') return { turn };
  if (turn.sentAt !== undefined) return turn.seenBusy || now - turn.sentAt >= SEND_SETTLE_MS ? { status: 'done', turn: {} } : { status: 'working', turn };
  return turn.seenBusy ? { status: 'done', turn: {} } : { turn };
}
export function answeredByAssistant(messages: readonly unknown[], since?: number): boolean {
  const m = messages.find((x) => x && typeof x === 'object') as { role?: unknown; createdAt?: unknown } | undefined;
  if (m?.role !== 'assistant') return false;
  const at = Number(m.createdAt);
  return since === undefined || !Number.isFinite(at) || at >= since;
}
type RawBlock = { type?: unknown; name?: unknown; input?: unknown; text?: unknown };
export function toolActivity(name: string, input: unknown): string {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const detail = [i.command, i.file_path, i.path, i.pattern, i.url, i.query, i.description, i.summary].find((v) => typeof v === 'string' && v.trim());
  const line = detail ? `${name}: ${String(detail).replace(/\s+/g, ' ').trim()}` : name;
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}
export function latestTool(messages: readonly unknown[]): { activity: string; action?: WorkerAction } | undefined {
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    const { role, content } = m as { role?: unknown; content?: unknown };
    if (role !== 'assistant' || !Array.isArray(content)) continue;
    const calls = (content as RawBlock[]).filter((b) => b && b.type === 'tool_use' && typeof b.name === 'string');
    const call = calls.at(-1);
    if (!call) return undefined;
    const name = call.name as string;
    return { activity: toolActivity(name, call.input), action: toolAction(name, call.input) };
  }
  return undefined;
}
export function latestReply(messages: readonly unknown[]): string | undefined {
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    const { role, content } = m as { role?: unknown; content?: unknown };
    if (role !== 'assistant' || !Array.isArray(content)) continue;
    const text = (content as RawBlock[])
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text as string)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (text) return text;
  }
  return undefined;
}
