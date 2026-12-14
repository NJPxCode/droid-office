export const COMPILE_STALL_MS = 30;
export const COMPILE_HOLD_MS = 1500;
export const DONE_HOLD_MS = 700;
export type WarmupFrame = { now: number; programs: number; drawMs: number; bake: number | null };
export type WarmupStatus = { say: string; progress: number | null; done: boolean };
export class WarmupWatch {
  private programs = 0;
  private compiledAt = Number.NEGATIVE_INFINITY;
  private last: WarmupStatus | null = null;
  private busyAt = Number.NEGATIVE_INFINITY;
  seed(programs: number) {
    this.programs = programs;
  }
  update(f: WarmupFrame): WarmupStatus | null {
    if (f.programs > this.programs && f.drawMs >= COMPILE_STALL_MS) this.compiledAt = f.now;
    this.programs = f.programs;
    const compiling = f.now - this.compiledAt < COMPILE_HOLD_MS;
    const baking = f.bake !== null;
    if (compiling || baking) {
      this.busyAt = f.now;
      this.last = { say: compiling && baking ? 'Compiling shaders · baking light' : compiling ? 'Compiling shaders' : 'Baking light', progress: baking ? Math.min(1, Math.max(0, f.bake ?? 0)) : null, done: false };
      return this.last;
    }
    if (this.last && f.now - this.busyAt < DONE_HOLD_MS) {
      if (!this.last.done) this.last = { say: this.last.progress === null ? 'Shaders ready' : 'Light baked', progress: 1, done: true };
      return this.last;
    }
    return (this.last = null), null;
  }
  get showing(): boolean {
    return this.last !== null;
  }
}
