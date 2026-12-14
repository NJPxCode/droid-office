import { type MdIconName, mdIcon } from './svg/dom';
export { mdIcon, type MdIconName };
export function wireIconCopy(btn: HTMLButtonElement, getText: () => string, labels: { idle: string; done: string }, opts: { size?: number; ms?: number } = {}): void {
  const size = opts.size ?? 12;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const show = (done: boolean) =>
    void (btn.replaceChildren(mdIcon(done ? 'check' : 'copy', size)), btn.setAttribute('aria-label', done ? labels.done : labels.idle), (btn.title = done ? labels.done : labels.idle), btn.classList.toggle('copied', done));
  show(false);
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clip?.writeText) return;
    void clip
      .writeText(getText())
      .then(() => {
        show(true);
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => ((timer = undefined), show(false)), opts.ms ?? 2000);
      })
      .catch(() => {});
  });
}
