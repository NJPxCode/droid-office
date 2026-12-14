import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
export type SwitchState = { on: boolean; by?: string; at?: number };
export class SavedSwitch {
  private saved?: Required<SwitchState>;
  private path: string;
  constructor(
    dataDir: string,
    file: string,
    private fallback: boolean,
    private onState: (state: SwitchState) => void,
  ) {
    void ((this.path = path.join(dataDir, file)), this.restore());
  }
  get on(): boolean {
    return this.saved?.on ?? this.fallback;
  }
  state(): SwitchState {
    return this.saved ? { ...this.saved } : { on: this.fallback };
  }
  set(on: boolean, by: string) {
    void ((this.saved = { on, by, at: Date.now() }), this.persist(), this.onState(this.state()));
  }
  private restore() {
    try {
      const s = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<SwitchState>;
      if (typeof s.on === 'boolean') this.saved = { on: s.on, by: typeof s.by === 'string' ? s.by : 'someone', at: typeof s.at === 'number' ? s.at : 0 };
    } catch {
      // never set: the default
    }
  }
  private persist() {
    try {
      writeFileSync(this.path, JSON.stringify(this.saved ?? {}, null, 2), { mode: 0o600 });
    } catch {
      // disk issues shouldn't take the office down
    }
  }
}
export class FreshMain extends SavedSwitch {
  constructor(dataDir: string, onState: (state: SwitchState) => void) {
    super(dataDir, 'fresh-main.json', true, onState);
  }
}
