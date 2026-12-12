import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const workflow = /^(?:\.github\/workflows\/release\.yml|\.github\/scripts\/release-[^/]+\.mjs|\.github\/scripts\/runner-toolchain\.sh|\.github\/scripts\/free-port\.mjs|\.github\/scripts\/app-card-smoke\.mjs)$/;
const packages = /^package(?:-lock)?\.json$/;
const config = /^(?:tsconfig[^/]*\.json|vite\.config\.ts|tools\/scene-hash\.mjs)$/;

export function checksFor(files, { manual = false, androidVersionChanged = false } = {}) {
  const changed = files.filter((file) => !file.endsWith('/AGENTS.md'));
  const touches = (pattern) => changed.some((file) => pattern.test(file));
  const all = manual || touches(workflow);
  return {
    node:
      all ||
      touches(packages) ||
      touches(config) ||
      touches(/^tools\/orchestration-eval\//) ||
      touches(
        /^(?:src\/|bin\/|skills\/|templates\/|tests\/|native\/|\.husky\/|android\/app\/src\/main\/assets\/|android\/core\/src\/androidHostTest\/resources\/|android\/core\/src\/commonMain\/kotlin\/ai\/factory\/droidoffice\/core\/(?:EffortDial|FactoryLimits|MissionControl|ModelBrand|Protocol|SlashCommands)\.kt$|tools\/(?:props|frame-bench)\/|tools\/(?:android-terminal|android-model-icons|thread-fixture)\.mjs$|README\.md$|docs\/guide\/|biome\.jsonc$|\.oxlintrc\.json$|\.env\.example$|\.gitignore$|\.agents\/skills\/(?:office-clone|office-3d-testing|office-thermals|performance-proof|verify-droid-office)\/|\.agents\/skills\/office-video-capture\/references\/example-launch\/example-composition\.html$)/,
      ),
    website: all || touches(packages) || touches(/^(?:website\/|firebase\.json$|\.firebaserc$|biome\.jsonc$|\.oxlintrc\.json$)/),
    // Client changes also rebuild the Mac app that ships them.
    mac: all || touches(packages) || touches(config) || touches(/^(?:src\/|bin\/|skills\/|templates\/|build\/|native\/|electron-builder\.yml$)/),
    // Root npm dependency/script edits don't rebuild Android; its terminal dependencies are vendored.
    android: all || androidVersionChanged || touches(/^(?:android\/(?!docs\/|mobile\/|.*\.md$)|tools\/android-model-icons\.mjs$)/),
    ios:
      all ||
      touches(/^ios\/(?!.*\.md$)/) ||
      touches(
        /^android\/(?:(?:core|mobile)\/(?!.*\.md$)|gradle\/|gradlew$|build\.gradle\.kts$|settings\.gradle\.kts$|gradle\.properties$|app\/src\/main\/(?:assets\/|res\/(?:drawable-nodpi\/|font\/|values\/glyph\.xml$)|java\/ai\/factory\/droidoffice\/(?:ui\/|session\/|data\/(?:ArtworkPreference|OfficeStore)\.kt$|net\/Office(?:Api|Transport)\.kt$|core\/Receipts\.kt$)))/,
      ),
  };
}

export function changedFiles(eventName, event, git) {
  if (eventName === 'workflow_dispatch') return [];
  if (eventName === 'pull_request') {
    // Three dots exclude changes that landed on the base after this branch diverged.
    return git(['diff', '--name-only', '-z', '--no-renames', `${event.pull_request.base.sha}...${event.pull_request.head.sha}`, '--'])
      .split('\0')
      .filter(Boolean);
  }
  if (eventName === 'push') {
    // Compare the whole push, including multiple commits and merge commits, not just HEAD^.
    const args = /^0+$/.test(event.before) ? ['ls-tree', '-r', '--name-only', '-z', event.after] : ['diff', '--name-only', '-z', '--no-renames', event.before, event.after, '--'];
    return git(args).split('\0').filter(Boolean);
  }
  throw new Error(`Unsupported release event: ${eventName}`);
}

export function androidVersionChanged(files, eventName, event, git, minor) {
  if (!files.includes('package.json')) return false;
  const base = eventName === 'pull_request' ? git(['merge-base', event.pull_request.base.sha, event.pull_request.head.sha]).trim() : event.before;
  return (
    /^0+$/.test(base) ||
    JSON.parse(git(['show', `${base}:package.json`]))
      .version.split('.')
      .slice(0, 2)
      .join('.') !== minor
  );
}

export function unpublishedChecks(event, git, latest, minor) {
  try {
    const tag = latest().trim();
    if (!tag) throw new Error('No published release');
    const base = git(['rev-parse', '--verify', `${tag}^{commit}`]).trim();
    git(['merge-base', '--is-ancestor', base, event.after]);
    const files = git(['diff', '--name-only', '-z', '--no-renames', base, event.after, '--']).split('\0').filter(Boolean);
    return checksFor(files, { androidVersionChanged: androidVersionChanged(files, 'push', { before: base }, git, minor) });
  } catch {
    // Never reuse an asset when the published baseline cannot be established.
    return checksFor([], { manual: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const files = changedFiles(process.env.GITHUB_EVENT_NAME, event, git);
  const minor = JSON.parse(readFileSync('package.json', 'utf8')).version.split('.').slice(0, 2).join('.');
  const checks = checksFor(files, {
    manual: process.env.GITHUB_EVENT_NAME === 'workflow_dispatch',
    androidVersionChanged: androidVersionChanged(files, process.env.GITHUB_EVENT_NAME, event, git, minor),
  });
  if (process.env.GITHUB_EVENT_NAME === 'push') {
    const pending = unpublishedChecks(event, git, () => execFileSync('gh', ['release', 'view', '--json', 'tagName', '--jq', '.tagName'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }), minor);
    for (const key of Object.keys(checks)) checks[key] ||= pending[key];
  }
  const version = `${minor}.${git(['rev-list', '--count', 'HEAD']).trim()}`;
  console.log(JSON.stringify({ files, checks, version }, null, 2));
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `${Object.entries({ ...checks, version })
      .map(([key, value]) => `${key}=${value}`)
      .join('\n')}\n`,
  );
}
