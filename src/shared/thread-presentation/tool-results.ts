import { toolLeaf as leaf } from '../thread-diff.js';
import type { ThreadEntry } from '../worker-thread.js';
export function scriptFailureCause(entry: ThreadEntry, children: ThreadEntry[]): string | undefined {
  const lines = entry.output?.trim().split('\n') ?? [];
  if (lines.length !== 2 || !/^\[Script failed · .* · after call \d+ \(.+\) · log: .+]$/.test(lines[0])) return;
  try {
    const result = JSON.parse(lines[1]);
    if (Object.keys(result).sort().join(',') !== 'error,status,toolCallId') return;
    if (result.status !== 'failed' || result.toolCallId !== entry.id.replace(/^tool:/, '')) return;
    return children.find((child) => child.error && child.output?.trim() && result.error === `Error: tools.${child.name}: ${child.output.trim()}`)?.id;
  } catch {
    return;
  }
}
export function scriptChildren(source: ThreadEntry[], at: number): ThreadEntry[] {
  const scriptId = source[at]?.id;
  if (scriptId) {
    const owned = source.filter((entry) => entry.kind === 'tool' && entry.scriptId === scriptId);
    if (owned.length) return owned;
  }
  const following = source.slice(at + 1);
  const nextScript = following.findIndex((entry) => entry.kind === 'tool' && leaf(entry.name) === 'script');
  return (nextScript < 0 ? following : following.slice(0, nextScript)).filter((entry) => entry.kind === 'tool');
}
const byUser = /^(?:Error: )?tool execution (?:was )?(?:cancelled|canceled|interrupted|aborted) by (?:the )?user$/i;
export function lateResults(entries: readonly ThreadEntry[]): Set<string> {
  const late = new Set<string>();
  const end = (entries.at(-1)?.seq ?? 0) + 1;
  for (const [at, entry] of entries.entries()) {
    const result = entry.resultSeq;
    if (entry.kind !== 'tool' || !entry.error || result === undefined || !byUser.test(entry.output?.trim() ?? '')) continue;
    if (result > end) late.add(entry.id);
    for (let next = at + 1; next < entries.length && entries[next].seq < result && !late.has(entry.id); next++) {
      const other = entries[next];
      if (other.kind === 'text' || other.kind === 'notice' || (other.kind === 'tool' && leaf(other.name) === 'script')) late.add(entry.id);
    }
  }
  return late;
}
export function ownerCancellations(source: ThreadEntry[], late: Set<string>): { ids: Set<string>; causes: Map<string, string> } {
  const marked = source.filter((entry) => entry.kind === 'tool' && entry.error && byUser.test(entry.output?.trim() ?? ''));
  const ids = new Set(marked.filter((entry) => !late.has(entry.id)).map((entry) => entry.id));
  const causes = new Map<string, string>();
  for (const [at, entry] of source.entries()) {
    if (leaf(entry.name) !== 'script' || !marked.includes(entry)) continue;
    const children = scriptChildren(source, at);
    const failed = children.find((child) => child.error && !ids.has(child.id));
    if (failed?.output?.trim() === 'Tool execution was interrupted') ids.delete(entry.id);
    const cause = ids.has(entry.id) ? children.find((child) => ids.has(child.id)) : failed;
    if (cause) causes.set(entry.id, cause.id);
  }
  return { ids, causes };
}
