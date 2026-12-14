#!/usr/bin/env bash
# Lifecycle helper for pairing ai.factory.droidoffice.debug with an isolated Droid Office clone.
# Default target: DroidSim (Android CLI `android apksim`, Android 17 / API 37) running the app as one
# native Mac process. --emulator falls back to an Android emulator over adb reverse.
# Never touches :4600, physical phones, or release builds.
#
#   session.sh prepare   [--emulator [--avd NAME] [--serial ID]] [--profile NAME] [--clone DIR] [--port N]
#                        [--fresh] [--build-server] [--window] [--skip-apk] [--keep-app] [--state FILE]
#   session.sh connect   <STATE_FILE> [--skip-apk] [--keep-app] [--no-pair]
#   session.sh reinstall <STATE_FILE>
#   session.sh status    <STATE_FILE>
#   session.sh down      <STATE_FILE> [--stop-emulator]
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
CHECKOUT=$(cd "$SCRIPT_DIR/../../../.." && pwd)
UI_JS="$SCRIPT_DIR/ui.mjs"
PKG="ai.factory.droidoffice.debug"
ACTIVITY="ai.factory.droidoffice.MainActivity"
APK="$CHECKOUT/android/app/build/outputs/apk/debug/app-debug.apk"
export ANDROID_CLI_APKSIM=1

die() { echo "android-test: $*" >&2; exit 1; }
log() { echo "android-test: $*" >&2; }

resolve_android_cli() {
  ANDROID_CLI=""
  if command -v android >/dev/null 2>&1; then
    ANDROID_CLI=$(command -v android)
  elif [[ -x "$HOME/.local/bin/android" ]]; then
    ANDROID_CLI="$HOME/.local/bin/android"
  fi
  local platform
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) platform=darwin_arm64 ;;
    Linux-x86_64) platform=linux_x86_64 ;;
    *) die "DroidSim runs on Apple silicon Macs and Linux x86_64 only; pass --emulator here" ;;
  esac
  [[ -n "$ANDROID_CLI" ]] || die "Android CLI not found; install it with: curl -fsSL https://dl.google.com/android/cli/latest/$platform/install.sh | bash"
}

sim() { "$ANDROID_CLI" apksim -- "$@"; }

sim_running() { sim ctl "$INSTANCE" ping >/dev/null 2>&1; }

resolve_sdk() {
  local sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
  if [[ -z "$sdk" && -f "$CHECKOUT/android/local.properties" ]]; then
    sdk=$(sed -n 's/^sdk\.dir=//p' "$CHECKOUT/android/local.properties" | head -n 1 | sed 's/\\:/:/g; s/\\\\/\\/g')
  fi
  if [[ -z "$sdk" && -d "$HOME/Library/Android/sdk" ]]; then
    sdk="$HOME/Library/Android/sdk"
  fi
  ADB=""
  if [[ -n "$sdk" && -x "$sdk/platform-tools/adb" ]]; then
    ADB="$sdk/platform-tools/adb"
  elif command -v adb >/dev/null 2>&1; then
    ADB=$(command -v adb)
  fi
  [[ -n "$ADB" ]] || die "adb not found; set ANDROID_HOME or android/local.properties"

  EMULATOR=""
  if [[ -n "$sdk" && -x "$sdk/emulator/emulator" ]]; then
    EMULATOR="$sdk/emulator/emulator"
  elif command -v emulator >/dev/null 2>&1; then
    EMULATOR=$(command -v emulator)
  fi
}

first_running_emulator() {
  "$ADB" devices | awk '$2 == "device" && $1 ~ /^emulator-/ { print $1; exit }'
}

pick_avd() {
  local wanted="${1:-}"
  [[ -n "$EMULATOR" ]] || die "emulator binary not found; install Android Emulator or pass --serial"
  local avds
  avds=$("$EMULATOR" -list-avds | sed '/^$/d')
  [[ -n "$avds" ]] || die "no Android AVDs found (create one in Android Studio Device Manager)"
  if [[ -n "$wanted" ]]; then
    echo "$avds" | grep -Fxq "$wanted" || die "AVD '$wanted' not found. Available: $(echo "$avds" | tr '\n' ' ')"
    echo "$wanted"
    return
  fi
  for preferred in Pixel_9_Pro_XL asks35; do
    if echo "$avds" | grep -Fxq "$preferred"; then
      echo "$preferred"
      return
    fi
  done
  echo "$avds" | head -n 1
}

