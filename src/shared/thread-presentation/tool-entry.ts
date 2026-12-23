import { toolLeaf as leaf } from '../thread-diff.js';
import type { ThreadEntry } from '../worker-thread.js';
import { str } from './format.js';
import type { ThreadArgumentsRef } from './types.js';
export const bookkeeping = new Set(['todowrite', 'todoread', 'toolsearch', 'skill', 'todo_write', 'todo_read', 'update_plan', 'waitforscript', 'taskoutput']);
export const isMemoryTool = (rawName = '') => {
  const lower = rawName.toLowerCase();
  return lower === 'memory' || lower.startsWith('memory__') || lower.startsWith('mcp__memory__');
};
export function argumentsOf(entry: ThreadEntry): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(entry.input ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
export function threadArguments(entry: ThreadEntry, args = argumentsOf(entry)): ThreadArgumentsRef | undefined {
  const raw = entry.input?.trim();
  if (!raw || raw === '{}') return;
  const name = leaf(entry.name);
  const isPatch = name === 'applypatch' || name === 'apply_patch';
  if (str(args.command)) return { label: 'Command', field: 'command' };
  if (str(args.script)) return { label: 'Script', field: 'script' };
  if (str(args.code)) return { label: 'Script', field: 'code' };
  if (isPatch && str(args.input)) return { label: 'Patch', field: 'input' };
  if (isPatch && str(args.patch)) return { label: 'Patch', field: 'patch' };
  try {
    if (raw.startsWith('"') && typeof JSON.parse(raw) === 'string') return { label: name === 'script' ? 'Script' : isPatch ? 'Patch' : 'Arguments', field: '.' };
  } catch {
    /* Older tools can record plain-text arguments. */
  }
  return { label: 'Arguments' };
}
export function threadArgumentsText(input: string | undefined, ref: ThreadArgumentsRef): string {
  const raw = input?.trim() ?? '';
  if (ref.field === undefined) return raw;
  try {
    const value: unknown = JSON.parse(raw);
    const picked = ref.field === '.' ? value : value && typeof value === 'object' ? (value as Record<string, unknown>)[ref.field] : undefined;
    return typeof picked === 'string' ? picked.trim() : raw;
  } catch {
    return raw;
  }
}
export const IMAGE_PLACEHOLDER = '[Image attachment]';
export const threadOutputText = (entry: ThreadEntry): string | undefined =>
  entry.output === undefined || !entry.images?.length
    ? entry.output
    : entry.output
        .split('\n')
        .filter((line) => line !== IMAGE_PLACEHOLDER)
        .join('\n')
        .trim();
export const mcpParts = (rawName = '') => {
  const at = rawName.indexOf('__');
  if (at > 0 && !rawName.startsWith('mcp__')) {
    let toolAt = at;
    while (rawName[toolAt] === '_') toolAt += 1;
    return { server: rawName.slice(0, at), tool: rawName.slice(toolAt) };
  }
  const mcp = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(rawName);
  return mcp ? { server: mcp[1], tool: mcp[2] } : undefined;
};
