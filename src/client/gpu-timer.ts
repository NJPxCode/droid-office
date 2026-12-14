type TimerQueryExt = { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number };
const MAX_PENDING = 6;
export class GpuTimer {
  private readonly ext: TimerQueryExt | null;
  private readonly pending: WebGLQuery[] = [];
  private readonly free: WebGLQuery[] = [];
  private active: WebGLQuery | null = null;
  private totalMs = 0;
  private timed = 0;
  constructor(private readonly gl: WebGL2RenderingContext) {
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQueryExt | null;
  }
  get supported(): boolean {
    return !!this.ext;
  }
  begin() {
    if (!this.ext || this.active) return;
    this.poll();
    if (this.pending.length >= MAX_PENDING) return;
    const q = this.free.pop() ?? this.gl.createQuery();
    if (!q) return;
    void (this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q), (this.active = q));
  }
  end() {
    if (!this.ext || !this.active) return;
    void (this.gl.endQuery(this.ext.TIME_ELAPSED_EXT), this.pending.push(this.active), (this.active = null));
  }
  take(): number | null {
    this.poll();
    const ms = this.timed ? this.totalMs / this.timed : null;
    return (this.totalMs = 0), (this.timed = 0), ms;
  }
  private poll() {
    if (!this.ext) return;
    const gl = this.gl;
    const disjoint = !!gl.getParameter(this.ext.GPU_DISJOINT_EXT);
    while (this.pending.length) {
      const q = this.pending[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      const ns = gl.getQueryParameter(q, gl.QUERY_RESULT) as number;
      void (this.pending.shift(), this.free.push(q));
      if (!disjoint) void ((this.totalMs += ns / 1e6), this.timed++);
    }
  }
}
