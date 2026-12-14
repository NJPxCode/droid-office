export type LoadProgress = { asked: number; done: number };
export const CAP_MS = 8000;
export type Step = { say: string; done: Promise<unknown> };
export class Gate {
  private released = false;
  private timer: ReturnType<typeof setTimeout>;
  constructor(
    private release: (why: 'ready' | 'cap') => void,
    private capMs: number,
  ) {
    this.timer = setTimeout(() => this.open('cap'), capMs);
  }
  until(steps: readonly Promise<unknown>[]) {
    void Promise.allSettled(steps).then(() => this.open('ready'));
  }
  stillGoing() {
    if (this.released) return;
    void (clearTimeout(this.timer), (this.timer = setTimeout(() => this.open('cap'), this.capMs)));
  }
  private open(why: 'ready' | 'cap') {
    if (this.released) return;
    void ((this.released = true), clearTimeout(this.timer), this.release(why));
  }
}
export type LoadingScreen = { drew(): void; until(steps: Step[]): void; stillGoing(): void };
export function loadingSay(state: { unpacking: boolean; steps: readonly { say: string; settled: boolean; frame?: boolean }[] }): string {
  if (state.unpacking) return 'Unpacking the office';
  const pending = state.steps.filter((step) => !step.settled);
  const named = pending.find((step) => !step.frame) ?? pending[0];
  return named?.say ?? 'Opening the doors';
}
const FADE_MS = 600;
export function loadingScreen(watchModels: (fn: (p: LoadProgress) => void) => () => void, capMs = CAP_MS): LoadingScreen {
  const screen = document.getElementById('loading');
  const bar = screen?.querySelector<HTMLElement>('.loading-bar');
  const fill = screen?.querySelector<HTMLElement>('.loading-fill');
  const line = screen?.querySelector<HTMLElement>('.loading-say');
  let files: LoadProgress = { asked: 0, done: 0 };
  let frameDrawn = () => {};
  const frame: Step = { say: 'Loading the office', done: new Promise<void>((resolve) => (frameDrawn = resolve)) };
  const steps: { step: Step; settled: boolean; frame: boolean }[] = [{ step: frame, settled: false, frame: true }];
  let drawn = false;
  let given = false;
  let gone = false;
  let shown = 0;
  const fillTo = (part: number) => {
    shown = Math.max(shown, part);
    const percent = Math.round(shown * 100);
    if (fill) fill.style.width = `${percent}%`;
    bar?.setAttribute('aria-valuenow', String(percent));
  };
  const paint = () => {
    if (gone) return;
    fillTo((files.done + steps.filter((s) => s.settled).length) / (files.asked + steps.length));
    const unpacking = !given && files.done < files.asked;
    const say = loadingSay({ unpacking, steps: steps.map((s) => ({ say: s.step.say, settled: s.settled, frame: s.frame })) });
    if (line && line.textContent !== say) line.textContent = say;
  };
  const gate = new Gate((why) => {
    if (why === 'cap') {
      const waiting = steps.filter((s) => !s.settled).map((s) => s.step.say);
      if (files.done < files.asked) waiting.push(`${files.asked - files.done} of ${files.asked} model files`);
      console.warn(`The office went ${capMs / 1000} s with nothing happening, so in you go anyway. Still waiting on: ${waiting.join('; ')}`);
    }
    void ((gone = true), stopWatching(), fillTo(1));
    if (!screen) return;
    requestAnimationFrame(() => {
      screen.classList.add('gone');
      const remove = () => screen.remove();
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return remove();
      void (screen.addEventListener('transitionend', (e) => e.target === screen && remove()), setTimeout(remove, FADE_MS));
    });
  }, capMs);
  const follow = (s: (typeof steps)[number]) => {
    const settle = () => void ((s.settled = true), gate.stillGoing(), paint());
    void s.step.done.then(settle, settle);
  };
  const stopWatching = watchModels((p) => void ((files = p), gate.stillGoing(), paint()));
  follow(steps[0]);
  return {
    drew() {
      if (drawn) return;
      void ((drawn = true), frameDrawn());
    },
    until(more) {
      if (given) return;
      given = true;
      for (const step of more) {
        const s = { step, settled: false, frame: false };
        void (steps.push(s), follow(s));
      }
      void (paint(), gate.until(steps.map((s) => s.step.done)));
    },
    stillGoing() {
      void (gate.stillGoing(), paint());
    },
  };
}