build_apk() {
  log "building $PKG..."
  (cd "$CHECKOUT/android" && ./gradlew :app:assembleDebug --quiet)
  [[ -f "$APK" ]] || die "no debug APK at $APK"
}

write_sim_cmd() {
  local headless="--headless"
  [[ "$WINDOW" == true ]] && headless="--window"
  cat >"$SIM_CMD" <<SH
#!/usr/bin/env bash
# Runs in the foreground until the app quits: launch it with fireAndForget.
export ANDROID_CLI_APKSIM=1
exec $(printf '%q' "$ANDROID_CLI") apksim -- $(printf '%q' "$APK") --instance $(printf '%q' "$INSTANCE") --profile $(printf '%q' "$PROFILE") $headless
SH
  chmod 700 "$SIM_CMD"
}

write_state() {
  local file="$1"
  cat >"$file" <<ENV
BACKEND=$(printf '%q' "$BACKEND")
ANDROID_CLI=$(printf '%q' "${ANDROID_CLI:-}")
INSTANCE=$(printf '%q' "${INSTANCE:-}")
PROFILE=$(printf '%q' "${PROFILE:-}")
SIM_CMD=$(printf '%q' "${SIM_CMD:-}")
ADB=$(printf '%q' "${ADB:-}")
EMULATOR=$(printf '%q' "${EMULATOR:-}")
AVD=$(printf '%q' "${AVD:-}")
SERIAL=$(printf '%q' "${SERIAL:-}")
CLONE_DIR=$(printf '%q' "$CLONE_DIR")
OWNS_CLONE=$(printf '%q' "$OWNS_CLONE")
OWNS_EMULATOR=$(printf '%q' "${OWNS_EMULATOR:-false}")
PORT=$(printf '%q' "$PORT")
PKG=$(printf '%q' "$PKG")
WINDOW=$(printf '%q' "$WINDOW")
ENV
  chmod 600 "$file"
}

load_state() {
  local file="${1:-}"
  [[ -n "$file" && -f "$file" ]] || die "missing state file: ${file:-<none>}"
  # shellcheck disable=SC1090
  source "$file"
}

