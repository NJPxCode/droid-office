#!/usr/bin/env bash
# Copies the owner's installed Droid Office into a scratch folder, so a build can be tested against
# their real configuration without touching the office they use: the office folder (Factory and Jira
# connections, floors, prompts, theme, credits ledger), the three smallest project checkouts
# with its real `origin`, each floor's own state (decor, jukebox, Whiteboard, team),
# the Mac app's browser settings (profile, graphics, per-desk models), and the owner's Droid model
# settings. start.sh signs Droid in with the office's Factory key.
#
#   .agents/skills/office-clone/scripts/clone-office.sh [--fresh | --office DIR] [--dest DIR] [--port N]
#
# Prints the folder and writes two files into it:
#   start.sh             starts this checkout's built office (dist/) on the copy, on 127.0.0.1
#   local-storage.json   the Mac app's droid-office.* localStorage
#   load-settings.js     an expression that puts those into a test tab and reloads it (see SKILL.md)
#
# Left out or disarmed on purpose, because a started office acts on them:
#   workers.json, cloud-workers.json, guests.json  a started office resumes every saved worker, so a
#                                                  copy would run the owner's real sessions twice
#   guest-funnel.json                              the owner's public Funnel mapping; start.sh also keeps
#                                                  external sharing locked (DROID_OFFICE_GUEST_SHARING=off)
#   pty.sock, pty-host.*, hook-port, shell.*       the running office's terminals and hooks
#   scrollback/, worktrees/, drops/, images/, wiki-run*  other workers' terminals, checkouts, media and runs
set -euo pipefail

REAL_HOME=$HOME
OFFICE=""
DEST=""
PORT=""
FRESH=false
while [[ $# -gt 0 ]]; do
  [[ "$1" != --office && "$1" != --dest && "$1" != --port || $# -ge 2 ]] || { echo "clone-office: $1 needs a value" >&2; exit 2; }
  case "$1" in
    --fresh) FRESH=true; shift ;;
    --office) OFFICE=$2; shift 2 ;;
    --dest) DEST=$2; shift 2 ;;
    --port) PORT=$2; shift 2 ;;
    -h | --help) sed -n '2,23p' "$0"; exit 0 ;;
    *) echo "clone-office: unknown option $1" >&2; exit 2 ;;
  esac
done

CHECKOUT=$(cd "$(dirname "$0")/../../../.." && pwd)
APP_DATA="$REAL_HOME/Library/Application Support/com.nikships.droid-office"

if [[ "$FRESH" == true && -n "$OFFICE" ]]; then
  echo "clone-office: --fresh and --office cannot be combined" >&2
  exit 2
fi

# The office the owner runs: --office, else $DROID_OFFICE_HOME, else the Mac app's officeDir, else ~/droid-office.
if [[ "$FRESH" == false && -z "$OFFICE" ]]; then
  if [[ -n "${DROID_OFFICE_HOME:-}" ]]; then OFFICE=$DROID_OFFICE_HOME
  elif [[ -f "$APP_DATA/settings.json" ]]; then OFFICE=$(node -e 'const s=require(process.argv[1]); if (s.officeDir) console.log(s.officeDir)' "$APP_DATA/settings.json")
  fi
  OFFICE=${OFFICE:-$REAL_HOME/droid-office}
fi
if [[ "$FRESH" == false && ! -f "$OFFICE/.droid-office/floors.json" ]]; then
  echo "clone-office: no office in $OFFICE (no .droid-office/floors.json); pass --office" >&2
  exit 1
fi

