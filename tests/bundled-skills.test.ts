import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { BUNDLED_SKILL_MARK, BundledSkills, defaultCompatSkillDirs, syncBundledSkills } from '../src/server/bundled-skills.js';
import { loadPage } from '../src/server/whiteboard-assets.js';
import type { BundledSkillsState } from '../src/shared/protocol.js';
import { FACTORY_ARTIFACT_CSS } from '../src/shared/whiteboard/artifact-css.js';

const EXPECTED_SKILLS = ['babysit-pr', 'council', 'file-pr', 'full-send', 'full-stop', 'leaving-pr-comments', 'modernize', 'review-loop', 'takeover', 'whiteboard-droid-office', 'whiteboard-guide'] as const;

function tempRig(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(path.join(tmpdir(), 'droid-office-bundled-skills-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');
  const home = path.join(root, 'home');
  const skillsDir = path.join(home, '.factory', 'skills');
  const agentsSkillsDir = path.join(home, '.agents', 'skills');
  const agentSkillsDir = path.join(home, '.agent', 'skills');
  mkdirSync(dataDir, { recursive: true });
  return { root, dataDir, home, skillsDir, agentsSkillsDir, agentSkillsDir };
}

test('syncBundledSkills installs all skills, preserves +x on pr-wait, and is idempotent', (t) => {
  const rig = tempRig(t);
  const first = syncBundledSkills({ skillsDir: rig.skillsDir, on: true, disabled: [] });
  assert.deepEqual(first.problems, []);
  assert.deepEqual(
    first.entries.map((e) => e.name),
    EXPECTED_SKILLS,
  );
  for (const entry of first.entries) {
    assert.equal(entry.status, 'installed', entry.name);
    assert.equal(existsSync(path.join(rig.skillsDir, entry.name, 'SKILL.md')), true);
    assert.ok(readFileSync(path.join(rig.skillsDir, entry.name, 'SKILL.md'), 'utf8').includes(BUNDLED_SKILL_MARK));
  }

  const installedPrWait = path.join(rig.skillsDir, 'babysit-pr', 'scripts', 'pr-wait');
  assert.equal(existsSync(installedPrWait), true);
  assert.notEqual(statSync(installedPrWait).mode & 0o111, 0, 'installed pr-wait keeps executable bit');

  const mtimeBefore = statSync(installedPrWait).mtimeMs;
  const second = syncBundledSkills({ skillsDir: rig.skillsDir, on: true, disabled: [] });
  assert.deepEqual(second.problems, []);
  assert.equal(statSync(installedPrWait).mtimeMs, mtimeBefore, 'unchanged files are not rewritten');
});

test('the installed Whiteboard guide includes its references, brand marks and a loadable starter card', (t) => {
  const { skillsDir } = tempRig(t);
  assert.deepEqual(syncBundledSkills({ skillsDir, on: true, disabled: [] }).problems, []);
  const guide = path.join(skillsDir, 'whiteboard-guide');
  for (const file of ['design.md', 'files.md', 'ops.md', 'state.md']) {
    assert.ok(statSync(path.join(guide, 'references', file)).size > 0);
  }
  const tokens = JSON.parse(readFileSync(path.join(guide, 'references', 'tokens.json'), 'utf8'));
  assert.equal(tokens.canonicalWidthPx, 1280);
  for (const mark of ['rotor-white', 'rotor-black', 'factory-lockup-white', 'factory-lockup-black', 'dot-logo-dark', 'dot-logo-light']) {
    assert.ok(statSync(path.join(guide, 'assets', `${mark}.svg`)).size > 0);
  }
  const { content, blobs } = loadPage(path.join(guide, 'starter', 'index.html'));
  assert.equal(content.missing, undefined);
  assert.equal(blobs.get(content.files['factory.css'].hash)?.toString().trim(), FACTORY_ARTIFACT_CSS);
});

test('the installed reviewer follows the office choice through toggles, restart and reset', (t) => {
  const { dataDir, skillsDir } = tempRig(t);
  const file = path.join(skillsDir, 'review-loop', 'reviewer.json');
  const installed = () => JSON.parse(readFileSync(file, 'utf8')).model;
  const states: BundledSkillsState[] = [];
  const controller = new BundledSkills(dataDir, skillsDir, (s) => states.push(s));
  assert.deepEqual(controller.sync(), []);
  assert.equal(installed(), null);
  const model = 'custom:meta:muse-ember-1.1';
  assert.deepEqual(controller.set({ reviewModel: model }, 'Owner'), []);
  assert.equal(states.at(-1)?.reviewModel, model);
  assert.equal(installed(), model);
  assert.ok(controller.set({ reviewModel: 'bad\nid' }, 'Owner').length);
  assert.equal(installed(), model);
  assert.deepEqual(controller.set({ on: false }, 'Owner'), []);
  assert.equal(existsSync(file), false);
  const reloaded = new BundledSkills(dataDir, skillsDir, () => {});
  assert.equal(reloaded.state().reviewModel, model);
  assert.deepEqual(reloaded.set({ on: true }, 'Owner'), []);
  assert.equal(installed(), model);
  assert.deepEqual(reloaded.set({ reviewModel: null }, 'Owner'), []);
  assert.equal(installed(), null);
});

test('renaming the reviewer preserves opt-outs and removes only the retired managed skill', (t) => {
  const { dataDir, skillsDir } = tempRig(t);
  const old = path.join(skillsDir, 'sol-loop');
  mkdirSync(old, { recursive: true });
  const skill = path.join(old, 'SKILL.md');
  writeFileSync(skill, BUNDLED_SKILL_MARK);
  writeFileSync(path.join(old, 'note'), 'keep');
  writeFileSync(path.join(dataDir, 'bundled-skills.json'), JSON.stringify({ disabled: ['sol-loop'] }));
  const controller = new BundledSkills(dataDir, skillsDir, () => {});
  assert.deepEqual(controller.sync(), []);
  assert.deepEqual(controller.state().disabled, ['review-loop']);
  assert.equal(existsSync(skill), false);
  assert.equal(existsSync(path.join(skillsDir, 'review-loop')), false);
  assert.equal(readFileSync(path.join(old, 'note'), 'utf8'), 'keep');
  writeFileSync(skill, 'personal');
  assert.deepEqual(controller.set({ disabled: [] }, 'Owner'), []);
  assert.equal(readFileSync(skill, 'utf8'), 'personal');
  assert.equal(existsSync(path.join(skillsDir, 'review-loop', 'SKILL.md')), true);
});

test('syncBundledSkills never overwrites unmarked user skills and respects ~/.agents/skills overrides without shadowing', (t) => {
  const rig = tempRig(t);
  assert.deepEqual(defaultCompatSkillDirs(rig.skillsDir), [rig.agentsSkillsDir, rig.agentSkillsDir]);

  // First install everything normally.
  syncBundledSkills({ skillsDir: rig.skillsDir, on: true, disabled: [] });
  assert.equal(existsSync(path.join(rig.skillsDir, 'full-send', 'SKILL.md')), true);

  // User adds their own copy of full-send in ~/.agents/skills and custom file-pr directly in ~/.factory/skills.
  mkdirSync(path.join(rig.agentsSkillsDir, 'full-send'), { recursive: true });
  writeFileSync(path.join(rig.agentsSkillsDir, 'full-send', 'SKILL.md'), '---\nname: full-send\ndescription: My custom full-send\n---\nCustom\n');

  const customFilePr = path.join(rig.skillsDir, 'file-pr', 'SKILL.md');
  writeFileSync(customFilePr, '---\nname: file-pr\ndescription: My custom file-pr\n---\nMine\n');

  const res = syncBundledSkills({ skillsDir: rig.skillsDir, on: true, disabled: [] });
  assert.deepEqual(res.problems, []);

  // full-send managed copy is removed from ~/.factory/skills so it does not shadow ~/.agents/skills/full-send!
  assert.equal(existsSync(path.join(rig.skillsDir, 'full-send')), false);
  const fullSend = res.entries.find((e) => e.name === 'full-send');
  assert.equal(fullSend?.status, 'overridden');
  assert.equal(fullSend?.overriddenBy, path.join(rig.agentsSkillsDir, 'full-send'));

  // file-pr unmarked copy in ~/.factory/skills stays untouched.
  assert.equal(readFileSync(customFilePr, 'utf8'), '---\nname: file-pr\ndescription: My custom file-pr\n---\nMine\n');
  const filePr = res.entries.find((e) => e.name === 'file-pr');
  assert.equal(filePr?.status, 'overridden');
  assert.equal(filePr?.overriddenBy, path.join(rig.skillsDir, 'file-pr'));
});

test('disabling individual skills or the whole pack removes only Droid Office-managed files', (t) => {
  const rig = tempRig(t);
  const states: BundledSkillsState[] = [];
  const controller = new BundledSkills(rig.dataDir, rig.skillsDir, (s) => states.push(s));
  assert.deepEqual(controller.sync(), []);

  // Drop an unrelated user note inside babysit-pr; turning babysit-pr off must keep that user note!
  const userNote = path.join(rig.skillsDir, 'babysit-pr', 'my-notes.md');
  writeFileSync(userNote, 'keep me');

  assert.deepEqual(controller.set({ disabled: ['babysit-pr', 'unknown-skill'] }, 'Nik'), []);
  assert.deepEqual(controller.state().disabled, ['babysit-pr']);
  assert.equal(existsSync(path.join(rig.skillsDir, 'babysit-pr', 'SKILL.md')), false);
  assert.equal(existsSync(path.join(rig.skillsDir, 'babysit-pr', 'scripts', 'pr-wait')), false);
  assert.equal(existsSync(path.join(rig.skillsDir, 'babysit-pr', 'scripts')), false);
  assert.equal(readFileSync(userNote, 'utf8'), 'keep me');
  assert.equal(existsSync(path.join(rig.skillsDir, 'council', 'SKILL.md')), true);

  // Turn the whole pack off.
  assert.deepEqual(controller.set({ on: false }, 'Nik'), []);
  assert.equal(controller.on, false);
  assert.equal(existsSync(path.join(rig.skillsDir, 'council')), false);
  assert.equal(readFileSync(userNote, 'utf8'), 'keep me');
  assert.equal(states.at(-1)?.by, 'Nik');

  // Persists across restart, and corrupt JSON falls back to defaults.
  const reloaded = new BundledSkills(rig.dataDir, rig.skillsDir, () => {});
  assert.equal(reloaded.on, false);
  assert.deepEqual(reloaded.state().disabled, ['babysit-pr']);

  writeFileSync(path.join(rig.dataDir, 'bundled-skills.json'), '{not valid json');
  const recovered = new BundledSkills(rig.dataDir, undefined, () => {});
  assert.equal(recovered.on, true);
  assert.deepEqual(recovered.state().disabled, []);
});
