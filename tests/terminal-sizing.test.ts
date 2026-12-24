import assert from 'node:assert/strict';
import test from 'node:test';
import { createTerminalSizer } from '../src/client/ui/terminal/size.js';

function viewer(shared: boolean, ready = true) {
  const local = { cols: 88, rows: 29 };
  const grid = shared ? { cols: 134, rows: 39 } : local;
  const sent: (typeof local)[] = [];
  const term = {
    ...grid,
    resize(cols: number, rows: number) {
      this.cols = cols;
      this.rows = rows;
    },
  };
  let connected = ready;
  let warning = false;
  const sizer = createTerminalSizer({ term, canSend: () => connected, disconnected: () => warning, sendResize: (cols, rows) => sent.push({ cols, rows }) });
  const fit = (size = local, typing = false) => sizer.sendSize(typing, () => size);
  const attach = () => void (sizer.onSnapshot(grid.cols, grid.rows, shared, true), (connected = true));
  if (ready) void (attach(), fit());
  return {
    attach,
    sent,
    fit,
    sizer,
    reconnect() {
      connected = false;
      warning = true;
      sizer.markBoxChanged();
      fit({ cols: 88, rows: 25 });
      attach();
      warning = false;
      sizer.markBoxChanged();
      fit();
    },
  };
}

test('a resize while waiting for the initial shared checkpoint claims the new grid once ready', () => {
  const { attach, sent, fit, sizer } = viewer(true, false);
  fit();
  const resized = { cols: 105, rows: 34 };
  sizer.markBoxChanged();
  fit(resized);
  assert.deepEqual(sent, []);
  attach();
  fit(resized);
  assert.deepEqual(sent, [resized]);
});

test('a disconnect before the first measurement does not claim the shared grid', () => {
  const { reconnect, sent } = viewer(true, false);
  reconnect();
  assert.deepEqual(sent, []);
});

test('reconnecting a passive viewer keeps the shared PTY until it types', () => {
  const { sent, fit, sizer, reconnect } = viewer(true);
  reconnect();
  reconnect();
  assert.deepEqual(sent, []);
  assert.equal(sizer.needsClaimOnInput(), true);
  fit(undefined, true);
  assert.deepEqual(sent, [{ cols: 88, rows: 29 }]);

  const early = viewer(true, false);
  early.attach();
  early.sizer.sendSize(true, () => undefined);
  assert.deepEqual(early.sent, []);
  early.fit();
  assert.deepEqual(early.sent, [{ cols: 88, rows: 29 }]);
});

test('a genuine pane resize still fits after reconnect, alone or shared', () => {
  for (const shared of [false, true]) {
    const { sent, fit, sizer, reconnect } = viewer(shared);
    reconnect();
    sizer.markBoxChanged();
    fit({ cols: 90, rows: 31 });
    assert.deepEqual(sent, [{ cols: 90, rows: 31 }]);
  }
});