if [[ -n "$PORT" ]]; then
  [[ "$PORT" =~ ^[0-9]{1,5}$ ]] || { echo "clone-office: --port takes a number" >&2; exit 2; }
  PORT=$((10#$PORT))
  [[ "$PORT" -ge 1 && "$PORT" -le 65535 && "$PORT" -ne 4600 ]] || { echo "clone-office: --port takes a number from 1 to 65535 other than 4600" >&2; exit 2; }
fi
[[ -f "$CHECKOUT/dist/server/server/cli.js" ]] || { echo "clone-office: run npm run build before preparing an office" >&2; exit 1; }
BROWSERS=$(cd "$CHECKOUT" && node bin/droid-office.js browser path)

# The copy holds the owner's Factory and Jira keys: only they may read it.
DEST=${DEST:-$(mktemp -d /tmp/office-clone-XXXX)}
mkdir -p "$DEST/office" "$DEST/home" "$DEST/floors"
chmod 700 "$DEST"

if [[ -z "$PORT" ]]; then
  PORT=4677
  while lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; do PORT=$((PORT + 1)); done
fi
[[ "$PORT" -le 65535 ]] || { echo "clone-office: no free port" >&2; exit 1; }

if [[ "$FRESH" == true ]]; then
  git clone -q --local -- "$CHECKOUT" "$DEST/floors/droid-office"
  git -C "$DEST/floors/droid-office" remote set-url origin "$(git -C "$CHECKOUT" remote get-url origin)"
  echo '{"droid-office.profile":"{\"name\":\"Verifier\",\"color\":\"#4f86f7\",\"look\":{\"skin\":2,\"hair\":1,\"style\":0}}"}' >"$DEST/local-storage.json"
else
EXCLUDES=(--exclude workers.json --exclude cloud-workers.json --exclude guests.json
  --exclude /telemetry/ --exclude /telemetry.json
  --exclude /orchestrator/
  --exclude remote-workers.json --exclude remote-mcp.json --exclude tailnet-https.json --exclude guest-funnel.json
  --exclude pty.sock --exclude 'pty-host.*' --exclude hook-port --exclude 'shell.*'
  --exclude scrollback/ --exclude worktrees/ --exclude drops/ --exclude images/ --exclude 'wiki-run*'
  --exclude bin/ --exclude 'droid-*.json' --exclude 'system-*.md' --exclude grok-home/ --exclude muse-home/
  --exclude linear.json --exclude linear-floor.json)

copy_state() { # <from dir> <to dir>: a .droid-office folder, minus what a started office would act on
  [[ -d "$1/.droid-office" ]] || return 0
  mkdir -p "$2/.droid-office"
  rsync -a "${EXCLUDES[@]}" "$1/.droid-office/" "$2/.droid-office/"
}

echo "==> office $OFFICE -> $DEST/office"
copy_state "$OFFICE" "$DEST/office"

# Each floor: Home becomes the scratch home folder, a project a local clone with the real origin.
# Rewrites the copied floors.json to point there, and prints id, real folder and copy for each.
MAP=$(node -e '
const fs = require("fs");
const [file, realHome, dest] = process.argv.slice(1);
const norm = (p) => { try { return fs.realpathSync(p); } catch { return p.replace(/\/+$/, ""); } };
const floors = JSON.parse(fs.readFileSync(file, "utf8"));
const rows = [];
for (const f of floors) {
  if (!/^[\w-]{1,64}$/.test(f.id)) throw new Error(`floor id ${JSON.stringify(f.id)} is not a plain name`);
  const to = norm(f.dir) === norm(realHome) ? `${dest}/home` : `${dest}/floors/${f.id}`;
  rows.push([f.id, f.dir, to].join("\t"));
  f.dir = to;
}
fs.writeFileSync(`${file}.tmp`, JSON.stringify(floors, null, 2) + "\n");
fs.renameSync(`${file}.tmp`, file);
console.log(rows.join("\n"));
' "$DEST/office/.droid-office/floors.json" "$REAL_HOME" "$DEST")

# Rank by cached tracked-file sizes; do not walk the worktrees or download blobs to measure them.
SELECTED=$(
  while IFS=$'\t' read -r -u 3 id from to; do
    [[ -n "$id" && "$to" != "$DEST/home" ]] || continue
    [[ "$(git -C "$from" rev-parse --is-inside-work-tree 2>/dev/null)" == true ]] || continue
    bytes=$(git -C "$from" ls-files --debug | awk '/^  size: [0-9]+[[:space:]]+flags:/ {sum += $2} END {printf "%.0f", sum}')
    printf '%s\t%s\n' "$bytes" "$id"
  done 3<<<"$MAP" | LC_ALL=C sort -k1,1n -k2,2 | awk 'NR <= 3 {print $2}'
)

# Read on fd 3: git and rsync in the loop may read stdin.
while IFS=$'\t' read -r -u 3 id from to; do
  [[ -n "$id" ]] || continue
  if [[ "$to" == "$DEST/home" ]]; then
    echo "==> floor $id (Home) -> $to"
  elif grep -Fxq -- "$id" <<<"$SELECTED"; then
    echo "==> floor $id $from -> $to"
    # A shallow or partial checkout can't be copied whole; the tip of each of its branches can.
    if [[ "$(git -C "$from" rev-parse --is-shallow-repository)" == true || -n "$(git -C "$from" config --get remote.origin.promisor || true)" ]]; then
      git clone -q --depth 1 --no-single-branch -- "file://$from" "$to"
    else
      git clone -q --local -- "$from" "$to"
    fi
    origin=$(git -C "$from" remote get-url origin 2>/dev/null || true)
    if [[ -n "$origin" ]]; then git -C "$to" remote set-url origin "$origin"; else git -C "$to" remote remove origin; fi
  else
    echo "==> floor $id $from (state only) -> $to"
    mkdir -p "$to"
  fi
  copy_state "$from" "$to"
done 3<<<"$MAP"
fi

# Droid in the clone runs as the owner: a copy of their Droid settings (custom and DroidProxy models,
# defaults, favorites); the copy keeps the office's own writes (bundled skills) out of the owner's file.
# Droid's WorkOS login is never copied: refreshing a copied token would rotate the owner's out.
# DroidProxy's control file is never copied either: its token lets an office rewrite the owner's real
# Droid settings (Update models runs on its own). DroidProxy models still run through the copied settings.
mkdir -p "$DEST/home/.factory"
chmod 700 "$DEST/home/.factory"
if [[ -f "$REAL_HOME/.factory/settings.json" ]]; then cp "$REAL_HOME/.factory/settings.json" "$DEST/home/.factory/settings.json" && chmod 600 "$DEST/home/.factory/settings.json"; fi

# HOME is the scratch home: the office always adds a Home floor there, and the owner's real one holds
# their workers (the owner's office folder can be their home itself, so a real HOME would resume their
# live workers). gh and git keep the owner's sign-in, so the boards read the real forge; the
# Whiteboard renderer uses the owner's downloaded Chromium. Droid signs in with the office's Factory
# key, read when the clone starts rather than written into start.sh. %q keeps any path a single word.
{
  echo '#!/usr/bin/env bash'
  printf 'cd %q\n' "$CHECKOUT"
  printf 'export HOME=%q\n' "$DEST/home"
  printf 'FACTORY_JSON=%q\n' "$DEST/office/.droid-office/factory.json"
  echo 'if [[ -z "${FACTORY_API_KEY:-}" && -f "$FACTORY_JSON" ]]; then FACTORY_API_KEY=$(node -e '\''try { process.stdout.write(String(require(process.argv[1]).key ?? "")) } catch {}'\'' "$FACTORY_JSON"); fi'
  echo 'if [[ -n "${FACTORY_API_KEY:-}" ]]; then export FACTORY_API_KEY; else unset FACTORY_API_KEY; echo "start.sh: the office has no Factory key (connect Factory in Settings, or set FACTORY_API_KEY): Droid workers in this clone are signed out" >&2; fi'
  printf 'export GH_CONFIG_DIR=%q\n' "${GH_CONFIG_DIR:-$REAL_HOME/.config/gh}"
  printf 'export GIT_CONFIG_GLOBAL=%q\n' "$REAL_HOME/.gitconfig"
  printf 'export DROID_OFFICE_BROWSERS_PATH=%q\n' "$BROWSERS"
  echo 'unset DROID_OFFICE_HOME DROID_OFFICE_WORKER_ID DROID_OFFICE_HOOK_TOKEN'
  # A clone leaves the owner's tailnet alone unless the run asks for it (DROID_OFFICE_REMOTE_MCP=on ./start.sh).
  echo 'export DROID_OFFICE_REMOTE_MCP="${DROID_OFFICE_REMOTE_MCP:-off}"'
  echo 'export DROID_OFFICE_TAILNET_HTTPS="${DROID_OFFICE_TAILNET_HTTPS:-off}"'
  # External sharing publishes to the internet through Tailscale Funnel, so a clone keeps it locked even
  # when the copied guest-links.json has it on. A run may unlock it only against a stub tailscale.
  echo 'export DROID_OFFICE_GUEST_SHARING="${DROID_OFFICE_GUEST_SHARING:-off}"'
  echo 'case "$DROID_OFFICE_GUEST_SHARING" in 0 | [oO][fF][fF] | [fF][aA][lL][sS][eE] | [nN][oO]) ;; *) [[ -n "${DROID_OFFICE_TAILSCALE_BIN:-}" ]] || { echo "start.sh: a clone turns on external sharing only with DROID_OFFICE_TAILSCALE_BIN set to a stub tailscale" >&2; exit 2; } ;; esac'
  printf 'exec node bin/droid-office.js '
  [[ "$FRESH" == false ]] || printf '%q ' "$DEST/floors/droid-office"
  printf -- '--home %q --port %s --host 127.0.0.1 --projects %q "$@"\n' "$DEST/office" "$PORT" "$DEST/floors"
} >"$DEST/start.sh"
chmod 700 "$DEST/start.sh"

if [[ "$FRESH" == false && -d "$APP_DATA/Local Storage/leveldb" ]]; then
  echo "==> the Mac app's browser settings -> $DEST/local-storage.json"
  if out=$("$(dirname "$0")/export-local-storage.sh" "$APP_DATA/Local Storage/leveldb" "$DEST/local-storage.json" 2>&1); then
    echo "    $out"
    # One expression for the test tab: puts every setting in, then reloads into the owner's profile.
    # Concatenated, not a template literal: a stored value can hold a backtick or ${.
    node -e '
const fs = require("fs");
const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
fs.writeFileSync(process.argv[2], "(() => { const d = " + JSON.stringify(d) + "; for (const [k, v] of Object.entries(d)) localStorage.setItem(k, v); setTimeout(() => location.reload(), 50); return Object.keys(d).length + \" settings\"; })()\n");
' "$DEST/local-storage.json" "$DEST/load-settings.js"
  else
    echo "    skipped (the test tab starts with the character picker): $(echo "$out" | tail -1)"
  fi
fi

echo
if [[ "$FRESH" == true ]]; then echo "Created a fresh office in $DEST"; else echo "Cloned the office in $OFFICE to $DEST"; fi
echo "Start it (fireAndForget):  $DEST/start.sh"
echo "Then open:                 http://127.0.0.1:$PORT/"
