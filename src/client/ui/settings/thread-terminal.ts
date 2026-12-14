import type { Net } from '../../net';
import { store } from '../../state';
import { guestTokenOn } from '../../token';
import { h } from '../dom';
import { isDefaultTerminalPrefs, onTerminalPrefs, resetTerminalPrefs, setTerminalPrefs, terminalPrefs, type TerminalPrefs } from '../terminal-prefs';
import { onTermFontSize, setTermFontSize, termFontSize, TERM_FONT_DEFAULT, TERM_FONT_MAX, TERM_FONT_MIN, TERM_FONT_STEP } from '../term-font';
import { isDefaultThreadViewPrefs, onThreadViewPrefs, resetThreadViewPrefs, setThreadViewPrefs, threadViewPrefs, type ThreadViewPrefs } from '../thread-view-prefs';
import { card, desc, group, radios, toggle } from './helpers';
export function threadRows() {
  const choose = <K extends keyof ThreadViewPrefs>(key: K, label: string, options: readonly (readonly [ThreadViewPrefs[K], string])[]) =>
    radios<ThreadViewPrefs[K]>(
      label,
      options,
      () => threadViewPrefs()[key],
      (value) => setThreadViewPrefs({ [key]: value } as Partial<ThreadViewPrefs>),
    );
  const textSize = choose('textSize', 'Text size', [
    ['sm', 'Small'],
    ['md', 'Default'],
    ['lg', 'Large'],
    ['xl', 'Extra large'],
  ]);
  const font = choose('font', 'Font', [
    ['sans', 'Sans'],
    ['serif', 'Serif'],
    ['mono', 'Mono'],
  ]);
  const spacing = choose('spacing', 'Spacing', [
    ['compact', 'Compact'],
    ['default', 'Default'],
    ['relaxed', 'Relaxed'],
  ]);
  const width = choose('width', 'Column width', [
    ['narrow', 'Narrow'],
    ['default', 'Default'],
    ['wide', 'Wide'],
    ['full', 'Full width'],
  ]);
  const work = choose('work', 'Work between replies', [
    ['steps', 'Show each step'],
    ['fold', 'Fold finished work'],
  ]);
  const steps = choose('steps', 'Tool steps', [
    ['statements', 'Top-level statements'],
    ['calls', 'Individual calls'],
  ]);
  const tools = choose('tools', 'Tool calls', [
    ['folded', 'Folded'],
    ['open', 'Open'],
  ]);
  const thinking = choose('thinking', 'Thinking', [
    ['hidden', 'Hidden'],
    ['folded', 'Folded'],
    ['open', 'Open'],
  ]);
  const restore = h('button.btn', { type: 'button', onclick: resetThreadViewPrefs }, 'Restore defaults') as HTMLButtonElement;
  const paint = () => {
    for (const radio of [textSize, font, spacing, width, work, steps, tools, thinking]) radio.paint();
    restore.disabled = isDefaultThreadViewPrefs(threadViewPrefs());
  };
  paint();
  const off = onThreadViewPrefs(paint);
  return {
    groups: [
      group(
        'Reading',
        card('Text size', { desc: desc('How big a conversation reads. Tool rows, code and the message box scale with it.'), control: textSize.row }),
        card('Font', { desc: desc('The typeface for messages and thinking. Code, diffs and tool rows keep their own.'), control: font.row }),
        card('Spacing', { desc: desc('The room between messages, and between the lines of one.'), control: spacing.row }),
        card('Column width', { desc: desc('How wide the conversation runs. The message box and plan follow it.'), control: width.row }),
      ),
      group(
        'Tools & thinking',
        card('Work between replies', {
          desc: desc(
            'The tool calls and thoughts a worker runs between its messages. Folded, finished work closes under one line you can open (“Worked for 23s”), while work still running shows each step. Failures, handoffs and files to preview stay outside the fold, and work waiting on you stays open.',
          ),
          control: work.row,
        }),
        card('Tool steps', { desc: desc('When Droid groups tool calls under a statement, show one line you can open instead of each call underneath.'), control: steps.row }),
        card('Tool calls', { desc: desc('Whether commands, edits and subagent results start open or folded. A row you open or close yourself stays as you left it.'), control: tools.row }),
        card('Thinking', { desc: desc('Whether a finished thought starts hidden, folded or open. Hidden, a live thought shows only how long it has run.'), control: thinking.row }),
      ),
      group(null, card('Restore Thread defaults', { desc: desc('Put every Thread setting back to how it came.'), control: restore })),
    ],
    dispose: off,
  };
}
export function terminalRows(net: Net) {
  const choose = <K extends keyof TerminalPrefs>(key: K, label: string, options: readonly (readonly [TerminalPrefs[K], string])[]) =>
    radios<TerminalPrefs[K]>(
      label,
      options,
      () => terminalPrefs()[key],
      (value) => setTerminalPrefs({ [key]: value } as Partial<TerminalPrefs>),
    );
  const switchFor = (key: 'cursorBlink' | 'gpu', label: string) =>
    toggle(
      label,
      () => terminalPrefs()[key],
      (on) => setTerminalPrefs({ [key]: on }),
    );
  const size = h('input', { type: 'range', min: TERM_FONT_MIN, max: TERM_FONT_MAX, step: TERM_FONT_STEP, 'aria-label': 'Terminal text size' }) as HTMLInputElement;
  const sizeValue = h('span.vol-pct');
  size.addEventListener('input', () => {
    if (Number(size.value) !== termFontSize()) setTermFontSize(Number(size.value));
  });
  const lineHeight = choose('lineHeight', 'Line spacing', [
    ['compact', 'Compact'],
    ['default', 'Default'],
    ['relaxed', 'Relaxed'],
  ]);
  const cursorStyle = choose('cursorStyle', 'Cursor shape', [
    ['block', 'Block'],
    ['bar', 'Bar'],
    ['underline', 'Underline'],
  ]);
  const blink = switchFor('cursorBlink', 'Cursor blink');
  const gpu = switchFor('gpu', 'GPU text');
  const shell = guestTokenOn()
    ? undefined
    : toggle(
        'Shell prompt integration',
        () => store.shellIntegration.on,
        (on) => net.send({ t: 'shellIntegration.set', on }),
      );
  const speed = choose('scrollSpeed', 'Scroll speed', [
    ['slow', 'Slow'],
    ['default', 'Default'],
    ['fast', 'Fast'],
  ]);
  const option = choose('optionIsMeta', 'Option key', [
    [true, 'Sends Meta'],
    [false, 'Types characters'],
  ]);
  const restore = h('button.btn', { type: 'button', onclick: () => void (resetTerminalPrefs(), setTermFontSize(TERM_FONT_DEFAULT)) }, 'Restore defaults') as HTMLButtonElement;
  const paint = () => {
    const px = termFontSize();
    void ((size.value = String(px)), size.style.setProperty('--fill', `${((px - TERM_FONT_MIN) / (TERM_FONT_MAX - TERM_FONT_MIN)) * 100}%`), (sizeValue.textContent = `${px} px`));
    for (const choice of [lineHeight, cursorStyle, blink, gpu, speed, option]) choice.paint();
    restore.disabled = isDefaultTerminalPrefs(terminalPrefs()) && px === TERM_FONT_DEFAULT;
  };
  paint();
  const offs = [onTerminalPrefs(paint), onTermFontSize(paint)];
  if (shell) {
    const paintShell = () => void (shell.paint(), (shell.el.input.disabled = !net.up));
    void (paintShell(), offs.push(store.on('shellIntegration', paintShell), net.onStatus(paintShell)));
  }
  return {
    groups: [
      group(
        'Text',
        card('Terminal text size', { desc: desc('How big terminal text draws. The A− and A+ buttons over a terminal change it too.'), control: h('div.volume', {}, size, sizeValue) }),
        card('Line spacing', { desc: desc('The room between rows of text. Compact fits the most rows on screen.'), control: lineHeight.row }),
        card('GPU text', {
          desc: desc('Draws streaming output with WebGL, using a third to almost half less CPU. Selection, Find, history and images still draw as text, and so do glass themes. Applies to terminals opened afterwards.'),
          control: gpu.el,
        }),
      ),
      group(
        'Cursor',
        card('Cursor shape', { desc: desc('How the cursor draws while a terminal has focus. Unfocused, it is an outline.'), control: cursorStyle.row }),
        card('Cursor blink', { desc: desc('Off keeps the cursor steady.'), control: blink.el }),
      ),
      group('Scrolling', card('Scroll speed', { desc: desc('How far each wheel notch or trackpad swipe moves through history. Hold Option (Alt) to scroll five times faster.'), control: speed.row })),
      group(
        'Keyboard',
        card('Option key', {
          desc: desc(
            'On a Mac, Sends Meta makes Option+letter a Meta shortcut, such as Option+B and Option+F to jump by word in a shell. Types characters lets Option type what your keyboard layout puts on it, such as @ or € on many European layouts. Option+Arrow and Option+Delete move and delete by word either way.',
          ),
          control: option.row,
        }),
      ),
      group(null, card('Restore Terminal defaults', { desc: desc('Reset terminal preferences in this browser, including text size.'), control: restore })),
      ...(shell
        ? [group('Office-wide', card('Shell prompt integration', { desc: desc('Mark prompts and command results in new zsh sessions for Boss Shell and shell workers on all floors. Running shells are unchanged.'), control: shell.el }))]
        : []),
    ],
    dispose: () => {
      for (const off of offs) off();
    },
  };
}
