import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CHAT_NAME_MAX, CHAT_PICTURE_MAX, type ChatOwnerProfile } from '../shared/floor-chat.js';
import { pictureType } from './drops.js';
export function parseChatProfile(body: unknown): ChatOwnerProfile | undefined {
  if (!body || typeof body !== 'object' || !('name' in body) || typeof body.name !== 'string' || body.name.length > CHAT_NAME_MAX) return;
  const name = body.name.trim() || 'Owner';
  if (!('picture' in body)) return { name };
  const picture = body.picture;
  if (typeof picture !== 'string' || picture.length > CHAT_PICTURE_MAX) return;
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(picture);
  if (!match || pictureType(Buffer.from(match[2], 'base64')) !== match[1]) return;
  return { name, picture };
}
export class ChatProfile {
  private file: string;
  private profile: ChatOwnerProfile = { name: 'Owner' };
  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'chat-profile.json');
    try {
      this.profile = parseChatProfile(JSON.parse(readFileSync(this.file, 'utf8'))) ?? this.profile;
    } catch {
      // A new office (or unreadable profile) uses the default identity.
    }
  }
  get() {
    return this.profile;
  }
  set(profile: ChatOwnerProfile) {
    const tmp = `${this.file}.tmp`;
    void (writeFileSync(tmp, JSON.stringify(profile), { mode: 0o600 }), renameSync(tmp, this.file), (this.profile = profile));
  }
}
