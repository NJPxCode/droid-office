#!/usr/bin/env bash
# Runs ON the EC2 instance (piped over ssh by deploy/aws.sh). Idempotent.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
APT=(sudo -E apt-get -y -q -o DPkg::Lock::Timeout=600)

step() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
run_quiet() {
  local soft="$1"; shift; local log; log=$(mktemp)
  if ! "$@" >"$log" 2>&1; then
    tail -n "${soft:+20}${soft:-40}" "$log" >&2; rm -f "$log"
    [[ -n "$soft" ]] && return 1; echo "provision: failed: $*" >&2; exit 1
  fi
  rm -f "$log"
}
quiet() { run_quiet "" "$@"; }
quiet_soft() { run_quiet 1 "$@"; }

step "Waiting for cloud-init"
sudo cloud-init status --wait >/dev/null 2>&1 || true

if ! command -v node >/dev/null 2>&1 || [[ "$(node -v)" != v22* ]]; then
  step "Installing Node.js 22"
  quiet bash -c 'curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -'
  quiet "${APT[@]}" install nodejs
fi

step "Installing git, GitHub CLI and build tools"
sudo install -d -m 755 /etc/apt/keyrings
quiet sudo curl -fsSLo /etc/apt/keyrings/githubcli-archive-keyring.gpg https://cli.github.com/packages/githubcli-archive-keyring.gpg
sudo chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" | sudo tee /etc/apt/sources.list.d/github-cli.list >/dev/null
quiet "${APT[@]}" update && quiet "${APT[@]}" install git gh curl ca-certificates build-essential python3

if ! command -v droid >/dev/null 2>&1; then
  step "Installing Droid CLI"
  quiet bash -c 'curl -fsSL https://app.factory.ai/cli | sh'
fi
export PATH="$HOME/.local/bin:$PATH"

step "Writing /etc/droid-office/env"
sudo install -d -m 755 /etc/droid-office
env_file=$(mktemp)
{ [[ -n "${FACTORY_API_KEY:-}" ]] && printf 'FACTORY_API_KEY="%s"\n' "$FACTORY_API_KEY"; true; } >"$env_file"
sudo install -m 600 -o root -g root "$env_file" /etc/droid-office/env && rm -f "$env_file"

if [[ -n "${GH_TOKEN:-}" ]]; then
  step "Signing gh in"
  printf '%s' "$GH_TOKEN" | quiet env -u GH_TOKEN gh auth login --hostname github.com --git-protocol https --with-token
  quiet env -u GH_TOKEN gh auth setup-git --hostname github.com
fi
[[ -n "${GIT_NAME:-}" ]] && git config --global user.name "$GIT_NAME"
[[ -n "${GIT_EMAIL:-}" ]] && git config --global user.email "$GIT_EMAIL"
git config --global init.defaultBranch main

step "Installing droid-office ($APP_REF) from $APP_REPO"
sudo install -d -o "$USER" -g "$USER" /opt/droid-office
if [[ -d /opt/droid-office/.git ]]; then
  quiet git -C /opt/droid-office fetch --depth 1 origin "$APP_REF" && quiet git -C /opt/droid-office reset --hard FETCH_HEAD
else
  quiet git clone --depth 1 --branch "$APP_REF" "$APP_REPO" /opt/droid-office
fi
(cd /opt/droid-office && quiet npm install --no-audit --no-fund)

step "Installing Chromium for the Whiteboard"
BROWSERS="$(node /opt/droid-office/bin/droid-office.js browser path 2>/dev/null)" || BROWSERS=""
quiet_soft sudo -E env DEBIAN_FRONTEND=noninteractive node /opt/droid-office/node_modules/playwright-core/cli.js install-deps chromium || echo "    (carrying on without Chromium deps)"
quiet_soft env DROID_OFFICE_BROWSERS_PATH="$BROWSERS" node /opt/droid-office/bin/droid-office.js browser install || echo "    (carrying on without Chromium)"
if [[ -e /etc/apparmor.d/abi/4.0 ]] && command -v apparmor_parser >/dev/null 2>&1; then
  profile=$(mktemp)
  if DROID_OFFICE_BROWSERS_PATH="$BROWSERS" node /opt/droid-office/bin/droid-office.js browser apparmor-profile >"$profile" 2>/dev/null && [[ -s "$profile" ]]; then
    quiet_soft sudo install -m 644 -o root -g root "$profile" /etc/apparmor.d/droid-office-chromium && quiet_soft sudo apparmor_parser -r /etc/apparmor.d/droid-office-chromium || echo "    (AppArmor profile skipped)"
  fi
  rm -f "$profile"
fi

OFFICE_HOME="$HOME/droid-office"; WORKSPACE="$HOME/workspace"; mkdir -p "$WORKSPACE"
LEGACY_DIR=""
if [[ -f /etc/droid-office/dir ]]; then
  legacy=$(cat /etc/droid-office/dir); [[ -f "$legacy/.droid-office/config.json" ]] && LEGACY_DIR="$legacy"
fi
if [[ -n "$LEGACY_DIR" ]]; then
  RUN_DIR="$LEGACY_DIR"; OFFICE_ARGS="$LEGACY_DIR "
else
  RUN_DIR="$HOME"; OFFICE_ARGS=""; setup_args=()
  [[ -f "$OFFICE_HOME/.droid-office/projects-folder.json" ]] || setup_args+=(--projects "$WORKSPACE")
  [[ -n "${PROJECT_REPO:-}" ]] && setup_args+=(--project "$PROJECT_REPO")
  if [[ ${#setup_args[@]} -gt 0 ]]; then
    sudo systemctl stop droid-office >/dev/null 2>&1 || true
    node /opt/droid-office/bin/droid-office.js setup "${setup_args[@]}" </dev/null || echo "    (add projects from the elevator)"
  fi
  sudo rm -f /etc/droid-office/dir
fi
echo "$OFFICE_HOME" | sudo tee /etc/droid-office/home >/dev/null
[[ -n "$LEGACY_DIR" ]] && echo "$LEGACY_DIR" | sudo tee /etc/droid-office/dir >/dev/null

step "Installing systemd service"
unit=$(mktemp)
cat >"$unit" <<UNIT
[Unit]
Description=Droid Office
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=0
[Service]
Type=simple
User=$USER
Group=$USER
WorkingDirectory=$RUN_DIR
EnvironmentFile=/etc/droid-office/env
Environment=HOME=$HOME
Environment=DROID_OFFICE_HOME=$OFFICE_HOME
Environment=DROID_OFFICE_BROWSERS_PATH=$BROWSERS
Environment=SHELL=/bin/bash
Environment=PATH=$HOME/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
Environment=DROID_OFFICE_SELF_UPDATE=1
ExecStart=/usr/bin/node /opt/droid-office/bin/droid-office.js ${OFFICE_ARGS}--host 127.0.0.1 --port 4600
Restart=always
RestartSec=3
KillMode=process
LimitNOFILE=65536
[Install]
WantedBy=multi-user.target
UNIT
sudo install -m 644 "$unit" /etc/systemd/system/droid-office.service && rm -f "$unit"
sudo systemctl daemon-reload && sudo systemctl enable droid-office >/dev/null 2>&1 && sudo systemctl restart droid-office
step "Done"
