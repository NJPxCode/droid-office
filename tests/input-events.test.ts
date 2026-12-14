import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BINDING_NAME, MAX_PAYLOAD, parseHostMessage, trustedContext } from '../src/desktop/input-bridge.ts';
test('host messages: only the four known shapes pass, and size and numbers are checked', () => {
  void (assert.equal(BINDING_NAME, '__droidOfficeHost'), assert.deepEqual(parseHostMessage('{"t":"lock","id":3,"raw":true,"activation":false}'), { t: 'lock', id: 3, raw: true, activation: false }));
  void (assert.deepEqual(parseHostMessage('{"t":"exit"}'), { t: 'exit' }), assert.deepEqual(parseHostMessage('{"t":"escUp","prevented":true}'), { t: 'escUp', prevented: true }));
  assert.deepEqual(parseHostMessage('{"t":"editable","on":true,"x":1,"y":2,"w":3,"h":4}'), { t: 'editable', on: true, x: 1, y: 2, w: 3, h: 4 });
  assert.deepEqual(parseHostMessage('{"t":"exit","cmd":"rm -rf /"}'), { t: 'exit' });
  for (const bad of [
    '',
    'not json',
    '[]',
    'null',
    '1',
    '{"t":"nope"}',
    '{"t":"lock"}',
    '{"t":"lock","id":"3","raw":true,"activation":true}',
    '{"t":"lock","id":1,"raw":1,"activation":true}',
    '{"t":"escUp"}',
    '{"t":"editable","on":true,"x":1,"y":2,"w":3}',
    '{"t":"editable","on":true,"x":1e9,"y":2,"w":3,"h":4}',
    '{"t":"editable","on":true,"x":"1","y":2,"w":3,"h":4}',
  ])
    assert.equal(parseHostMessage(bad), null, bad);
  void (assert.equal(parseHostMessage({ t: 'exit' }), null), assert.equal(parseHostMessage(`{"t":"exit","pad":"${'x'.repeat(MAX_PAYLOAD)}"}`), null));
});
test('only the office main frame at the office origin may call the binding', () => {
  const origin = 'http://localhost:4600';
  const ok = { id: 4, origin, auxData: { frameId: 'F1', isDefault: true } };
  void (assert.equal(trustedContext(ok, 'F1', origin), true), assert.equal(trustedContext({ ...ok, auxData: { frameId: 'F2', isDefault: true } }, 'F1', origin), false, 'an iframe'));
  assert.equal(trustedContext({ ...ok, auxData: { frameId: 'F1', isDefault: false } }, 'F1', origin), false, 'an isolated world');
  void (assert.equal(trustedContext({ ...ok, origin: 'https://example.com' }, 'F1', origin), false, 'another origin'), assert.equal(trustedContext({ ...ok, auxData: undefined }, 'F1', origin), false));
  void (assert.equal(trustedContext(undefined, 'F1', origin), false), assert.equal(trustedContext(ok, undefined, origin), false), assert.equal(trustedContext(ok, 'F1', undefined), false));
});