cmd_prepare() {
  local backend=sim avd="" serial="" profile=phone clone_dir="" port="" fresh=false build_server=false
  local window=false skip_apk=false keep_app=false state=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --emulator) backend=emulator; shift ;;
      --avd) avd="$2"; backend=emulator; shift 2 ;;
      --serial) serial="$2"; backend=emulator; shift 2 ;;
      --profile) profile="$2"; shift 2 ;;
      --clone) clone_dir="$2"; shift 2 ;;
      --port) port="$2"; shift 2 ;;
      --fresh) fresh=true; shift ;;
      --build-server) build_server=true; shift ;;
      --window) window=true; shift ;;
      --skip-apk) skip_apk=true; shift ;;
      --keep-app) keep_app=true; shift ;;
      --state) state="$2"; shift 2 ;;
      -h | --help) sed -n '2,13p' "$0"; exit 0 ;;
      *) die "unknown prepare option: $1" ;;
    esac
  done

  local owns_emulator=false
  if [[ "$backend" == sim ]]; then
    resolve_android_cli
    "$ANDROID_CLI" update >&2 || log "warn: 'android update' failed; continuing with $("$ANDROID_CLI" --version 2>/dev/null | head -n 1)"
    sim version >&2 || die "could not prepare the apksim pack (android apksim -- version)"
  else
    resolve_sdk
    if [[ -z "$serial" ]]; then
      serial=$(first_running_emulator || true)
    fi
    if [[ -z "$serial" ]]; then
      avd=$(pick_avd "$avd")
      owns_emulator=true
    fi
  fi

  local owns_clone=false
  if [[ -n "$port" ]]; then
    [[ "$port" =~ ^[0-9]+$ && "$port" -ne 4600 ]] || die "--port must be a numeric port other than 4600"
  elif [[ -n "$clone_dir" ]]; then
    [[ -f "$clone_dir/start.sh" ]] || die "no start.sh in --clone $clone_dir"
    port=$(sed -n 's/.*--port \([0-9][0-9]*\).*/\1/p' "$clone_dir/start.sh" | head -n 1)
    [[ -n "$port" && "$port" -ne 4600 ]] || die "could not read non-4600 port from $clone_dir/start.sh"
  else
    if [[ "$build_server" == true || ! -f "$CHECKOUT/dist/server/server/cli.js" ]]; then
      log "building dist/..."
      (cd "$CHECKOUT" && npm run build >&2)
    fi
    clone_dir=$(mktemp -d /tmp/office-clone-XXXX)
    local clone_args=(--dest "$clone_dir")
    [[ "$fresh" == true ]] && clone_args+=(--fresh)
    "$CHECKOUT/.agents/skills/office-clone/scripts/clone-office.sh" "${clone_args[@]}" >&2
    port=$(sed -n 's/.*--port \([0-9][0-9]*\).*/\1/p' "$clone_dir/start.sh" | head -n 1)
    [[ -n "$port" && "$port" -ne 4600 ]] || die "could not read port from $clone_dir/start.sh"
    owns_clone=true
  fi

  state=${state:-$(mktemp /tmp/android-test-XXXXXX)}
  BACKEND="$backend" AVD="$avd" SERIAL="$serial" CLONE_DIR="$clone_dir" OWNS_CLONE="$owns_clone"
  OWNS_EMULATOR="$owns_emulator" PORT="$port" WINDOW="$window" PROFILE="$profile"
  if [[ "$backend" == sim ]]; then
    INSTANCE="do-$(basename "$state" | tr -cd 'A-Za-z0-9-')"
    SIM_CMD="$state.sim.sh"
    [[ "$skip_apk" == true ]] || build_apk
    [[ "$keep_app" == true ]] || sim reset "$INSTANCE" >&2 || true
    write_sim_cmd
  fi
  write_state "$state"

  echo "STATE=$state"
  echo "BACKEND=$backend"
  echo "PORT=$port"
  echo "CLONE_DIR=$clone_dir"
  if [[ -n "$clone_dir" && -x "$clone_dir/start.sh" ]]; then
    echo "START_CMD=$clone_dir/start.sh"
  else
    echo "START_CMD="
  fi
  if [[ "$backend" == sim ]]; then
    echo "INSTANCE=$INSTANCE"
    echo "SIM_CMD=$SIM_CMD"
  else
    echo "SERIAL=$serial"
    echo "AVD=$avd"
    if [[ -z "$serial" ]]; then
      local win_flag="-no-window"
      [[ "$window" == true ]] && win_flag=""
      echo "EMULATOR_CMD=$EMULATOR -avd $avd -no-snapshot-load -no-audio -no-boot-anim${win_flag:+ $win_flag}"
    else
      echo "EMULATOR_CMD="
    fi
  fi
}

wait_for_sim() {
  local state="$1" deadline=$((SECONDS + 90))
  while ! sim_running; do
    (( SECONDS < deadline )) || die "DroidSim instance $INSTANCE is not running (did you launch SIM_CMD with fireAndForget?)"
    sleep 1
  done
  # The control socket answers before the app's first window exists.
  node "$UI_JS" --state "$state" wait screen. --timeout 60 >/dev/null || die "DroidSim instance $INSTANCE never showed a screen; check SIM_CMD's output"
}

