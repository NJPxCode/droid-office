#!/usr/bin/env node
// Deterministic Compose UI driver for ai.factory.droidoffice.debug on DroidSim (`android apksim`,
// the default) or an adb device (emulator fallback). Drives screens by Tags.kt name, switches
// artwork themes in one command, and captures PNGs.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = 'ai.factory.droidoffice.debug';
const ACTIVITY = 'ai.factory.droidoffice.MainActivity';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHECKOUT = path.resolve(__dirname, '../../../..');

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function die(msg) {
  console.error(`android-ui: ${msg}`);
  process.exit(1);
}

function parseEnvFile(filePath) {
  const out = {};
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (!m) continue;
    let val = m[2];
    if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
      val = val.slice(1, -1);
    } else {
      val = val.replace(/\\(.)/g, '$1');
    }
    out[m[1]] = val;
  }
  return out;
}

function errText(err) {
  return String(err?.stderr || err?.stdout || err?.message || err)
    .trim()
    .slice(0, 300);
}

function run(bin, args, opts = {}) {
  try {
    return execFileSync(bin, args, {
      encoding: opts.binary ? undefined : 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ANDROID_CLI_APKSIM: '1' },
    });
  } catch (err) {
    if (opts.quiet) throw err;
    die(`${path.basename(bin)} ${args.join(' ')}: ${errText(err)}`);
  }
}

function makeNode(fields) {
  const { x1, y1, x2, y2 } = fields.bounds;
  return { ...fields, cx: Math.round((x1 + x2) / 2), cy: Math.round((y1 + y2) / 2) };
}

// ---------- DroidSim backend ----------

function resolveAndroidCli(stateEnv) {
  if (stateEnv.ANDROID_CLI && fs.existsSync(stateEnv.ANDROID_CLI)) return stateEnv.ANDROID_CLI;
  const local = path.join(process.env.HOME || '', '.local', 'bin', 'android');
  if (fs.existsSync(local)) return local;
  return 'android';
}

function runningSimInstances(cli) {
  try {
    return run(cli, ['apksim', '--', 'instances'], { quiet: true })
      .split(/\r?\n/)
      .filter((l) => /\brunning\s*$/.test(l))
      .map((l) => l.trim().split(/\s+/)[0]);
  } catch {
    return [];
  }
}

