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
  /** Whether switching this model off needs Droid's full list, because every model is enabled implicitly. */
  needsCatalogue(id: unknown, on: unknown): boolean {
    return this.ids === null && id !== null && on === false;
  }
  /** A null id switches every model. `catalogue` is Droid's full list, or undefined when it could not be read. */
  set(id: unknown, on: unknown, catalogue?: readonly string[]): string | undefined {
    if (typeof on !== 'boolean' || (id !== null && !isValidDroidModel(id))) return 'Choose a valid model and whether to enable it.';
    if (id === null) return this.write(on ? null : [], on ? false : this.nativeHidden);
    if (this.ids === null && on) return undefined;
    const current = this.ids ?? catalogue;
    if (!current) return 'Droid’s full model list is unavailable, so one model cannot be switched off yet. Try again, or use Disable all.';
    const next = on ? [...new Set([...current, id])] : current.filter((value) => value !== id);
    return next.length > MAX_ENABLED_MODELS ? `At most ${MAX_ENABLED_MODELS} models can be enabled.` : this.write(next, this.nativeHidden);
  }
  setHideNative(hidden: unknown): string | undefined {
    return typeof hidden !== 'boolean' ? 'Choose whether to hide native Factory models.' : this.write(this.ids, hidden);
  }
}
