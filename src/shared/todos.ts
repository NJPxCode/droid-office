import type { TodoProgress } from './protocol.js';
const CURRENT_CHARS = 120;
const STEP_CHARS = 200;
const STEP_LIMIT = 50;
const LINE = /^\s*\d+[.)]\s*\[\s*([a-z _-]+?)\s*\]\s*(.*)$/i;
export type TodoItemStatus = 'completed' | 'in_progress' | 'pending';
export type TodoItem = { status: TodoItemStatus; content: string };
function itemStatus(value: unknown): TodoItemStatus {
  const s = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return s === 'completed' ? 'completed' : s === 'in_progress' ? 'in_progress' : 'pending';
}
function items(input: unknown): TodoItem[] {
  const todos = input && typeof input === 'object' ? (input as Record<string, unknown>).todos : undefined;
  if (Array.isArray(todos))
    return todos.flatMap((todo) => {
      const t = todo && typeof todo === 'object' ? (todo as Record<string, unknown>) : {};
      const content = typeof t.content === 'string' ? t.content.trim() : '';
      return content ? [{ status: itemStatus(t.status), content }] : [];
    });
  return typeof todos === 'string'
    ? todos.split('\n').flatMap((line) => {
        const m = LINE.exec(line);
        const content = m?.[2].trim();
        return m && content ? [{ status: itemStatus(m[1]), content }] : [];
      })
    : [];
}
const clipTo = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const clip = (text: string) => clipTo(text, CURRENT_CHARS);
export const todoItems = (input: unknown): TodoItem[] =>
  items(input)
    .slice(0, STEP_LIMIT)
    .map((item) => ({ status: item.status, content: clipTo(item.content, STEP_CHARS) }));
export function todoProgress(input: unknown): TodoProgress | undefined {
  const list = items(input);
  if (!list.length) return undefined;
  const current = list.find((i) => i.status === 'in_progress')?.content;
  return { done: list.filter((i) => i.status === 'completed').length, total: list.length, ...(current ? { current: clip(current) } : {}) };
}
export function validTodoProgress(value: unknown): TodoProgress | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { done, total, current } = value as Record<string, unknown>;
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(done) || (total as number) < 1 || (done as number) < 0 || (done as number) > (total as number)) return undefined;
  return { done: done as number, total: total as number, ...(typeof current === 'string' && current.trim() ? { current: clip(current.trim()) } : {}) };
}
export const todosFinished = (p: TodoProgress) => p.done >= p.total;
export const todoCount = (p: TodoProgress) => `${p.done}/${p.total}`;
export const todoLine = (p: TodoProgress): string => (p.current ? `${todoCount(p)} · ${p.current}` : `${todoCount(p)} done`);
export const todoFraction = (p: TodoProgress) => (p.total > 0 ? Math.min(1, Math.max(0, p.done / p.total)) : 0);
