export class PresenterTimers {
  private readonly active = new Map<string, NodeJS.Timeout>();
  private stopped = false;
  get isStopped() {
    return this.stopped;
  }
  get count() {
    return this.active.size;
  }
  has(name: string) {
    return this.active.has(name);
  }
  after(name: string, ms: number, fn: () => void, options: { unref?: boolean } = {}) {
    this.clear(name);
    if (this.stopped) return;
    const timer = setTimeout(() => {
      this.active.delete(name);
      if (!this.stopped) fn();
    }, ms);
    if (options.unref) timer.unref();
    this.active.set(name, timer);
  }
  every(name: string, ms: number, fn: () => void, options: { unref?: boolean } = {}) {
    this.clear(name);
    if (this.stopped) return () => {};
    const timer = setInterval(() => {
      if (!this.stopped) fn();
    }, ms);
    if (options.unref) timer.unref();
    return (
      this.active.set(name, timer),
      () => {
        if (this.active.get(name) === timer) this.clear(name);
      }
    );
  }
  clear(name: string) {
    const timer = this.active.get(name);
    if (!timer) return;
    void (clearTimeout(timer), clearInterval(timer), this.active.delete(name));
  }
  stop() {
    this.stopped = true;
    for (const name of [...this.active.keys()]) this.clear(name);
  }
}
