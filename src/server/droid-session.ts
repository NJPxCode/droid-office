import { access, readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { isAgentEffort, type AgentEffort } from '../shared/protocol.js';
import { isValidDroidModel } from './agents.js';
export const DROID_SESSIONS_DIR = path.join(homedir(), '.factory', 'sessions');
export const SESSION_ID = /^[a-zA-Z0-9-]{1,160}$/;
const MAX_BYTES = 1024 * 1024;
export type DroidSessionModel = { model: string; effort?: AgentEffort };
export function sessionModel(text: string): DroidSessionModel | undefined {
  if (text.length > MAX_BYTES) return undefined;
  const raw = JSON.parse(text) as Record<string, unknown> | null;
  return !raw || typeof raw !== 'object' || !isValidDroidModel(raw.model) ? undefined : { model: raw.model, ...(isAgentEffort(raw.reasoningEffort) ? { effort: raw.reasoningEffort } : {}) };
}
const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );
export class DroidSessionReader {
  private files = new Map<string, string>();
  private cache = new Map<string, { stamp: string; value: DroidSessionModel | undefined }>();
  constructor(private root: string = DROID_SESSIONS_DIR) {}
  async read(sessionId: string, cwd: string, transcript?: string): Promise<DroidSessionModel | undefined> {
    if (!SESSION_ID.test(sessionId)) return undefined;
    const file = (await this.beside(sessionId, transcript)) ?? (await this.find(sessionId, cwd));
    if (!file) return undefined;
    try {
      const st = await stat(file);
      const stamp = `${st.ino}:${st.size}:${st.mtimeMs}`;
      const hit = this.cache.get(file);
      if (hit?.stamp === stamp) return hit.value;
      const value = sessionModel(await readFile(file, 'utf8'));
      if (this.cache.size >= 256) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      return this.cache.set(file, { stamp, value }), value;
    } catch {
      return this.cache.delete(file), undefined;
    }
  }
  private async beside(sessionId: string, transcript: string | undefined): Promise<string | undefined> {
    if (!transcript || path.basename(transcript) !== `${sessionId}.jsonl`) return undefined;
    const file = path.join(path.dirname(transcript), `${sessionId}.settings.json`);
    const rel = path.relative(this.root, file);
    return rel.startsWith('..') || path.isAbsolute(rel) ? undefined : (await exists(file)) ? file : undefined;
  }
  private async find(sessionId: string, cwd: string): Promise<string | undefined> {
    const known = this.files.get(sessionId);
    if (known && (await exists(known))) return known;
    this.files.delete(sessionId);
    const name = `${sessionId}.settings.json`;
    const guess = path.join(this.root, cwd.replace(/[^a-zA-Z0-9-]/g, '-'), name);
    let found = (await exists(guess)) ? guess : undefined;
    if (!found)
      for (const dir of await readdir(this.root).catch(() => [] as string[])) {
        const candidate = path.join(this.root, dir, name);
        if (await exists(candidate)) {
          found = candidate;
          break;
        }
      }
    if (found) this.files.set(sessionId, found);
    return found;
  }
}
