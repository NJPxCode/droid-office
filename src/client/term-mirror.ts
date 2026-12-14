import type { WTermAdapter } from './term-engine/wterm';
import { TERMINAL_CHECKPOINT_FORMAT, type TerminalCheckpoint, type TerminalSnapshot } from '../shared/terminal-snapshot';
type Sink = Pick<WTermAdapter, 'reset' | 'resize' | 'write'> & { holdSnapshot?: () => () => void; restoreCheckpoint?: (checkpoint: TerminalCheckpoint) => void };
type Geometry = { cols: number; rows: number };
export function applyTerminalSnapshot(term: Sink, snapshot: TerminalSnapshot, done: () => void) {
  if (snapshot.format === TERMINAL_CHECKPOINT_FORMAT) {
    if (!term.restoreCheckpoint) throw new Error('Terminal checkpoint restore is unavailable');
    void (term.restoreCheckpoint(snapshot), term.write('', done));
  } else {
    if (snapshot.format !== undefined && snapshot.format !== 'text') throw new Error('Unsupported terminal checkpoint');
    void (term.reset(), term.resize(snapshot.cols, snapshot.rows), term.write(snapshot.data, done));
  }
}
export class TerminalMirror {
  ready = false;
  private generation = 0;
  private cancelHold?: () => void;
  private waiting = true;
  private pending: (string | Geometry)[] = [];
  private bytes = 0;
  private visible = true;
  constructor(
    private term: Sink,
    private onReady: (snapshot: TerminalSnapshot) => void,
    private resnapshot: () => void,
    private inputReady?: (ready: boolean) => void,
    private onSnapshotError?: () => void,
    private onGeometry: (cols: number, rows: number) => void = (cols, rows) => term.resize(cols, rows),
  ) {}
  disconnect() {
    void (this.generation++, this.cancelHold?.(), (this.cancelHold = undefined), (this.ready = false), this.inputReady?.(false), (this.waiting = true), (this.pending = []), (this.bytes = 0));
  }
  setVisible(visible: boolean) {
    if (visible === this.visible) return false;
    void ((this.visible = visible), this.disconnect());
    if (visible) this.resnapshot();
    return true;
  }
  snapshot(snapshot: TerminalSnapshot) {
    if (!this.visible) return;
    void (this.disconnect(), (this.cancelHold = this.term.holdSnapshot?.()), (this.waiting = false));
    const generation = this.generation;
    this.term.write('', () => {
      if (generation !== this.generation) return;
      const applied = () => {
        if (generation !== this.generation) return;
        let next = 0;
        const flush = () => {
          if (generation !== this.generation) return;
          let event = this.pending[next];
          while (event !== undefined && typeof event !== 'string') void (next++, this.onGeometry(event.cols, event.rows), (event = this.pending[next]));
          if (typeof event === 'string') {
            const first = next;
            while (typeof this.pending[next] === 'string') next++;
            this.term.write(this.pending.slice(first, next).join(''), flush);
            return;
          }
          void ((this.pending = []), (this.bytes = 0), (this.ready = true), (this.cancelHold = undefined), this.inputReady?.(true), this.onReady(snapshot));
        };
        flush();
      };
      try {
        applyTerminalSnapshot(this.term, snapshot, applied);
      } catch {
        void (this.disconnect(), this.onSnapshotError?.());
      }
    });
  }
  data(data: string) {
    if (this.waiting) return;
    if (this.ready) return this.term.write(data);
    if (data.length) this.enqueue(data, data.length + 1);
  }
  geometry(cols: number, rows: number) {
    if (this.waiting) return;
    if (this.ready) return this.onGeometry(cols, rows);
    this.enqueue({ cols, rows }, 32);
  }
  private enqueue(event: string | Geometry, size: number) {
    void (this.pending.push(event), (this.bytes += size));
    if (this.bytes > 1024 * 1024) void (this.disconnect(), this.resnapshot());
  }
}
const FOCUS_IN = '\x1b[I';
const FOCUS_OUT = '\x1b[O';
export const isFocusReport = (data: string): boolean => data === FOCUS_IN || data === FOCUS_OUT;
export const snapshotFocusReport = (hasFocus: boolean, reporting: boolean): string | undefined => (hasFocus && reporting ? FOCUS_IN : undefined);
