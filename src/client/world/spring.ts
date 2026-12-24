export class Spring {
  value = 0;
  velocity = 0;
  constructor(
    private readonly stiffness: number,
    private readonly damping: number,
  ) {}
  step(target: number, dt: number): number {
    // The idle loop draws every 200 ms, far past where one explicit step stays stable.
    const steps = Math.max(1, Math.ceil(dt * 90));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      this.velocity += (this.stiffness * (target - this.value) - this.damping * this.velocity) * h;
      this.value += this.velocity * h;
    }
    return this.value;
  }
  reset() {
    this.value = this.velocity = 0;
  }
}