wait_for_emulator() {
  local deadline=$((SECONDS + 180))
  while [[ -z "$SERIAL" ]]; do
    SERIAL=$(first_running_emulator || true)
    [[ -n "$SERIAL" ]] && break
    (( SECONDS < deadline )) || die "timed out waiting for emulator to appear in adb devices (did you launch EMULATOR_CMD with fireAndForget?)"
    sleep 2
  done
  while [[ $SECONDS -lt $deadline ]]; do
    local boot pm_ok
    boot=$("$ADB" -s "$SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')
    pm_ok=$("$ADB" -s "$SERIAL" shell pm path android 2>/dev/null | tr -d '\r')
    if [[ "$boot" == "1" && "$pm_ok" == package:* ]]; then
      "$ADB" -s "$SERIAL" shell wm dismiss-keyguard >/dev/null 2>&1 || true
      "$ADB" -s "$SERIAL" shell input keyevent 82 >/dev/null 2>&1 || true
      return 0
    fi
    sleep 2
  done
  die "timed out waiting for $SERIAL boot_completed"
}

wait_for_office() {
  local deadline=$((SECONDS + 45))
  while [[ $SECONDS -lt $deadline ]]; do
    if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  die "clone server on http://127.0.0.1:$PORT/api/health did not become ready (did you launch START_CMD with fireAndForget?)"
}

cmd_connect() {
  local state="${1:-}"; shift || true
  load_state "$state"
  local skip_apk=false keep_app=false no_pair=false
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --skip-apk) skip_apk=true; shift ;;
      --keep-app) keep_app=true; shift ;;
      --no-pair) no_pair=true; shift ;;
      *) die "unknown connect option: $1" ;;
    esac
  done

  wait_for_office
  if [[ "$BACKEND" == sim ]]; then
    # The app runs on this machine, so its 127.0.0.1 is the clone's: no adb reverse.
    wait_for_sim "$state"
  else
    wait_for_emulator
    write_state "$state"
    if [[ "$skip_apk" == false ]]; then
      log "installing $PKG on $SERIAL..."
      (cd "$CHECKOUT/android" && ANDROID_SERIAL="$SERIAL" ./gradlew :app:installDebug --quiet)
    fi
    "$ADB" -s "$SERIAL" reverse "tcp:$PORT" "tcp:$PORT" >/dev/null
    if [[ "$keep_app" == false ]]; then
      "$ADB" -s "$SERIAL" shell pm clear "$PKG" >/dev/null 2>&1 || true
    fi
    "$ADB" -s "$SERIAL" shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS >/dev/null 2>&1 || true
  fi

  if [[ "$no_pair" == false ]]; then
    local pair_url="droidoffice://pair?v=1&name=Office%20clone&t=loopback-verification&u=http://127.0.0.1:$PORT"
    node "$UI_JS" --state "$state" open "$pair_url" >/dev/null
    # Wait for either pair.open (fresh pairing) or tab.office/screen.home (already paired)
    local deadline=$((SECONDS + 30))
    local opened=false
    while [[ $SECONDS -lt $deadline ]]; do
      local dump
      dump=$(node "$UI_JS" --state "$state" dump 2>/dev/null || true)
      if echo "$dump" | grep -q '^com\.android\.permissioncontroller:id/permission_allow_button[[:space:]]'; then
        node "$UI_JS" --state "$state" tap com.android.permissioncontroller:id/permission_allow_button >/dev/null || true
        sleep 1
        continue
      fi
      if echo "$dump" | grep -q '^pair\.open[[:space:]]'; then
        node "$UI_JS" --state "$state" tap pair.open >/dev/null
        opened=true
        break
      fi
      if echo "$dump" | grep -Eq '^(tab\.office|screen\.home|screen\.workers)[[:space:]]'; then
        opened=true
        break
      fi
      sleep 1
    done
    [[ "$opened" == true ]] || die "pairing screen did not reach Ready/Open within 30s; inspect with ui.mjs dump"
    node "$UI_JS" --state "$state" wait tab.office --timeout 20 >/dev/null || node "$UI_JS" --state "$state" wait screen.home --timeout 10 >/dev/null
  elif [[ "$BACKEND" == emulator ]]; then
    "$ADB" -s "$SERIAL" shell am start -W -n "$PKG/$ACTIVITY" >/dev/null
  fi

  if [[ "$BACKEND" == sim ]]; then
    echo "READY BACKEND=sim INSTANCE=$INSTANCE PORT=$PORT CLONE_DIR=$CLONE_DIR PKG=$PKG STATE=$state"
  else
    echo "READY BACKEND=emulator SERIAL=$SERIAL PORT=$PORT CLONE_DIR=$CLONE_DIR PKG=$PKG STATE=$state"
  fi
}

cmd_reinstall() {
  local state="${1:-}"
  load_state "$state"
  if [[ "$BACKEND" == sim ]]; then
    build_apk
    if sim_running; then
      sim ctl "$INSTANCE" quit >/dev/null 2>&1 || true
      local deadline=$((SECONDS + 20))
      while sim_running && (( SECONDS < deadline )); do sleep 0.5; done
    fi
    # SIM_CMD reinstalls the changed APK on launch and keeps the pairing.
    echo "REBUILT INSTANCE=$INSTANCE: relaunch SIM_CMD=$SIM_CMD with fireAndForget, then: session.sh connect $state --no-pair"
    return
  fi
  [[ -n "$SERIAL" ]] || die "no SERIAL recorded in $state; run connect first"
  (cd "$CHECKOUT/android" && ANDROID_SERIAL="$SERIAL" ./gradlew :app:installDebug --quiet)
  "$ADB" -s "$SERIAL" reverse "tcp:$PORT" "tcp:$PORT" >/dev/null
  "$ADB" -s "$SERIAL" shell am start -W -n "$PKG/$ACTIVITY" >/dev/null
  echo "REINSTALLED SERIAL=$SERIAL PORT=$PORT PKG=$PKG"
}

