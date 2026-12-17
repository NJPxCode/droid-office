import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workspaceCommand, workspaceShortcut, type WorkspaceCommand } from '../src/client/dashboard-shortcuts.js';
function press(key: string, mods: Partial<Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>> = { metaKey: true }) {
  const e = {
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    defaultPrevented: false,
    repeat: false,
    prevented: false,
    preventDefault() {
      e.prevented = true;
    },
    stopImmediatePropagation() {},
    ...mods,
  };
  return e;
}
test('9 without Command alone stays with the terminal', () => {
  void (assert.equal(workspaceCommand(press('9', {})), undefined), assert.equal(workspaceCommand(press('9', { metaKey: true, altKey: true })), undefined));
  void (assert.equal(workspaceCommand(press('9', { metaKey: true, ctrlKey: true })), undefined), assert.deepEqual(workspaceCommand(press('9', { metaKey: true, shiftKey: true })), { action: 'floorIndex', index: 8 }));
});
test('⌘9 selects Auto beside the manual ⌘1–8 layouts, and passes through while the directory is open', () => {
  void (assert.deepEqual(workspaceCommand(press('8')), { action: 'layout', mode: 'eight' }), assert.deepEqual(workspaceCommand(press('9'), true), { action: 'auto' }));
  const ran: WorkspaceCommand[] = [];
  const inWorkspace = press('9');
  void (assert.equal(
    workspaceShortcut(inWorkspace, (c) => ran.push(c)),
    true,
  ),
  assert.equal(inWorkspace.prevented, true),
  assert.deepEqual(ran, [{ action: 'auto' }]));
  const inDirectory = press('9');
  void (assert.equal(
    workspaceShortcut(inDirectory, (c) => ran.push(c), false, 'directory'),
    false,
  ),
  assert.equal(inDirectory.prevented, false),
  assert.equal(ran.length, 1));
});
test('⇧⌘O calls the Orchestrator while ⌘O opens it', () => {
  void (assert.deepEqual(workspaceCommand(press('O', { metaKey: true, shiftKey: true })), { action: 'call' }), assert.deepEqual(workspaceCommand(press('o')), { action: 'orchestrator' }));
  assert.equal(workspaceCommand(press('O', { shiftKey: true })), undefined);
});
