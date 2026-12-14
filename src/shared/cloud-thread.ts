import type { FactoryBlock, FactoryMessage } from './factory-sessions.js';
import { hideOfficeText } from './prompts.js';
import { IMAGE_PLACEHOLDER } from './thread-presentation.js';
import type { ThreadEntry } from './worker-thread.js';
export const SEQ_STRIDE = 256;
const clean = (text: string, byOwner = false) => hideOfficeText(text, byOwner).trim();
export function todoText(input: Record<string, unknown>): string | undefined {
  const todos = input.todos;
  if (typeof todos === 'string') return todos.trim() || undefined;
  if (!Array.isArray(todos)) return undefined;
  const lines = todos.flatMap((todo, i) => {
    const t = todo && typeof todo === 'object' ? (todo as Record<string, unknown>) : {};
    const content = typeof t.content === 'string' ? t.content.trim() : '';
    if (!content) return [];
    const status = t.status === 'completed' ? 'completed' : t.status === 'in_progress' ? 'in progress' : 'pending';
    return [`${i + 1}. [${status}] ${content}`];
  });
  return lines.length ? lines.join('\n') : undefined;
}
type ToolResult = Extract<FactoryBlock, { type: 'tool_result' }>;
const resultText = (r: ToolResult) => r.text.trim() || (r.images ? `${r.images} picture${r.images === 1 ? '' : 's'}` : '');
export function cloudEntries(messages: readonly FactoryMessage[]): ThreadEntry[] {
  const out: ThreadEntry[] = [];
  const tools = new Map<string, ThreadEntry>();
  const numbered = messages.every((m) => m.seq !== undefined);
  messages.forEach((m, index) => {
    const base = (numbered ? (m.seq as number) : index) * SEQ_STRIDE;
    const role = m.role === 'user' ? 'user' : 'assistant';
    m.blocks.slice(0, SEQ_STRIDE / 2).forEach((b, i) => {
      const seq = base + 2 * i;
      const id = `${m.id}:${i}`;
      if (m.role === 'tool') {
        if (b.type !== 'tool_result') return;
        const call = tools.get(b.toolUseId);
        if (!call) return;
        void ((call.output = resultText(b)), (call.error = b.isError), (call.resultSeq = (out.at(-1)?.seq ?? seq) + 1));
        return;
      }
      switch (b.type) {
        case 'text': {
          const text = clean(b.text, role === 'user');
          if (!text) return;
          if (m.isError && role === 'assistant') out.push({ id, seq, role: 'system', kind: 'notice', text, error: true });
          else out.push({ id, seq, role, kind: 'text', text });
          return;
        }
        case 'thinking': {
          const text = b.text.trim();
          if (text) out.push({ id, seq, role, kind: 'thinking', text });
          return;
        }
        case 'tool_use': {
          if (!b.id) return;
          const entry: ThreadEntry = { id: `tool:${b.id}`, seq, role: 'assistant', kind: 'tool', name: b.name, input: JSON.stringify(b.input, null, 2) };
          void (out.push(entry), tools.set(b.id, entry));
          if (b.name === 'TodoWrite') {
            const text = todoText(b.input);
            if (text) out.push({ id: `${id}:todo`, seq: seq + 1, role: 'system', kind: 'todo', text });
          }
          return;
        }
        case 'image':
          out.push({ id, seq, role, kind: 'notice', text: IMAGE_PLACEHOLDER });
          return;
        case 'document':
          out.push({ id, seq, role, kind: 'notice', text: `Attached ${b.name}` });
          return;
        default:
          return;
      }
    });
  });
  return out;
}
