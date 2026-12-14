import { terminalPathRef, type WorkspacePathRef } from '../../shared/path-links';
import { guestTokenOn, withToken } from '../token';
import { toast } from './dom';
import { openFilePreviewModal } from './file-preview';
type LookupResult = { paths: (WorkspacePathRef | null)[]; local: boolean };
export class TerminalPaths {
  cwdHint?: string;
  private readonly controller = new AbortController();
  private readonly cache = new Map<string, { at: number; pending: Promise<LookupResult> }>();
  constructor(private readonly context: { floor: string | (() => string); workerId: string; workerName?: string; inert?: boolean }) {}
  private floor(): string {
    return typeof this.context.floor === 'function' ? this.context.floor() : this.context.floor;
  }
  async resolveTarget(raw: string, osc8: boolean): Promise<(() => void) | undefined> {
    if (this.context.inert || !terminalPathRef(raw)) return;
    const key = `${this.floor()}\0${osc8 ? 'osc8' : 'path'}\0${raw}`;
    const cwdHint = this.cwdHint;
    const { paths, local } = await this.lookup(key, [raw], cwdHint);
    const resolved = paths[0];
    if (resolved && !this.controller.signal.aborted && cwdHint === this.cwdHint) return () => this.openResolved(raw, resolved, local, cwdHint);
  }
  private url(route: string): string {
    return withToken(`${route}?${new URLSearchParams({ floor: this.floor(), worker: this.context.workerId })}`);
  }
  private openResolved(raw: string, resolved: WorkspacePathRef, local: boolean, cwdHint?: string): void {
    if (!local || guestTokenOn()) {
      openFilePreviewModal({
        floor: this.floor(),
        workerId: this.context.workerId,
        workerName: this.context.workerName,
        source: 'terminal',
        path: resolved.displayPath ?? resolved.path,
        requestPath: raw,
        cwdHint,
        line: resolved.line,
        endLine: resolved.endLine,
      });
      return;
    }
    void fetch(this.url('/api/term/path/open'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths: [raw], cwdHint }), signal: this.controller.signal })
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as { error?: string; revealed?: boolean };
        if (!response.ok) throw new Error(body.error ?? 'Could not open file.');
        if (body.revealed) toast('Revealed in Finder');
      })
      .catch((error: unknown) => {
        if (!this.controller.signal.aborted) toast(error instanceof Error ? error.message : 'Could not open file.', 'error');
      });
  }
  private lookup(key: string, paths: string[], cwdHint?: string): Promise<LookupResult> {
    if (cwdHint) key = JSON.stringify([key, cwdHint]);
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 5000) return hit.pending;
    const entry: { at: number; pending: Promise<LookupResult> } = {
      at: Date.now(),
      pending: fetch(this.url('/api/term/paths'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths, cwdHint }), signal: this.controller.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error('Could not resolve terminal paths.');
          const value = (await response.json()) as LookupResult;
          if (!value || !Array.isArray(value.paths) || value.paths.length !== paths.length) throw new Error('Could not resolve terminal paths.');
          return value;
        })
        .catch((error: unknown) => {
          this.cache.delete(key);
          throw error;
        }),
    };
    if (this.cache.size >= 128) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    return this.cache.set(key, entry), entry.pending;
  }
  dispose(): void {
    void (this.controller.abort(), this.cache.clear());
  }
}
