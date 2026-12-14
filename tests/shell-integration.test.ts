import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as pty from '@lydell/node-pty';
import { interactiveShell } from '../src/server/shell-integration.js';
const zsh = '/bin/zsh';
const mark = /\x1b\]133;([^\x07]*)\x07/g;
const marks = (text: string) => [...text.matchAll(mark)].map((m) => m[1]);
async function session(home: string, wrapped: boolean | ReturnType<typeof interactiveShell>, commands: string[], extra: Record<string, string> = {}) {
  const { file, args } = typeof wrapped === 'boolean' ? interactiveShell(zsh, ['-l'], wrapped) : wrapped;
  const proc = pty.spawn(file, args, { cwd: home, cols: 100, rows: 24, env: { HOME: home, PATH: '/usr/bin:/bin', TERM: 'xterm-256color', LANG: 'C', ...extra } });
  let chunk = '';
  const prompts: string[] = [];
  return new Promise<string[]>((resolve, reject) => {
    const timer = setTimeout(() => void (proc.kill(), reject(new Error(`zsh did not reach prompt ${prompts.length}: ${JSON.stringify(chunk)}`))), 6000);
    proc.onData((s) => {
      chunk += s;
      if (!chunk.includes('\x1b[?2004h')) return;
      void (prompts.push(chunk), (chunk = ''), proc.write(`${commands[prompts.length - 1] ?? 'exit 0'}\r`));
    });
    proc.onExit(({ exitCode }) => {
      clearTimeout(timer);
      if (exitCode === 0 && prompts.length === commands.length + 1) resolve(prompts);
      else reject(new Error(`zsh exit ${exitCode} after ${prompts.length} prompts: ${JSON.stringify(chunk)}`));
    });
  });
}
test('only the final interactive zsh is wrapped, and the off switch bypasses the handoff', () => {
  for (const file of ['/bin/bash', '/bin/sh', '/usr/bin/fish', '/path/to/droid']) assert.deepEqual(interactiveShell(file, ['-l'], true), { file, args: ['-l'] });
  assert.deepEqual(interactiveShell(zsh, ['-l'], false), { file: zsh, args: ['-l'] });
});
test('an incomplete integration bundle starts the native zsh with its normal startup files', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'office-incomplete-zsh-'));
  void (t.after(() => rm(dir, { recursive: true, force: true })), await mkdir(path.join(dir, 'zsh')));
  const files = ['launch-zsh', 'zsh/.zshenv', 'zsh/_office_prompt'];
  const launch = () => interactiveShell(zsh, ['-l'], true, [dir]);
  for (const file of files) await writeFile(path.join(dir, file), '');
  for (const file of files) void (await rm(path.join(dir, file)), assert.deepEqual(launch(), { file: zsh, args: ['-l'] }, file), await writeFile(path.join(dir, file), ''));
  if (process.platform !== 'win32') assert.deepEqual(launch(), { file: '/bin/sh', args: [path.join(dir, 'launch-zsh'), zsh, '-l'] });
});
test('a compiled-only user .zshenv loads in both native and wrapped login shells', { skip: !existsSync(zsh) }, async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), 'office-compiled-zsh-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const source = path.join(home, '.zshenv');
  void (await writeFile(source, 'export STARTUP_MARKER=compiled-only\n'), execFileSync(zsh, ['-fc', 'zcompile .zshenv'], { cwd: home, env: { HOME: home } }), await rm(source));
  for (const wrapped of [false, true]) {
    const output = await session(home, wrapped, ['print -r -- "marker=$STARTUP_MARKER"']);
    assert.match(output[1], /marker=compiled-only\r\n/);
  }
});
test('a saved launcher preserves the user startup directory when a companion disappears before exec', { skip: !existsSync(zsh) }, async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), 'office-delayed-zsh-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const user = path.join(home, 'user config');
  void (await mkdir(user), await writeFile(path.join(user, '.zshenv'), 'export STARTUP_MARKER=native-startup\n'));
  for (const missing of ['.zshenv', '_office_prompt']) {
    const bundle = path.join(home, `bundle-${missing}`);
    await cp(new URL('../bin/shell-integration/', import.meta.url), bundle, { recursive: true });
    const saved = interactiveShell(zsh, ['-l'], true, [bundle]);
    void (assert.equal(saved.file, '/bin/sh'), await rm(path.join(bundle, 'zsh', missing)));
    const output = await session(home, saved, ['print -r -- "$STARTUP_MARKER:$ZDOTDIR"'], { ZDOTDIR: user });
    void (assert.ok(output[1].includes(`native-startup:${user}\r\n`), missing), assert.deepEqual(output.flatMap(marks), []));
  }
});
test('already-marked prompts and recognized external integration keep their own marks', { skip: !existsSync(zsh) }, async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), 'office-shell-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cases = [
    `PS1=$'%{\\e]133;A\\a%}user> %{\\e]133;B\\a%}'`,
    'ITERM_SHELL_INTEGRATION_INSTALLED=Yes',
    'VSCODE_SHELL_INTEGRATION=1',
    '_ghostty_state=0',
    '_ksi_state=0',
    'prompt_starship_precmd() { :; }; precmd_functions+=(prompt_starship_precmd)',
    "later() { PS1=$'%{\\e]133;A\\a%}theme> %{\\e]133;B\\a%}'; }; precmd_functions+=(later)",
    'readonly PS1="fixed> "',
    'unsetopt promptpercent',
  ];
  for (const setup of cases) void (await writeFile(path.join(home, '.zshrc'), `${setup}\n`), assert.deepEqual(await session(home, true, ['false']), await session(home, false, ['false']), setup));
});