function simDriver(cli, instance) {
  const sim = (args, opts) => run(cli, ['apksim', '--', ...args], opts);
  let display = { w: 1080, h: 2400 };
  return {
    label: `instance ${instance}`,
    dump(retries = 6) {
      let lastErr = '';
      for (let i = 0; i < retries; i++) {
        try {
          const raw = sim(['ctl', instance, 'dump-views'], { quiet: true });
          const data = JSON.parse(raw.slice(raw.indexOf('{')));
          if (data.display) display = { w: data.display.width, h: data.display.height };
          // Focused window first, so a dialog's controls win over the screen under it.
          const windows = [...(data.windows || [])].sort((a, b) => Number(Boolean(b.focused)) - Number(Boolean(a.focused)));
          const nodes = [];
          // dump-views can list the same Compose node several times (seen on the worker screen): keep one.
          const seen = new Set();
          const walk = (n) => {
            const b = n.bounds;
            if (n.shown !== false && Array.isArray(b) && b.length === 4) {
              const id = n.virtual ? n.id || '' : n.resourceId || '';
              const key = `${id}|${b.join(',')}|${n.text || ''}|${n.desc || ''}`;
              if ((id || n.text || n.desc) && !seen.has(key)) {
                seen.add(key);
                nodes.push(
                  makeNode({
                    id,
                    text: n.text || '',
                    desc: n.desc || '',
                    cls: n.class || '',
                    checked: n.checked === true,
                    selected: n.selected === true,
                    clickable: n.clickable === true,
                    enabled: n.enabled !== false,
                    bounds: { x1: b[0], y1: b[1], x2: b[2], y2: b[3] },
                  }),
                );
              }
            }
            for (const c of n.children || []) walk(c);
          };
          for (const w of windows) if (w.root) walk(w.root);
          return { nodes, raw };
        } catch (err) {
          lastErr = errText(err);
        }
        sleep(400);
      }
      die(`dump-views on ${instance} failed after ${retries} attempts: ${lastErr}`);
    },
    size() {
      return display;
    },
    tap(x, y) {
      sim(['input', instance, 'tap', String(x), String(y)]);
    },
    swipe(x1, y1, x2, y2, ms = 350) {
      sim(['input', instance, 'swipe', String(x1), String(y1), String(x2), String(y2), String(ms)]);
    },
    key(code) {
      sim(['input', instance, 'key', String(code)]);
    },
    back() {
      sim(['input', instance, 'key', 'BACK']);
    },
    clearField() {
      sim(['input', instance, 'key', 'CTRL+A', 'DEL']);
    },
    text(value) {
      sim(['input', instance, 'text', value]);
    },
    open(uri) {
      sim(['am', '--instance', instance, 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', uri, '-p', PKG]);
    },
    launch() {
      sim(['am', '--instance', instance, 'start', '-W', '-n', `${PKG}/${ACTIVITY}`]);
    },
    png() {
      return sim(['screenshot', instance, '-'], { binary: true });
    },
  };
}

// ---------- adb backend (emulator fallback) ----------

function resolveAdb(stateEnv) {
  if (stateEnv.ADB && fs.existsSync(stateEnv.ADB)) return stateEnv.ADB;
  const sdkCandidates = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT];
  const localProps = path.join(CHECKOUT, 'android', 'local.properties');
  if (fs.existsSync(localProps)) {
    const m = /^sdk\.dir=(.+)$/m.exec(fs.readFileSync(localProps, 'utf8'));
    if (m) sdkCandidates.push(m[1].trim().replace(/\\:/g, ':').replace(/\\\\/g, '\\'));
  }
  sdkCandidates.push(path.join(process.env.HOME || '', 'Library', 'Android', 'sdk'));
  for (const dir of sdkCandidates) {
    if (!dir) continue;
    const bin = path.join(dir, 'platform-tools', 'adb');
    if (fs.existsSync(bin)) return bin;
  }
  return 'adb';
}

function resolveSerial(adb, explicit, stateEnv) {
  const serial = explicit || stateEnv.SERIAL || '';
  if (serial) return serial;
  const out = run(adb, ['devices']);
  const emus = out
    .split(/\r?\n/)
    .map((l) => l.trim().split(/\s+/))
    .filter((parts) => parts.length >= 2 && parts[1] === 'device' && parts[0].startsWith('emulator-'))
    .map((parts) => parts[0]);
  if (emus.length === 1) return emus[0];
  if (emus.length === 0) die('no DroidSim instance or emulator running; run session.sh prepare/connect, or pass --instance or --serial');
  die(`multiple emulators running (${emus.join(', ')}); pass --state or --serial`);
}

function decodeXml(s) {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseXmlNodes(xml) {
  const nodes = [];
  const tagRe = /<node\s+([^>]+?)\/?>/g;
  const attrRe = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
  let match = tagRe.exec(xml);
  while (match !== null) {
    const attrs = {};
    let am = attrRe.exec(match[1]);
    while (am !== null) {
      attrs[am[1]] = decodeXml(am[2]);
      am = attrRe.exec(match[1]);
    }
    const bm = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(attrs.bounds || '');
    if (bm) {
      nodes.push(
        makeNode({
          id: attrs['resource-id'] || '',
          text: attrs.text || '',
          desc: attrs['content-desc'] || '',
          cls: attrs.class || '',
          checked: attrs.checked === 'true',
          selected: attrs.selected === 'true',
          clickable: attrs.clickable === 'true',
          enabled: attrs.enabled !== 'false',
          bounds: { x1: Number(bm[1]), y1: Number(bm[2]), x2: Number(bm[3]), y2: Number(bm[4]) },
        }),
      );
    }
    match = tagRe.exec(xml);
  }
  return nodes;
}

function adbDriver(adb, serial) {
  const exec = (args, opts) => run(adb, ['-s', serial, ...args], opts);
  const xmlOf = (raw) => {
    const start = raw.indexOf('<?xml');
    const end = raw.lastIndexOf('</hierarchy>');
    return start !== -1 && end !== -1 ? raw.slice(start, end + '</hierarchy>'.length) : '';
  };
  return {
    label: serial,
    dump(retries = 8) {
      let lastErr = '';
      for (let i = 0; i < retries; i++) {
        try {
          const raw = exec(['exec-out', 'uiautomator', 'dump', '/dev/tty'], { quiet: true });
          const xml = xmlOf(raw);
          if (xml) return { nodes: parseXmlNodes(xml), raw: xml };
          lastErr = raw.trim().slice(0, 200);
        } catch (err) {
          lastErr = errText(err);
        }
        try {
          exec(['shell', 'uiautomator', 'dump', '/sdcard/window_dump.xml'], { quiet: true });
          const xml = xmlOf(exec(['shell', 'cat', '/sdcard/window_dump.xml'], { quiet: true }));
          if (xml) return { nodes: parseXmlNodes(xml), raw: xml };
        } catch (err) {
          lastErr = errText(err);
        }
        sleep(450);
      }
      die(`uiautomator dump failed after ${retries} attempts: ${lastErr}`);
    },
    size() {
      const m = /(\d+)x(\d+)/.exec(exec(['shell', 'wm', 'size']));
      return m ? { w: Number(m[1]), h: Number(m[2]) } : { w: 1080, h: 2400 };
    },
    tap(x, y) {
      exec(['shell', 'input', 'tap', String(x), String(y)]);
    },
    swipe(x1, y1, x2, y2, ms = 350) {
      exec(['shell', 'input', 'swipe', String(x1), String(y1), String(x2), String(y2), String(ms)]);
    },
    key(code) {
      exec(['shell', 'input', 'keyevent', String(code)]);
    },
    back() {
      exec(['shell', 'input', 'keyevent', '4']);
    },
    clearField() {
      exec(['shell', 'input', 'keycombination', '113', '29']);
      sleep(100);
      exec(['shell', 'input', 'keyevent', '67']);
    },
    text(value) {
      // Android `input text` splits spaces unless encoded as %s, and runs inside remote sh.
      const encoded = value.replace(/ /g, '%s').replace(/([\\'"`$&|;<>()!*?[\]{}~#])/g, '\\$1');
      exec(['shell', `input text ${encoded}`]);
    },
    open(uri) {
      const quoted = `'${uri.replace(/'/g, "'\\''")}'`;
      exec(['shell', 'am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', quoted, '-p', PKG]);
    },
    launch() {
      exec(['shell', 'am', 'start', '-W', '-n', `${PKG}/${ACTIVITY}`]);
    },
    png() {
      return exec(['exec-out', 'screencap', '-p'], { binary: true });
    },
  };
}

// ---------- shared commands ----------

function formatNode(n) {
  const flags = [n.checked ? 'checked' : '', n.selected ? 'selected' : '', !n.enabled ? 'disabled' : ''].filter(Boolean).join(',');
  return `${n.id || '(no-id)'}  (${n.cx},${n.cy}) [${n.bounds.x1},${n.bounds.y1}][${n.bounds.x2},${n.bounds.y2}]  text=${JSON.stringify(n.text)} desc=${JSON.stringify(n.desc)}${flags ? ` [${flags}]` : ''}`;
}

function findNode(nodes, query) {
  if (query.id) {
    const exact = nodes.find((n) => n.id === query.id);
    if (exact) return exact;
    return nodes.find((n) => n.id.startsWith(query.id));
  }
  if (query.text) return nodes.find((n) => n.text === query.text) || nodes.find((n) => n.text.includes(query.text));
  if (query.desc) return nodes.find((n) => n.desc === query.desc) || nodes.find((n) => n.desc.includes(query.desc));
  return undefined;
}

function waitForNode(d, query, timeoutSec) {
  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    const hit = findNode(d.dump(3).nodes, query);
    if (hit) return hit;
    sleep(400);
  }
  return undefined;
}

function tapWithScroll(d, query, doScroll, maxScrolls, marginBottom = 0) {
  for (let i = 0; i <= (doScroll ? maxScrolls : 0); i++) {
    const { nodes } = d.dump();
    const size = d.size();
    const hit = findNode(nodes, query);
    if (hit && hit.bounds.y2 <= size.h - marginBottom) {
      d.tap(hit.cx, hit.cy);
      return hit;
    }
    if (!doScroll || i === maxScrolls) break;
    d.swipe(Math.round(size.w * 0.5), Math.round(size.h * 0.72), Math.round(size.w * 0.5), Math.round(size.h * 0.3), 380);
    sleep(350);
  }
  return undefined;
}

// Parse global flags (--state, --instance, --serial) before command
const argv = process.argv.slice(2);
let stateFile = '';
let explicitSerial = '';
let explicitInstance = '';
const rest = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--state' && i + 1 < argv.length) {
    stateFile = argv[++i];
  } else if (argv[i] === '--serial' && i + 1 < argv.length) {
    explicitSerial = argv[++i];
  } else if (argv[i] === '--instance' && i + 1 < argv.length) {
    explicitInstance = argv[++i];
  } else {
    rest.push(argv[i]);
  }
}

const cmd = rest.shift();
if (!cmd || cmd === '-h' || cmd === '--help') {
  console.log(`Usage: ui.mjs [--state FILE | --instance NAME | --serial ID] <command> [args]
Targets the state file's backend; otherwise the only running DroidSim instance, then the only emulator.
Commands:
  dump [--raw] [--filter SUBSTR]
  wait <id-or-prefix> [--timeout SEC]
  tap [<id-or-prefix>] [--text STR] [--desc STR] [--scroll] [--max-scrolls N]
  type <id-or-prefix> <text> [--clear]
  theme <theme-id|default|original>
  open <droidoffice-uri>
  launch
  back | key <keycode> | swipe <x1> <y1> <x2> <y2> [ms]
  shot <out.png>`);
  process.exit(0);
}

const stateEnv = stateFile ? parseEnvFile(stateFile) : {};
function pickDriver() {
  if (explicitSerial) return adbDriver(resolveAdb(stateEnv), explicitSerial);
  const cli = resolveAndroidCli(stateEnv);
  if (explicitInstance) return simDriver(cli, explicitInstance);
  if (stateEnv.BACKEND === 'sim') return simDriver(cli, stateEnv.INSTANCE);
  if (stateEnv.BACKEND === 'emulator') return adbDriver(resolveAdb(stateEnv), resolveSerial(resolveAdb(stateEnv), '', stateEnv));
  const running = runningSimInstances(cli);
  if (running.length === 1) return simDriver(cli, running[0]);
  if (running.length > 1) die(`multiple DroidSim instances running (${running.join(', ')}); pass --state or --instance`);
  const adb = resolveAdb(stateEnv);
  return adbDriver(adb, resolveSerial(adb, '', stateEnv));
}
const d = pickDriver();

if (cmd === 'dump') {
  const rawMode = rest.includes('--raw');
  const fi = rest.indexOf('--filter');
  const filter = fi !== -1 ? rest[fi + 1] || '' : '';
  const { nodes, raw } = d.dump();
  if (rawMode) {
    process.stdout.write(raw);
  } else {
    const shown = nodes.filter((n) => (filter ? n.id.includes(filter) || n.text.includes(filter) || n.desc.includes(filter) : Boolean(n.id)));
    for (const n of shown) console.log(formatNode(n));
  }
} else if (cmd === 'wait') {
  const target = rest[0];
  if (!target) die('wait requires <id-or-prefix>');
  const ti = rest.indexOf('--timeout');
  const timeout = ti !== -1 ? Number(rest[ti + 1]) : 15;
  const hit = waitForNode(d, { id: target }, timeout);
  if (!hit) die(`timed out after ${timeout}s waiting for '${target}'`);
  console.log(formatNode(hit));
} else if (cmd === 'tap') {
  const query = {};
  let doScroll = false;
  let maxScrolls = 8;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--text') query.text = rest[++i];
    else if (rest[i] === '--desc') query.desc = rest[++i];
    else if (rest[i] === '--scroll') doScroll = true;
    else if (rest[i] === '--max-scrolls') maxScrolls = Number(rest[++i]);
    else if (!query.id) query.id = rest[i];
  }
  if (!query.id && !query.text && !query.desc) die('tap requires <id-or-prefix>, --text, or --desc');
  const hit = tapWithScroll(d, query, doScroll, maxScrolls);
  if (!hit) die(`could not find node matching ${JSON.stringify(query)}`);
  console.log(`TAPPED ${formatNode(hit)}`);
} else if (cmd === 'type') {
  const target = rest[0];
  const textVal = rest[1];
  if (!target || textVal === undefined) die('type requires <id-or-prefix> <text>');
  const clear = rest.includes('--clear');
  const hit = tapWithScroll(d, { id: target }, false, 0);
  if (!hit) die(`could not find input '${target}'`);
  sleep(350);
  if (clear) {
    d.clearField();
    sleep(150);
  }
  d.text(textVal);
  console.log(`TYPED into ${hit.id}: ${textVal}`);
} else if (cmd === 'theme') {
  const rawTheme = rest[0];
  if (!rawTheme) die('theme requires <theme-id|default|original> (e.g. orbital-foundry, kyoto-firefly, sakura-mist, default)');
  const themeId = rawTheme === 'original' ? 'default' : rawTheme;
  const choiceTag = `artwork.choice/${themeId}`;

  // Return to top-level tabs if currently inside a worker screen or modal
  for (let i = 0; i < 4; i++) {
    if (findNode(d.dump().nodes, { id: 'tab.me' })) break;
    d.back();
    sleep(400);
  }
  const meTab = tapWithScroll(d, { id: 'tab.me' }, false, 0);
  if (!meTab) die('could not reach tab.me');
  sleep(350);

  const openBtn = waitForNode(d, { id: 'artwork.open' }, 10);
  if (!openBtn) die('artwork.open not found on Me tab');
  d.tap(openBtn.cx, openBtn.cy);
  if (!waitForNode(d, { id: 'artwork.picker' }, 10)) die('artwork.picker did not open');
  sleep(300);

  // Scroll until target theme row sits comfortably above the bottom navigation bar
  const picked = tapWithScroll(d, { id: choiceTag }, true, 10, 140);
  if (!picked) die(`theme '${choiceTag}' not found in artwork.picker`);
  sleep(350);

  const closeBtn = waitForNode(d, { id: 'artwork.close' }, 5);
  if (closeBtn) d.tap(closeBtn.cx, closeBtn.cy);
  else d.back();
  sleep(350);
  console.log(`THEME=${themeId}`);
} else if (cmd === 'open') {
  const uri = rest[0];
  if (!uri) die('open requires <droidoffice-uri>');
  d.open(uri);
  console.log(`OPENED ${uri}`);
} else if (cmd === 'launch') {
  d.launch();
  console.log(`LAUNCHED ${PKG}/${ACTIVITY}`);
} else if (cmd === 'back') {
  d.back();
} else if (cmd === 'key') {
  if (!rest[0]) die('key requires <keycode>');
  d.key(rest[0]);
} else if (cmd === 'swipe') {
  if (rest.length < 4) die('swipe requires <x1> <y1> <x2> <y2> [ms]');
  d.swipe(Number(rest[0]), Number(rest[1]), Number(rest[2]), Number(rest[3]), rest[4] ? Number(rest[4]) : 350);
} else if (cmd === 'shot') {
  const outPath = rest[0];
  if (!outPath) die('shot requires <out.png>');
  const buf = d.png();
  if (buf.length < 8 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
    die(`screenshot from ${d.label} was not a valid PNG (${buf.length} bytes)`);
  }
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, buf);
  console.log(`SHOT ${outPath} (${buf.length} bytes)`);
} else {
  die(`unknown command: ${cmd}`);
}
