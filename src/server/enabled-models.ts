import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isValidDroidModel } from './agents.js';
const MAX_ENABLED_MODELS = 2000;
export class EnabledModels {
  private ids: string[] | null = null;
  private nativeHidden = false;
  private file: string;
  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'enabled-models.json');
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8')) as { ids?: unknown; hideNative?: unknown } | null;
      if (Array.isArray(saved?.ids)) this.ids = [...new Set(saved.ids.filter(isValidDroidModel))].slice(0, MAX_ENABLED_MODELS);
      this.nativeHidden = saved?.hideNative === true;
    } catch {
      // Every model is enabled until a preference has been saved.
    }
  }
  state(): string[] | null {
    return this.ids && [...this.ids];
  }
  hideNative(): boolean {
    return this.nativeHidden;
  }
  private write(ids: string[] | null, hideNative: boolean): string | undefined {
    try {
      void (writeFileSync(`${this.file}.tmp`, JSON.stringify({ hideNative, ids }, null, 2), { mode: 0o600 }), renameSync(`${this.file}.tmp`, this.file));
    } catch {
      return 'Could not save enabled models. Your previous choices are unchanged.';
    }
    void ((this.ids = ids), (this.nativeHidden = hideNative));
  }
  set(ids: unknown): string | undefined {
    if (ids === null) return this.write(null, false);
    if (!Array.isArray(ids) || !ids.every(isValidDroidModel)) return 'Choose valid models to enable.';
    const next = [...new Set(ids)];
    return next.length > MAX_ENABLED_MODELS ? `At most ${MAX_ENABLED_MODELS} models can be enabled.` : this.write(next, this.nativeHidden);
  }
  setHideNative(hidden: unknown): string | undefined {
    return typeof hidden !== 'boolean' ? 'Choose whether to hide native Factory models.' : this.write(this.ids, hidden);
  }
}
