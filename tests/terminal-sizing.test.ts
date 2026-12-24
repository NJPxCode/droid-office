import assert from 'node:assert/strict';
import test from 'node:test';
import { createTerminalSizer } from '../src/client/ui/terminal/size.js';

function viewer(shared: boolean) {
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
  let connected = true;
  const sizer = createTerminalSizer({ term, canSend: () => connected, sendResize: (cols, rows) => sent.push({ cols, rows }) });
  const fit = (size = local, typing = false) => sizer.sendSize(typing, () => size);
  const attach = () => sizer.onSnapshot(grid.cols, grid.rows, shared, true);
  attach();
  fit();
  return {
    sent,
    fit,
    sizer,
    reconnect() {
      connected = false;
      sizer.markBoxChanged();
      fit({ cols: 88, rows: 25 });
      attach();
      connected = true;
      sizer.markBoxChanged();
      fit();
    },
  };
}

test('reconnecting a passive viewer keeps the shared PTY until it types', () => {
  const { sent, fit, sizer, reconnect } = viewer(true);
  reconnect();
  reconnect();
  assert.deepEqual(sent, []);
  assert.equal(sizer.needsClaimOnInput(), true);
  fit(undefined, true);
  assert.deepEqual(sent, [{ cols: 88, rows: 29 }]);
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
