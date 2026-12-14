const INITIAL_DELAY_MS = 10_000;
const CHECK_EVERY_MS = 30 * 60_000;
type PowerEvent = 'suspend' | 'resume' | 'lock-screen' | 'unlock-screen';
type UpdatePowerMonitor = { on(e: PowerEvent, l: () => void): unknown; off(e: PowerEvent, l: () => void): unknown; getSystemIdleState(t: number): string };
export class UpdateSchedule {
  private timer?: NodeJS.Timeout;
  private running = false;
  private suspended = false;
  private locked = false;
  private pending = 0;
  private dueAt?: number;
  private readonly listeners: Record<PowerEvent, () => void> = {
    suspend: () => this.powerChanged(true, this.locked),
    resume: () => this.powerChanged(false, this.power.getSystemIdleState(1) === 'locked'),
    'lock-screen': () => this.powerChanged(this.suspended, true),
    'unlock-screen': () => this.powerChanged(this.suspended, false),
  };
  constructor(
    private readonly power: UpdatePowerMonitor,
    private readonly automatic: () => Promise<void>,
  ) {}
  start() {
    if (this.running) return;
    void ((this.running = true), (this.suspended = false), (this.locked = this.power.getSystemIdleState(1) === 'locked'), (this.dueAt ??= Date.now() + INITIAL_DELAY_MS));
    for (const e of Object.keys(this.listeners) as PowerEvent[]) this.power.on(e, this.listeners[e]);
    this.arm();
  }
  stop() {
    void ((this.running = false), clearTimeout(this.timer), (this.timer = undefined));
    for (const e of Object.keys(this.listeners) as PowerEvent[]) this.power.off(e, this.listeners[e]);
  }
  async track<T>(operation: () => Promise<T>): Promise<T> {
    void (++this.pending, clearTimeout(this.timer), (this.timer = undefined));
    try {
      return await operation();
    } finally {
      void (--this.pending, (this.dueAt = Date.now() + CHECK_EVERY_MS), this.arm());
    }
  }
  private powerChanged(suspended: boolean, locked: boolean) {
    const wasBlocked = this.suspended || this.locked;
    void ((this.suspended = suspended), (this.locked = locked));
    if (wasBlocked && !suspended && !locked && this.dueAt !== undefined && this.dueAt <= Date.now()) this.dueAt = Date.now() + INITIAL_DELAY_MS;
    this.arm();
  }
  private arm() {
    void (clearTimeout(this.timer), (this.timer = undefined));
    if (!this.running || this.suspended || this.locked || this.pending || this.dueAt === undefined) return;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        if (this.power.getSystemIdleState(1) === 'locked') return this.powerChanged(this.suspended, true);
        void this.track(this.automatic).catch(() => {});
      },
      Math.max(0, this.dueAt - Date.now()),
    );
  }
}
