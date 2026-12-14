import { randomUUID } from 'node:crypto';
import { CHAT_MESSAGES_MAX, CHAT_ROOM_BYTES, CHAT_ROOM_FILES, CHAT_TEXT_MAX, type ChatAttachment, type ChatMessage, type ChatOwnerProfile, type ChatPerson } from '../shared/floor-chat.js';
import type { ClientMsg, ServerMsg } from '../shared/protocol.js';
import { dropName, pictureType } from './drops.js';
import type { Client, SendTo } from './server-runtime/client.js';
export const chatPerson = (c: Client): ChatPerson => (c.guest ? { id: c.guest.linkId, name: c.guest.label } : { id: 'owner', name: c.peer.name });
type ChatFile = { meta: ChatAttachment; bytes: Buffer; type: string };
type ChatBatch = { files: ChatFile[]; bytes: number };
function keepBatch(batches: Map<string, ChatBatch>, id: string, batch: ChatBatch) {
  let bytes = batch.bytes;
  let count = batch.files.length;
  for (const old of batches.values()) void ((bytes += old.bytes), (count += old.files.length));
  for (const [key, old] of batches) {
    if (bytes <= CHAT_ROOM_BYTES && count <= CHAT_ROOM_FILES) break;
    void (batches.delete(key), (bytes -= old.bytes), (count -= old.files.length));
  }
  batches.set(id, batch);
}
export class FloorChat {
  private members = new Map<Client, { send: SendTo; typing?: NodeJS.Timeout }>();
  private messages: ChatMessage[] = [];
  private drafts = new Map<string, ChatBatch>();
  private posted = new Map<string, ChatBatch>();
  private uploading = 0;
  constructor(
    private floor: string,
    private ownerProfile: () => ChatOwnerProfile = () => ({ name: 'Owner' }),
  ) {}
  private person(c: Client): ChatPerson {
    return c.guest ? chatPerson(c) : { id: 'owner', name: this.ownerProfile().name };
  }
  join(c: Client, send: SendTo) {
    void (clearTimeout(this.members.get(c)?.typing), this.members.set(c, { send }), send(c, { t: 'chat.snapshot', floor: this.floor, you: this.person(c), messages: this.messages }));
    void (send(c, { t: 'chat.owner', floor: this.floor, profile: this.ownerProfile() }), this.presence());
  }
  ownerChanged() {
    void (this.tell({ t: 'chat.owner', floor: this.floor, profile: this.ownerProfile() }), this.presence());
  }
  leave(c: Client) {
    clearTimeout(this.members.get(c)?.typing);
    if (this.members.delete(c)) this.presence();
  }
  private tell(msg: Extract<ServerMsg, { t: 'chat.owner' | 'chat.message' | 'chat.presence' }>) {
    for (const [c, member] of this.members) member.send(c, msg);
  }
  private presence() {
    const roster = new Map<string, ChatPerson & { typing: boolean }>();
    for (const [c, member] of this.members) {
      const p = this.person(c);
      roster.set(p.id, { ...p, typing: !!member.typing || !!roster.get(p.id)?.typing });
    }
    this.tell({ t: 'chat.presence', floor: this.floor, members: [...roster.values()] });
  }
  typing(c: Client, on: boolean) {
    const member = this.members.get(c);
    if (!member) return;
    const was = !!member.typing;
    void (clearTimeout(member.typing), (member.typing = on ? setTimeout(() => this.typing(c, false), 4000).unref() : undefined));
    if (on !== was) this.presence();
  }
  post(c: Client, msg: Extract<ClientMsg, { t: 'chat.send' }>): string | undefined {
    if (!this.members.has(c)) return 'Join this floor before chatting.';
    if (typeof msg.text !== 'string' || msg.text.length > CHAT_TEXT_MAX) return `Use at most ${CHAT_TEXT_MAX} characters.`;
    const text = msg.text.trim();
    const batch = msg.attachment && this.drafts.get(msg.attachment);
    if (msg.attachment !== undefined && !batch) return 'Those attachments are no longer available. Try sending again.';
    if (!text && !batch) return 'Write a message or attach a file.';
    const id = randomUUID();
    if (batch && msg.attachment) void (this.drafts.delete(msg.attachment), keepBatch(this.posted, id, batch));
    const message: ChatMessage = { id, at: Date.now(), from: this.person(c), text, ...(batch ? { attachments: batch.files.map((f) => f.meta) } : {}) };
    this.messages.push(message);
    if (this.messages.length > CHAT_MESSAGES_MAX) {
      const old = this.messages.shift();
      if (old) this.posted.delete(old.id);
    }
    void (this.typing(c, false), this.tell({ t: 'chat.message', floor: this.floor, message }));
  }
  async upload<T>(read: () => Promise<T>): Promise<T | undefined> {
    if (this.uploading >= 2) return;
    this.uploading++;
    try {
      return await read();
    } finally {
      this.uploading--;
    }
  }
  stage(items: readonly { name: string; bytes: Buffer }[]) {
    const files = items.map(({ name, bytes }) => {
      const type = pictureType(bytes) ?? 'application/octet-stream';
      const meta = { id: randomUUID(), name: dropName(name, type), size: bytes.length, image: type.startsWith('image/') };
      return { meta, bytes, type };
    });
    const id = files[0].meta.id;
    return keepBatch(this.drafts, id, { files, bytes: files.reduce((n, f) => n + f.meta.size, 0) }), { id, attachments: files.map((f) => f.meta) };
  }
  attachment(id: string) {
    for (const batch of this.posted.values()) {
      const file = batch.files.find((f) => f.meta.id === id);
      if (file) return file;
    }
  }
}
