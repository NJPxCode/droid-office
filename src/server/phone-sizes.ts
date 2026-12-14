export type TermDims = { cols: number; rows: number };
const same = (a: TermDims, b: TermDims) => a.cols === b.cols && a.rows === b.rows;
export class PhoneSizes {
  private sized = new Map<string, { before: TermDims; set: TermDims }>();
  resized(workerId: string, before: TermDims, after: TermDims) {
    const first = this.sized.get(workerId)?.before ?? before;
    if (same(first, after)) this.sized.delete(workerId);
    else this.sized.set(workerId, { before: first, set: after });
  }
  restores(current: (workerId: string) => TermDims | undefined): { workerId: string; size: TermDims }[] {
    const out: { workerId: string; size: TermDims }[] = [];
    for (const [workerId, { before, set }] of this.sized) {
      const now = current(workerId);
      if (now && same(now, set)) out.push({ workerId, size: before });
    }
    return this.sized.clear(), out;
  }
}
