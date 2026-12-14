import type { WorkerAsk } from '../../shared/protocol.js';
export function permissionAsk(tool: string, input: unknown, sub: boolean): Extract<WorkerAsk, { kind: 'permission' }> {
  const i = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
  const command = str(i.command, 2000);
  const file = str(i.file_path ?? i.path, 1000);
  const risk = str(i.riskLevel ?? i.risk_level, 20);
  const summary = str(i.summary ?? i.description ?? i.title, 300);
  return { kind: 'permission', tool, ...(command ? { command } : {}), ...(file ? { file } : {}), ...(risk ? { risk } : {}), ...(summary ? { summary } : {}), ...(sub ? { sub: true as const } : {}) };
}
export function describeTool(payload: any): string {
  const name = payload?.tool_name ?? 'tool';
  const input = payload?.tool_input ?? {};
  const detail = input.command ?? input.file_path ?? input.pattern ?? input.url ?? input.description ?? '';
  return truncate(detail ? `${name}: ${detail}` : String(name), 80);
}
export function truncate(s: string, n: number) {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}
