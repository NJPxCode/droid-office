import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Mesh, MeshToonMaterial } from 'three';
import { gunSkin, GUN_SKINS } from '../src/client/gun-skins.js';
import { rAction } from '../src/client/runtime/world-interaction/targeting.js';
import { disposeGun, magnum, parseMagnum, setCylinder } from '../src/client/world/gun.js';
import { setGunSkin } from '../src/client/world/gun-finish.js';
import { GUN_TRICKS, GunMotion, type GunCue } from '../src/client/world/gun-motion.js';
import type { MissionControlState } from '../src/shared/mission-control.js';
import type { WorkerInfo } from '../src/shared/protocol.js';

test('R prioritizes sleeping desks and started Orchestrators with any sidearm or none', () => {
  const desk = { kind: 'desk', deskId: 'desk-1' } as const;
  const orchestrator = { kind: 'orchestrator' } as const;
  const missionControl: MissionControlState = { orchestrator: { settings: { on: true }, team: [] }, bots: [] };
  const worker = { id: 'w-1', kind: 'agent', status: 'offline' } as WorkerInfo;
  const store = { workerAtDesk: (id: string) => (id === desk.deskId ? worker : undefined), missionControl };
  for (const arm of [null, 'wand', 'magnum'] as const) {
    const fallback = arm === 'magnum' ? { kind: 'reload', label: 'Reload' } : null;
    delete missionControl.orchestrator.agent;
    for (const target of [null, { kind: 'issues' }, { ...desk, deskId: 'desk-2' }, orchestrator] as const) assert.deepEqual(rAction(target, store, arm), fallback);
    worker.kind = 'agent';
    worker.status = 'offline';
    assert.deepEqual(rAction(desk, store, arm), { kind: 'resume', label: 'Resume', worker });
    worker.kind = 'shell';
    worker.status = 'exited';
    assert.deepEqual(rAction(desk, store, arm), { kind: 'resume', label: 'Restart', worker });
    worker.status = 'working';
    assert.deepEqual(rAction(desk, store, arm), fallback);
    missionControl.orchestrator.agent = { worker, team: [] };
    assert.deepEqual(rAction(orchestrator, store, arm), { kind: 'restart', label: 'Restart' });
    assert.deepEqual(rAction(null, store, arm), fallback);
  }
});

test('Space Gray is the fallback and every finish paints both current and later instances of the shipped prop', async () => {
  assert.equal(gunSkin(undefined).id, 'space-gray');
  assert.equal(gunSkin('missing').id, 'space-gray');
  const first = magnum();
  const bytes = await readFile(new URL('../src/client/public/props/magnum.glb', import.meta.url));
  await parseMagnum(Uint8Array.from(bytes).buffer);
  const color = (prop: typeof first, name: string) => {
    const mesh = prop.getObjectByName(name);
    assert.ok(mesh instanceof Mesh && mesh.material instanceof MeshToonMaterial);
    return `#${mesh.material.color.getHexString()}`;
  };
  assert.equal(color(first, 'gun-grip'), gunSkin('space-gray').grip);
  assert.equal(color(first, 'gun-frame'), '#494a4f');
  assert.equal(color(first, 'gun-cylinder'), '#58595f');
  for (const skin of GUN_SKINS) {
    setGunSkin(skin.id);
    const second = magnum();
    for (const instance of [first, second]) {
      assert.equal(color(instance, 'gun-frame'), skin.frame);
      assert.equal(color(instance, 'gun-grip'), skin.grip);
      assert.equal(color(instance, 'gun-cylinder'), skin.steel);
      assert.equal(color(instance, 'gun-sight'), skin.accent);
    }
    disposeGun(second);
  }
  setCylinder(first, 1, 0, 0.5);
  assert.ok(first.getObjectByName('magnum-charge-dial')?.visible);
  setCylinder(first, 0, 0);
  assert.equal(first.getObjectByName('magnum-charge-dial')?.visible, false);
  disposeGun(first);
  setGunSkin('space-gray');
});

test('all six tricks and reload return to rest with the same cues across frame rates', () => {
  const motion = new GunMotion();
  motion.draw();
  motion.update(1);
  const idle = { ...motion.pose };
  assert.equal(GUN_TRICKS.length, 6);
  const signatures = new Set<string>();
  for (const id of [...GUN_TRICKS.map((item) => item.id), 'reload'] as const) {
    const run = (hz: number) => {
      const cues: GunCue[] = [];
      assert.ok(motion.trick(id));
      let travel = 0;
      for (let frame = 0; motion.doing && frame < 4 * hz; frame++) {
        cues.push(...motion.update(1 / hz));
        const pose = motion.pose!;
        assert.ok(Object.values(pose).every(Number.isFinite));
        assert.ok(pose.left >= 0 && pose.left <= 1 && pose.dial >= 0 && pose.dial <= 1);
        travel = Math.max(travel, Math.hypot(pose.x, pose.y, pose.z));
      }
      assert.ok(travel > 0.08);
      assert.equal(motion.doing, null);
      assert.deepEqual(motion.pose, idle);
      return cues;
    };
    const cues = run(120);
    assert.deepEqual(run(24), cues);
    signatures.add(cues.join(','));
  }
  assert.equal(signatures.size, 7);
});

test('reload is repeatable mid-animation, cancels old cues and can be interrupted at any point', () => {
  const motion = new GunMotion();
  assert.equal(motion.trick('reload'), false);
  motion.draw();
  motion.update(0.14);
  for (const trick of GUN_TRICKS) {
    motion.trick(trick.id);
    motion.update(0.51);
    for (const time of [0.66, 0.03, 0.04, 0.09, 0.62]) {
      const before = { ...motion.pose };
      assert.ok(motion.trick('reload'));
      assert.equal(motion.doing, 'reload');
      motion.update(0);
      for (const key of ['x', 'y', 'z', 'out', 'dial', 'crane', 'left'] as const) assert.equal(motion.pose?.[key], before[key]);
      assert.ok(!motion.update(time).includes('shut'));
    }
    assert.ok(motion.pose!.dial > 0);
  }
  motion.fire();
  assert.deepEqual(motion.update(0.08), []);
  assert.equal(motion.pose?.dial, 0);
  assert.ok(motion.pose!.kick > 0);
  motion.trick('reload');
  motion.update(0.5);
  motion.charge(1);
  assert.deepEqual(motion.update(0.2), []);
  assert.equal(motion.pose?.left, 0);
  motion.cancelCharge();
  motion.trick('reload');
  motion.update(0.7);
  motion.holster();
  assert.equal(motion.trick('reload'), false);
  assert.ok(!motion.update(1).includes('shut'));
  assert.equal(motion.pose, null);
});
