import { mergeMessages, messageOf, RESULT_MAX, TEXT_MAX, type FactoryBlock, type FactoryMessage } from '../../shared/factory-sessions.js';
const LIMIT = 1500;
export type Limit = (older: boolean) => number;
export const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const complete = (a: FactoryMessage, b: FactoryMessage): FactoryMessage => {
  const blocks = a.blocks.map((block, i) => {
    const inc = b.blocks[i];
    return !inc || (block.type === inc.type && 'text' in block && 'text' in inc && block.text.length > inc.text.length) ? block : inc;
  });
  return { ...b, seq: b.seq ?? a.seq, blocks: [...blocks, ...b.blocks.slice(blocks.length)] };
};
export class CloudStreamMessages {
  private messages: FactoryMessage[] = [];
  private pending = new Map<string, Map<number, FactoryBlock>>();
  private finished = new Set<string>();
  private retracted = new Set<string>();
  private droppedOldest = false;
  private now: () => number;
  private limit: Limit;
  constructor(messages: readonly FactoryMessage[] = [], now = Date.now, limit: Limit = () => LIMIT) {
    void ((this.now = now), (this.limit = limit), this.merge(messages));
  }
  values = (): FactoryMessage[] => this.messages;
  takeTrimmed = (): boolean => {
    const d = this.droppedOldest;
    return (this.droppedOldest = false), d;
  };
  merge = (page: readonly FactoryMessage[], older = false): FactoryMessage[] => {
    // A fresh snapshot or disjoint history page needs just one stable sort.
    // Keep sequential reconciliation for placeholders, edits and retention.
    if (page.length > 1 && this.messages.length + page.length <= this.limit(older) && !this.messages.some((m) => m.id.startsWith('stream-tool:'))) {
      const ids = new Set(this.messages.map((m) => m.id));
      const fresh = page.every((m) => {
        if (ids.has(m.id) || this.retracted.has(m.id) || m.id.startsWith('stream-tool:') || !Number.isSafeInteger(m.seq) || m.seq! < 0) return false;
        ids.add(m.id);
        return true;
      });
      if (fresh) return (this.messages = mergeMessages(this.messages, page));
    }
    for (const m of page) if (!this.retracted.has(m.id)) this.upsert(m, false, older);
    return this.messages;
  };
  snapshot = (raw: readonly unknown[]): FactoryMessage[] => this.merge(raw.map(messageOf).filter((m): m is FactoryMessage => !!m));
  event(value: unknown): FactoryMessage[] {
    const n = record(value);
    if (n.type === 'create_message') {
      const raw = record(n.message);
      if (typeof raw.id === 'string') {
        const msg = messageOf(raw);
        void (this.finished.add(raw.id), this.pending.delete(raw.id));
        if (msg) void (this.retracted.delete(raw.id), this.upsert(msg, true));
        else void (this.retracted.add(raw.id), (this.messages = this.messages.filter((m) => m.id !== raw.id)));
      }
    } else if (n.type === 'assistant_text_delta' || n.type === 'thinking_text_delta') this.delta(n);
    else if (n.type === 'tool_call') {
      const tool = record(n.toolUse);
      const msg = typeof tool.id === 'string' ? messageOf({ id: `stream-tool:${tool.id}`, role: 'assistant', createdAt: this.now(), content: [tool] }) : undefined;
      if (msg) {
        const owner = this.messages.find((m) => m.blocks.some((b) => b.type === 'tool_use' && b.id === tool.id));
        if (owner) this.upsert({ ...owner, blocks: owner.blocks.map((b) => (b.type === 'tool_use' && b.id === tool.id ? msg.blocks[0] : b)) }, true);
        else this.upsert(msg, false);
      }
    } else if (n.type === 'tool_result' && typeof n.toolUseId === 'string' && typeof n.messageId === 'string') {
      const msg = messageOf({ id: n.messageId, role: 'tool', createdAt: this.now(), content: [n] });
      if (msg) {
        const prior = this.messages.find((m) => m.id === msg.id);
        if (prior) msg.blocks = [...prior.blocks.filter((b) => b.type !== 'tool_result' || b.toolUseId !== n.toolUseId), ...msg.blocks];
        this.upsert(msg, true);
      }
    } else if (n.type === 'assistant_message_retracted') {
      this.messages = this.messages.filter((m) => m.id !== n.messageId);
      if (typeof n.messageId === 'string') void (this.pending.delete(n.messageId), this.finished.add(n.messageId), this.retracted.add(n.messageId));
    }
    for (const s of [this.finished, this.retracted]) while (s.size > LIMIT * 2) s.delete(s.values().next().value!);
    return this.messages;
  }
  private delta(n: Record<string, unknown>) {
    const { messageId, blockIndex, textDelta } = n;
    if (typeof messageId !== 'string' || typeof blockIndex !== 'number' || !Number.isInteger(blockIndex) || blockIndex < 0 || blockIndex >= 128 || typeof textDelta !== 'string' || this.finished.has(messageId)) return;
    let index = this.messages.length - 1;
    while (index >= 0 && this.messages[index].id !== messageId) index--;
    const prior = this.messages[index];
    let pending = this.pending.get(messageId);
    if (!pending) this.pending.set(messageId, (pending = new Map(prior?.blocks.map((b, i) => [i, b]))));
    const type = n.type === 'thinking_text_delta' ? 'thinking' : 'text';
    const old = pending.get(blockIndex);
    pending.set(blockIndex, { type, text: `${old && 'text' in old ? old.text : ''}${textDelta}`.slice(0, type === 'text' ? TEXT_MAX : RESULT_MAX) });
    const blocks = [...pending].sort(([a], [b]) => a - b).map(([, block]) => block);
    const message = { id: messageId, role: 'assistant', createdAt: prior?.createdAt ?? this.now(), seq: prior?.seq, blocks };
    // The delta inherits its position. Keep previous snapshots immutable, but
    // skip the full merge unless placeholders or retention need reconciling.
    if (prior && this.messages.length <= this.limit(false) && blocks.every((b) => b.type !== 'tool_use')) {
      this.messages = this.messages.slice();
      this.messages[index] = complete(prior, message);
      this.syncPending(this.messages[index], pending);
    } else this.upsert(message, false);
  }
  private syncPending(merged: FactoryMessage, pending: Map<number, FactoryBlock>) {
    [...pending.keys()].sort((a, b) => a - b).forEach((index, i) => merged.blocks[i] && pending.set(index, merged.blocks[i]));
  }
  private upsert(message: FactoryMessage, canonical: boolean, older = false) {
    const prior = this.messages.find((m) => m.id === message.id);
    let inherited = prior?.seq;
    for (const block of message.blocks) {
      if (block.type !== 'tool_use') continue;
      this.messages = this.messages.filter((m) => {
        const ph = m.id !== message.id && m.id.startsWith('stream-tool:') && m.blocks.some((b) => b.type === 'tool_use' && b.id === block.id);
        if (ph) inherited ??= m.seq;
        return !ph;
      });
    }
    const seq = Number.isSafeInteger(message.seq) && message.seq! >= 0 ? message.seq : (inherited ?? this.messages.reduce((max, m) => Math.max(max, m.seq ?? -1), -1) + 1);
    const next = { ...message, seq };
    this.messages = mergeMessages(this.messages, [prior && !canonical ? complete(prior, next) : next]);
    const pending = this.pending.get(message.id);
    if (!canonical && pending) this.syncPending(this.messages.find((m) => m.id === message.id)!, pending);
    const max = this.limit(older);
    if (this.messages.length > max) {
      const dropped = this.messages.slice(0, -max);
      this.messages = this.messages.slice(-max);
      if (!older) this.droppedOldest = true;
      dropped.forEach((m) => (this.pending.delete(m.id), this.finished.delete(m.id)));
    }
  }
}
