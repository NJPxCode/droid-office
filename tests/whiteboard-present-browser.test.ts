import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSync } from 'esbuild';
import { browserStatus, closeBrowser, launchBrowser, newIsolatedContext } from '../src/server/whiteboard-browser.js';
import { applyOps, emptyBoard, OWNER_AUTHOR } from '../src/shared/whiteboard.js';

const browser = browserStatus();

interface CompanionRun {
  present(id: string, card?: string): void;
  load(busy: boolean): Promise<void>;
  receipts: unknown[];
}

test('companion acknowledges actual Board placement without changing keyboard focus', { skip: !browser.installed && `Chromium is not installed in ${browser.path}` }, async (t) => {
  t.after(closeBrowser);
  const ctx = await newIsolatedContext(await launchBrowser());
  const url = 'http://present.test';
  await ctx.route(`${url}/`, (route) => route.fulfill({ contentType: 'text/html', body: '<input id="composer">' }));
  const page = await ctx.newPage();
  await page.goto(url);
  const board = applyOps(emptyBoard(), [{ op: 'card.create', card: 'plan', kind: 'canvas', title: 'Plan' }], OWNER_AUTHOR, 1, 1);
  assert.ok(board.ok);
  const bundle = buildSync({
    bundle: true,
    format: 'iife',
    write: false,
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { createDashboardPresenter } from './src/client/dashboard/present';
        import { createWorkspace } from './src/client/dashboard/workspace';
        import { createPane } from './src/client/dashboard-pane';
        import { OWNER_ABILITIES } from './src/client/dashboard-guest';
        import { store } from './src/client/state';
        import { openWhiteboard } from './src/client/ui/whiteboard';
        window.mount = (board) => {
          const floor = 'office';
          const receipts = [];
          const net = { send: msg => receipts.push(msg) };
          const connection = { live: () => true, abilities: OWNER_ABILITIES, status: { authorized: true, floor }, net };
          store.apply({ t: 'whiteboard', floor, update: { kind: 'snapshot', board, epoch: 'e' } });
          let blocked = false;
          const lazy = Promise.withResolvers();
          const workspace = createWorkspace(connection, () => {
            if (workspace.panes[1]) return;
            const pane = createPane({ ...workspace.paneControls, net, live: connection.live, mission: () => store.missionControl, floor: () => floor, whiteboard: () => lazy.promise }, 1);
            workspace.panes[1] = pane;
            document.body.append(pane.el);
            pane.update({ whiteboard: true, covered: false, maximized: false, focused: false, takeFocus: workspace.takeFocus });
          });
          const presenter = createDashboardPresenter({ connection, workspace, showingWorkers: () => blocked });
          document.body.append(presenter.noticeEl);
          document.querySelector('input').focus();
          return {
            present(receipt, card = 'plan') {
              presenter.receive({ t: 'whiteboard.present', floor, card, receipt, by: { id: 'w', name: 'Worker', color: '#aaa' } });
            },
            async load(busy) {
              blocked = busy;
              lazy.resolve({ openWhiteboard });
              await lazy.promise;
            },
            receipts,
          };
        };`,
    },
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const result = await page.evaluate(async (snapshot) => {
    const win = window as typeof window & { mount(board: typeof snapshot): CompanionRun };
    const run = win.mount(snapshot);
    run.present('first');
    const beforeMount = run.receipts.length;
    await run.load(false);
    run.present('repeat');
    run.present('missing', 'absent');
    await run.load(true);
    run.present('blocked');
    return { beforeMount, receipts: run.receipts, focused: document.activeElement?.id };
  }, board.board);
  assert.equal(result.beforeMount, 0);
  assert.deepEqual(result.receipts, [
    { t: 'whiteboard.receipt', receipt: 'first', placement: 'opened' },
    { t: 'whiteboard.receipt', receipt: 'repeat', placement: 'already_visible' },
    { t: 'whiteboard.receipt', receipt: 'missing', placement: 'unknown' },
    { t: 'whiteboard.receipt', receipt: 'blocked', placement: 'notice' },
  ]);
  assert.equal(result.focused, 'composer');
  assert.equal(await page.locator('.wb.inline.wb-on-card').count(), 1);
  assert.equal(await page.locator('.dash-present-notice').isVisible(), true);

  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1_000);
  const slow = await page.evaluateHandle((snapshot) => {
    const win = window as typeof window & { mount(board: typeof snapshot): CompanionRun };
    const run = win.mount(snapshot);
    run.present('slow');
    return run;
  }, board.board);
  await page.clock.fastForward(1_000);
  const deferred = [{ t: 'whiteboard.receipt', receipt: 'slow', placement: 'deferred' }];
  assert.deepEqual(await slow.evaluate((run) => run.receipts), deferred);
  await slow.evaluate((run) => run.load(true));
  assert.deepEqual(await slow.evaluate((run) => run.receipts), deferred);
  assert.equal(await page.locator('.dash-pane').last().locator('.wb-grid').count(), 1);
  assert.equal(await page.locator('.dash-present-notice').last().isVisible(), true);
  await slow.evaluate((run) => run.load(false));
  const tile = page.locator('.dash-pane').last().locator('button.wb-tile');
  await tile.focus();
  assert.equal(await tile.evaluate((el) => el === document.activeElement), true);
  await slow.evaluate((run) => run.present('grid'));
  assert.deepEqual(await slow.evaluate((run) => run.receipts.at(-1)), { t: 'whiteboard.receipt', receipt: 'grid', placement: 'notice' });
  assert.equal(await tile.evaluate((el) => el === document.activeElement), true);
});
