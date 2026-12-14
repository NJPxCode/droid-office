import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HIDDEN_FRAME_RATE, HtmlFullScreen, INPUT_REAPPLY_TICK_MS, INPUT_REAPPLY_TRAIL_MS, InputFrameRate, PageVisibility, windowVisible, TextureLedger } from '../src/desktop/presenter-model.js';
test('the texture ledger releases each texture once and only when asked', () => {
  const released: string[] = [];
  const texture = (name: string) => ({ release: () => released.push(name) });
  const ledger = new TextureLedger();
  const a = ledger.hold(texture('a'));
  const b = ledger.hold(texture('b'));
  const c = ledger.hold(texture('c'));
  void (assert.equal(ledger.size, 3), assert.equal(ledger.release(b), true), assert.equal(ledger.release(b), false), assert.equal(ledger.release(999), false), assert.deepEqual(released, ['b']), ledger.releaseAll());
  void (assert.deepEqual(released.sort(), ['a', 'b', 'c']), assert.equal(ledger.size, 0), assert.equal(ledger.release(a), false), assert.equal(ledger.release(c), false));
});
test('hiding the page stops painting, slows its frame rate to the floor and tells the office page; showing undoes all of it', () => {
  const calls: string[] = [];
  const gate = new PageVisibility({ startPainting: () => calls.push('start'), stopPainting: () => calls.push('stop'), setFrameRate: (fps) => calls.push(`rate ${fps}`), notify: (visible) => calls.push(`notify ${visible}`) });
  void (gate.setDisplayRate(120), assert.deepEqual(calls.splice(0), ['rate 120']), gate.set(true), assert.deepEqual(calls, [], 'already visible: nothing happens'), gate.set(false));
  void (assert.deepEqual(calls.splice(0), ['stop', `rate ${HIDDEN_FRAME_RATE}`, 'notify false']), assert.equal(gate.isVisible(), false), gate.set(false), assert.deepEqual(calls, [], 'hiding twice does nothing'));
  void (gate.setDisplayRate(60), assert.deepEqual(calls.splice(0), [`rate ${HIDDEN_FRAME_RATE}`], 'a display change while hidden keeps the floor'), gate.set(true));
  assert.deepEqual(calls.splice(0), ['start', 'rate 60', 'notify true']);
});
test('a window report with no verdict counts as visible, only an explicit false hides', () =>
  void (assert.equal(windowVisible({}), true), assert.equal(windowVisible({ visible: true }), true), assert.equal(windowVisible({ visible: false }), false)));
test('a visible page is always asked for the display rate and a hidden one for the floor, however often it is set again', () => {
  const rates: number[] = [];
  const gate = new PageVisibility({ startPainting: () => {}, stopPainting: () => {}, setFrameRate: (fps) => rates.push(fps), notify: () => {} });
  void (assert.equal(gate.expectedRate(), 60, 'before the display is known a visible page runs at the default'), gate.setDisplayRate(120), gate.set(false), gate.set(true), gate.reapply(), gate.reapply());
  void (assert.deepEqual(rates, [120, HIDDEN_FRAME_RATE, 120, 120, 120]), assert.equal(gate.expectedRate(), 120), gate.set(false), (rates.length = 0), gate.reapply(), assert.deepEqual(rates, [HIDDEN_FRAME_RATE]));
  void (gate.set(true), gate.setDisplayRate(60), assert.equal(rates.at(-1), 60, 'a display change while visible follows at once'), assert.equal(gate.expectedRate(), 60));
});
function inputRateHarness(visible = true) {
  let clock = 0;
  let sets = 0;
  const repeats: { fn: () => void; ms: number; next: number; live: boolean }[] = [];
  const state = { visible };
  const keeper = new InputFrameRate({
    now: () => clock,
    repeat: (fn, ms) => {
      const timer = { fn, ms, next: clock + ms, live: true };
      return repeats.push(timer), () => void (timer.live = false);
    },
    reapply: () => void sets++,
    isVisible: () => state.visible,
  });
  const advance = (ms: number) => {
    const end = clock + ms;
    for (;;) {
      const due = repeats.filter((t) => t.live && t.next <= end).sort((a, b) => a.next - b.next)[0];
      if (!due) break;
      void ((clock = due.next), (due.next += due.ms), due.fn());
    }
    clock = end;
  };
  return { keeper, advance, state, sets: () => sets, running: () => repeats.some((t) => t.live) };
}
test('input sets the frame rate again at a steady pace until a while after the last event, then stops', () => {
  const h = inputRateHarness();
  void (h.keeper.onInput(), assert.equal(h.sets(), 1, 'the first event sets it at once'));
  for (let i = 0; i < 100; i++) void (h.advance(8), h.keeper.onInput());
  const during = h.sets();
  void (assert.ok(during >= 800 / INPUT_REAPPLY_TICK_MS - 2, `${during} sets in 0.8 s of input, several per frame`), assert.equal(h.running(), true), h.advance(INPUT_REAPPLY_TRAIL_MS - 10));
  void (assert.equal(h.running(), true, 'still setting just before the trailing time'), h.advance(20), assert.equal(h.running(), false, 'stopped after the trailing time'));
  const after = h.sets();
  void (h.advance(10_000), assert.equal(h.sets(), after, 'nothing runs while the page is idle'), h.keeper.onInput(), assert.equal(h.running(), true, 'input after a pause starts it again'));
});
test('a hidden page is never set again by input, and stopping ends the pace', () => {
  const hidden = inputRateHarness(false);
  void (hidden.keeper.onInput(), hidden.advance(1000), assert.equal(hidden.sets(), 0), assert.equal(hidden.running(), false));
  const h = inputRateHarness();
  void (h.keeper.onInput(), h.advance(10), (h.state.visible = false));
  const before = h.sets();
  void (h.advance(20), assert.equal(h.sets(), before, 'the pace ends once the page is hidden'), assert.equal(h.running(), false), (h.state.visible = true), h.keeper.onInput(), h.keeper.stop());
  assert.equal(h.running(), false, 'a stopped keeper schedules nothing further');
});
test('page full screen takes the visible window full screen, never the page window, and gives it back', () => {
  const calls: string[] = [];
  let full = false;
  const exits: number[] = [];
  const win = { isFullScreen: () => full, setFullScreen: (on: boolean) => void (calls.push(on ? 'enter' : 'leave'), (full = on)) };
  const fs = new HtmlFullScreen(win, () => exits.push(1));
  void (fs.enter(), assert.equal(fs.isActive, true), assert.deepEqual(calls, ['enter']), fs.enter(), assert.deepEqual(calls, ['enter'], 'a second request (a video inside a full-screen card) changes nothing'));
  void (fs.leave(), assert.equal(fs.isActive, false), assert.deepEqual(calls, ['enter', 'leave']), fs.windowLeft(), assert.deepEqual(exits, [], 'the window leaving because the page left asks nothing more of the page'));
  void ((calls.length = 0), (full = true), fs.enter(), fs.leave(), assert.deepEqual(calls, []), assert.equal(full, true), (calls.length = 0), (full = false), fs.enter(), (full = false), fs.windowLeft());
  void (assert.deepEqual(exits, [1]), fs.leave(), assert.deepEqual(calls, ['enter'], 'the window is not toggled again once the owner has left'));
});
