import { parseTerminalPathRefs, terminalPathRef, type WorkspacePathMatch, type WorkspacePathRef } from '../../src/shared/path-links';
import { guestTokenOn, withToken } from '../../src/client/token';
import { toast } from '../../src/client/ui/dom';
import { openFilePreviewModal } from '../../src/client/ui/file-preview';
type BufferCellLike = { getWidth(): number; getChars(): string };
type BufferLineLike = { readonly isWrapped: boolean; translateToString(trimRight?: boolean): string; getCell(x: number, cell?: BufferCellLike): BufferCellLike | undefined };
type BufferLike = { readonly length: number; getLine(y: number): BufferLineLike | undefined; getNullCell?: () => BufferCellLike };
type LinkRangeLike = { start: Position; end: Position };
type LinkLike = { text: string; range: LinkRangeLike; activate(event: MouseEvent, text: string): void };
type LinkHandlerLike = { allowNonHttpProtocols?: boolean; activate(event: MouseEvent, text: string, range: LinkRangeLike): void };
type LinkProviderLike = { provideLinks(bufferLineNumber: number, callback: (links: LinkLike[] | undefined) => void): void };
type TerminalLike = { readonly buffer: { readonly active: BufferLike }; readonly cols: number; registerLinkProvider(provider: LinkProviderLike): { dispose(): void } };
type Position = { x: number; y: number };
type LookupResult = { paths: (WorkspacePathRef | null)[]; local: boolean };
export function terminalLogicalLine(buffer: BufferLike, row: number, cols: number): { text: string; cells: Position[] } {
  let first = row - 1;
  while (first > 0 && row - first < 16 && buffer.getLine(first)?.isWrapped) first--;
  let text = '';
  const cells: Position[] = [];
  const reusableCell = typeof buffer.getNullCell === 'function' ? buffer.getNullCell() : undefined;
  for (let y = first; y < buffer.length && y < first + 16; y++) {
    const line = buffer.getLine(y);
    if (!line || (y > first && !line.isWrapped)) break;
    const wrappedNext = buffer.getLine(y + 1)?.isWrapped;
    const length = wrappedNext ? Number.POSITIVE_INFINITY : line.translateToString(true).length;
    let offset = 0;
    for (let x = 0; x < cols && offset < length; x++) {
      const cell = line.getCell(x, reusableCell);
      if (!cell || cell.getWidth() === 0) continue;
      const chars = cell.getChars() || ' ';
      text += chars;
      for (let i = 0; i < chars.length; i++) cells.push({ x: x + 1, y: y + 1 });
      offset += chars.length;
    }
  }
  return { text, cells };
}
export class TerminalPathLinksAddon {
  private readonly controller = new AbortController();
  private provider?: { dispose(): void };
  private readonly cache = new Map<string, { at: number; value?: LookupResult; pending: Promise<LookupResult> }>();
  readonly linkHandler: LinkHandlerLike = {
    allowNonHttpProtocols: true,
    activate: (event, text) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (/^https?:\/\//i.test(text)) {
        void (event.preventDefault(), window.open(text, '_blank', 'noopener,noreferrer'));
        return;
      }
      if (this.context.inert || !terminalPathRef(text)) return;
      event.preventDefault();
      void this.lookup(`${this.floor()}\0osc8\0${text}`, [text])
        .then(({ paths, local }) => {
          const resolved = paths[0];
          if (resolved) this.openResolved(text, resolved, local);
        })
        .catch((error: unknown) => {
          if (!this.controller.signal.aborted) toast(error instanceof Error ? error.message : 'Could not open file.', 'error');
        });
    },
  };
  constructor(private readonly context: { floor: string | (() => string); workerId: string; workerName?: string; inert?: boolean }) {}
  private floor(): string {
    return typeof this.context.floor === 'function' ? this.context.floor() : this.context.floor;
  }
  async resolveTarget(raw: string, osc8: boolean): Promise<(() => void) | undefined> {
    if (this.context.inert || !terminalPathRef(raw)) return;
    const key = `${this.floor()}\0${osc8 ? 'osc8' : 'path'}\0${raw}`;
    const { paths, local } = await this.lookup(key, [raw]);
    const resolved = paths[0];
    if (resolved && !this.controller.signal.aborted) return () => this.openResolved(raw, resolved, local);
  }
  private url(route: string): string {
    return withToken(`${route}?${new URLSearchParams({ floor: this.floor(), worker: this.context.workerId })}`);
  }
  private openResolved(raw: string, resolved: WorkspacePathRef, local: boolean): void {
    if (!local || guestTokenOn()) {
      openFilePreviewModal({
        floor: this.floor(),
        workerId: this.context.workerId,
        workerName: this.context.workerName,
        source: 'terminal',
        path: resolved.displayPath ?? resolved.path,
        requestPath: raw,
        line: resolved.line,
        endLine: resolved.endLine,
      });
      return;
    }
    void fetch(this.url('/api/term/path/open'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths: [raw] }), signal: this.controller.signal })
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as { error?: string; revealed?: boolean };
        if (!response.ok) throw new Error(body.error ?? 'Could not open file.');
        if (body.revealed) toast('Revealed in Finder');
      })
      .catch((error: unknown) => {
        if (!this.controller.signal.aborted) toast(error instanceof Error ? error.message : 'Could not open file.', 'error');
      });
  }
  private lookup(key: string, paths: string[]): Promise<LookupResult> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 5000) return hit.pending;
    const entry: { at: number; value?: LookupResult; pending: Promise<LookupResult> } = {
      at: Date.now(),
      pending: fetch(this.url('/api/term/paths'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths }), signal: this.controller.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error('Could not resolve terminal paths.');
          const value = (await response.json()) as LookupResult;
          if (!value || !Array.isArray(value.paths) || value.paths.length !== paths.length) throw new Error('Could not resolve terminal paths.');
          return (entry.value = value), value;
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
  private buildLinks(row: number, line: { cells: Position[] }, candidates: WorkspacePathMatch[], { paths, local }: LookupResult): LinkLike[] {
    const links: LinkLike[] = [];
    candidates.forEach((candidate, index) => {
      const resolved = paths[index];
      const start = line.cells[candidate.start];
      const end = line.cells[candidate.end - 1];
      if (!resolved || !start || !end || row < start.y || row > end.y) return;
      links.push({
        text: candidate.raw,
        range: { start, end },
        activate: (event) => {
          if (!(event.metaKey || event.ctrlKey)) return;
          void (event.preventDefault(), this.openResolved(candidate.raw, resolved, local));
        },
      });
    });
    return links;
  }
  providePathLinks(row: number, readLine: () => { text: string; cells: Position[] } | undefined, callback: (links: LinkLike[] | undefined) => void): void {
    const line = readLine();
    if (this.context.inert || !line) {
      callback(undefined);
      return;
    }
    const candidates = parseTerminalPathRefs(line.text).slice(0, 64);
    if (!candidates.length) {
      callback(undefined);
      return;
    }
    const key = `${this.floor()}\n${line.text}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 5000 && hit.value) {
      callback(this.buildLinks(row, line, candidates, hit.value));
      return;
    }
    void this.lookup(
      key,
      candidates.map((candidate) => candidate.raw),
    )
      .then((result) => {
        if (this.controller.signal.aborted || readLine()?.text !== line.text) return callback(undefined);
        callback(this.buildLinks(row, line, candidates, result));
      })
      .catch(() => callback(undefined));
  }
  activate(term: TerminalLike): void {
    if (this.context.inert) return;
    this.provider = term.registerLinkProvider({
      provideLinks: (row, callback) => {
        const buffer = term.buffer.active;
        this.providePathLinks(row, () => (buffer === term.buffer.active ? terminalLogicalLine(buffer, row, term.cols) : undefined), callback);
      },
    });
  }
  dispose(): void {
    void (this.controller.abort(), this.provider?.dispose(), this.cache.clear());
  }
}