cmd_status() {
  local state="${1:-}"
  load_state "$state"
  local health="down"
  curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && health="up"
  if [[ "$BACKEND" == sim ]]; then
    local run="stopped"
    sim_running && run="running"
    echo "STATE=$state BACKEND=sim INSTANCE=$INSTANCE ($run) PORT=$PORT ($health) CLONE_DIR=${CLONE_DIR:-none}"
    return
  fi
  local dev="missing"
  [[ -n "$SERIAL" ]] && "$ADB" devices | awk -v s="$SERIAL" '$1==s && $2=="device" { found=1 } END { exit !found }' && dev="online"
  echo "STATE=$state BACKEND=emulator SERIAL=${SERIAL:-none} ($dev) PORT=$PORT ($health) CLONE_DIR=${CLONE_DIR:-none} OWNS_EMULATOR=$OWNS_EMULATOR"
}

kill_tree() {
  local child
  for child in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$child"; done
  kill "$1" 2>/dev/null || true
}

cmd_down() {
  local state="${1:-}"; shift || true
  load_state "$state"
  local stop_emulator="$OWNS_EMULATOR"
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --stop-emulator) stop_emulator=true; shift ;;
      --keep-emulator) stop_emulator=false; shift ;;
      *) die "unknown down option: $1" ;;
    esac
  done

  if [[ "$BACKEND" == sim ]]; then
    if sim_running; then
      sim ctl "$INSTANCE" quit >/dev/null 2>&1 || true
      local deadline=$((SECONDS + 20))
      while sim_running && (( SECONDS < deadline )); do sleep 0.5; done
    fi
    local dir
    dir=$(sim path "$INSTANCE" 2>/dev/null || true)
    sim reset "$INSTANCE" >/dev/null 2>&1 || true
    [[ "$dir" == "$HOME/.apksim/run/do-"* ]] && rm -rf "$dir"
    rm -f "$SIM_CMD"
  elif [[ -n "$SERIAL" ]]; then
    "$ADB" -s "$SERIAL" reverse --remove "tcp:$PORT" >/dev/null 2>&1 || true
    if [[ "$stop_emulator" == true && "$SERIAL" == emulator-* ]]; then
      "$ADB" -s "$SERIAL" emu kill >/dev/null 2>&1 || true
    fi
  fi

  if [[ "$OWNS_CLONE" == true && -n "$PORT" && "$PORT" -ne 4600 ]]; then
    local spids
    spids=$(lsof -t -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true)
    # The office's children (Droid CLI helpers) can outlive it and write into the clone's HOME.
    local spid
    for spid in $spids; do kill_tree "$spid"; done
    local deadline=$((SECONDS + 15))
    while lsof -t -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1 && (( SECONDS < deadline )); do sleep 0.5; done
  fi

  if [[ "$OWNS_CLONE" == true && -n "$CLONE_DIR" && -d "$CLONE_DIR" ]]; then
    local pty_pids
    pty_pids=$(lsof -t "$CLONE_DIR"/office/.droid-office/orchestrator/.droid-office/pty.sock "$CLONE_DIR"/home/.droid-office/pty.sock "$CLONE_DIR"/floors/*/.droid-office/pty.sock 2>/dev/null || true)
    [[ -n "$pty_pids" ]] && kill $pty_pids 2>/dev/null || true
    # The office and its PTY hosts can still be flushing state files while they exit.
    local tries
    for tries in 1 2 3 4 5; do
      sleep 1
      rm -rf "$CLONE_DIR" 2>/dev/null && break
    done
    [[ -d "$CLONE_DIR" ]] && die "could not remove $CLONE_DIR; check for processes still writing under it"
  fi

  rm -f "$state"
  if [[ "$BACKEND" == sim ]]; then
    echo "CLEANED PORT=$PORT INSTANCE=$INSTANCE"
  else
    echo "CLEANED PORT=$PORT SERIAL=${SERIAL:-none} STOPPED_EMULATOR=$stop_emulator"
  fi
}

sub="${1:-}"
shift || true
case "$sub" in
  prepare) cmd_prepare "$@" ;;
  connect) cmd_connect "$@" ;;
  reinstall) cmd_reinstall "$@" ;;
  status) cmd_status "$@" ;;
  down) cmd_down "$@" ;;
  -h | --help | "") sed -n '2,13p' "$0"; exit 0 ;;
  *) die "unknown command: $sub" ;;
esac
