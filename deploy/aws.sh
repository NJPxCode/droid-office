#!/usr/bin/env bash
# Deploy Droid Office to AWS EC2 (loopback-only behind an SSH tunnel). Run `deploy/aws.sh help`.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NAME="droid-office"; INSTANCE_TYPE="t3.xlarge"; INSTANCE_TYPE_SET=0; DISK_GB=50
APP_REF="main"; APP_REPO=""; PROJECT=""; GH_TOKEN_ARG=""; NO_GH_TOKEN=0
FACTORY_KEY="${FACTORY_API_KEY:-}"; YES=0; NO_OPEN=0; EXTRA_ALLOW=()
SSH_USER="ubuntu"; OFFICE_PORT=4600; LOCAL_PORT=4600; LOCAL_PORT_SET=0

usage() {
  cat <<'EOF'
Droid Office on AWS — loopback-only on EC2, reached over an SSH tunnel on http://localhost:4600.

Usage: deploy/aws.sh <command> [options]

Commands: up | open | pause | resume | destroy (down) | status | allow <ip|me|anywhere> | revoke <ip|me> | ssh | logs | resize <type> | update
Options:  --name <name> --region <r> --profile <p> --instance-type <t> --disk <GiB> --allow <ip|cidr>
          --port <n> --project <owner/repo> --app-repo <url> --app-ref <ref>
          --github-token <tok> --no-github-token --factory-api-key <key> --no-open -y|--yes
EOF
}

say() { printf '\033[1;35m▸\033[0m %s\n' "$*"; }
ok() { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!\033[0m %s\n' "$*" >&2; }
die() { printf '\033[1;31m✗\033[0m %s\n' "$*" >&2; exit 1; }

CMD="${1:-help}"; [[ $# -gt 0 ]] && shift; POSITIONAL=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --name) NAME="$2"; shift 2 ;;
    --region) export AWS_REGION="$2" AWS_DEFAULT_REGION="$2"; shift 2 ;;
    --profile) export AWS_PROFILE="$2"; shift 2 ;;
    --instance-type) INSTANCE_TYPE="$2"; INSTANCE_TYPE_SET=1; shift 2 ;;
    --disk) DISK_GB="$2"; shift 2 ;;
    --allow) EXTRA_ALLOW+=("$2"); shift 2 ;;
    --port) LOCAL_PORT="$2"; LOCAL_PORT_SET=1; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    --app-repo) APP_REPO="$2"; shift 2 ;;
    --app-ref) APP_REF="$2"; shift 2 ;;
    --github-token) GH_TOKEN_ARG="$2"; shift 2 ;;
    --no-github-token) NO_GH_TOKEN=1; shift ;;
    --factory-api-key) FACTORY_KEY="$2"; shift 2 ;;
    --no-open) NO_OPEN=1; shift ;;
    -y|--yes) YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) die "unknown option $1 (see: deploy/aws.sh help)" ;;
    *) POSITIONAL+=("$1"); shift ;;
  esac
done

[[ "$NAME" =~ ^[a-zA-Z0-9-]+$ ]] || die "--name may only contain letters, numbers and dashes"
[[ "$LOCAL_PORT" =~ ^[0-9]+$ && $LOCAL_PORT -gt 0 && $LOCAL_PORT -lt 65536 ]] || die "--port must be a port number"
RESOURCE="droid-office-$NAME"; [[ "$NAME" == "droid-office" ]] && RESOURCE="droid-office"
STATE_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/droid-office/aws/$NAME"
NAME_FLAG=""; [[ "$NAME" != "droid-office" ]] && NAME_FLAG=" --name $NAME"
KEY_FILE="$STATE_DIR/id_ed25519"; KNOWN_HOSTS="$STATE_DIR/known_hosts"

need() { command -v "$1" >/dev/null 2>&1 || die "$1 is required (${2:-install it first})"; }
aws_() { aws --output text "$@" | sed 's/^None$//'; }
my_ip() { curl -fsS --max-time 10 https://checkip.amazonaws.com | tr -d '[:space:]'; }
confirm() { [[ $YES -eq 1 ]] && return 0; local a; read -r -p "   $1 " a; [[ "$a" =~ $2 ]] || die "cancelled"; }

preflight() {
  need aws "https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html"; need ssh; need curl
  if [[ -z "${AWS_REGION:-}" ]]; then
    local r; r=$(aws configure get region 2>/dev/null || true)
    export AWS_REGION="${r:-us-east-1}" AWS_DEFAULT_REGION="${r:-us-east-1}"
  fi
  ACCOUNT=$(aws_ sts get-caller-identity --query Account 2>/dev/null) || die "the AWS CLI isn't logged in (try: aws configure / aws sso login)"
}

to_cidr() {
  local v="$1"
  [[ "$v" == "me" ]] && v=$(my_ip); [[ "$v" == "anywhere" ]] && v="0.0.0.0/0"; [[ "$v" == */* ]] || v="$v/32"
  [[ "$v" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}/[0-9]{1,2}$ ]] || die "not an IPv4 address or CIDR: $1"
  echo "$v"
}

open_url() {
  [[ $NO_OPEN -eq 1 ]] && return
  if command -v open >/dev/null 2>&1; then open "$1"
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$1" >/dev/null 2>&1 &
  elif command -v wslview >/dev/null 2>&1; then wslview "$1"
  elif command -v cmd.exe >/dev/null 2>&1; then cmd.exe /c start "" "$1"; fi
}

find_instance() { aws_ ec2 describe-instances --filters "Name=tag:droid-office,Values=$NAME" "Name=instance-state-name,Values=pending,running,stopping,stopped" --query 'Reservations[].Instances[0].InstanceId | [0]'; }
instance_field() { aws_ ec2 describe-instances --instance-ids "$1" --query "Reservations[0].Instances[0].$2"; }
find_sg() { aws_ ec2 describe-security-groups --filters "Name=group-name,Values=$RESOURCE" "Name=tag:droid-office,Values=$NAME" --query 'SecurityGroups[0].GroupId' 2>/dev/null; }
find_eip() { aws_ ec2 describe-addresses --filters "Name=tag:droid-office,Values=$NAME" --query 'Addresses[0].[AllocationId,AssociationId,PublicIp]' 2>/dev/null; }
type_arch() { aws_ ec2 describe-instance-types --instance-types "$1" --query 'InstanceTypes[0].ProcessorInfo.SupportedArchitectures[0]' 2>/dev/null; }
allowed_cidrs() { aws --output text ec2 describe-security-groups --group-ids "$1" --query "SecurityGroups[0].IpPermissions[?FromPort==\`${2:-22}\`].IpRanges[].CidrIp" | tr '\t' '\n' | sed '/^$/d;/^None$/d'; }
ssh_opts() { echo -i "$KEY_FILE" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="$KNOWN_HOSTS" -o ConnectTimeout=8 -o ServerAliveInterval=15 -o LogLevel=ERROR; }
remote() { [[ -f "$KEY_FILE" ]] || die "the SSH key for this office isn't on this machine ($KEY_FILE)"; ssh $(ssh_opts) "$SSH_USER@$IP" "$@"; }

ensure_eip() {
  local inst="$1" alloc assoc ip current
  read -r alloc assoc ip <<<"$(find_eip)"
  if [[ -z "$alloc" || "$alloc" == "None" ]]; then
    read -r alloc ip <<<"$(aws_ ec2 allocate-address --domain vpc --tag-specifications "ResourceType=elastic-ip,Tags=[{Key=droid-office,Value=$NAME},{Key=Name,Value=$RESOURCE}]" --query '[AllocationId,PublicIp]')"
    ok "Elastic IP $ip"
  fi
  current=$(aws_ ec2 describe-addresses --allocation-ids "$alloc" --query 'Addresses[0].InstanceId')
  [[ "$current" == "$inst" ]] || aws ec2 associate-address --allocation-id "$alloc" --instance-id "$inst" --allow-reassociation >/dev/null
  IP="$ip"
}

resize_instance() {
  local inst="$1" want="$2" have want_arch have_arch
  have=$(instance_field "$inst" InstanceType); [[ "$have" == "$want" ]] && { ok "Already a $want"; return; }
  want_arch=$(type_arch "$want" || true); [[ -n "$want_arch" ]] || die "unknown instance type $want"
  have_arch=$(type_arch "$have" || true)
  [[ "$want_arch" == "$have_arch" ]] || die "can't switch CPU architecture ($have is $have_arch, $want is $want_arch) — use destroy + up instead"
  say "Resizing $inst from $have to $want (offline 1-2 min; running workers come back asleep)."
  confirm "Continue? [y/N]" "^[Yy]"
  if [[ "$(instance_field "$inst" State.Name)" != "stopped" ]]; then
    aws ec2 stop-instances --instance-ids "$inst" >/dev/null; say "Stopping"; aws ec2 wait instance-stopped --instance-ids "$inst"
  fi
  aws ec2 modify-instance-attribute --instance-id "$inst" --instance-type "Value=$want"
  aws ec2 start-instances --instance-ids "$inst" >/dev/null; say "Starting as $want"; aws ec2 wait instance-running --instance-ids "$inst"
  ok "Now a $want"
}

start_instance() {
  [[ "$(instance_field "$1" State.Name)" =~ ^(stopped|stopping)$ ]] || return 0
  say "Starting $1"; aws ec2 wait instance-stopped --instance-ids "$1"; aws ec2 start-instances --instance-ids "$1" >/dev/null
}

require_instance() {
  INSTANCE_ID=$(find_instance); [[ -n "$INSTANCE_ID" ]] || die "no office named \"$NAME\" in $AWS_REGION — run: deploy/aws.sh up"
  [[ "$(instance_field "$INSTANCE_ID" State.Name)" =~ ^(stopped|stopping)$ ]] && die "the office is paused — start it with: deploy/aws.sh resume$NAME_FLAG"
  IP=$(instance_field "$INSTANCE_ID" PublicIpAddress); [[ -n "$IP" ]] || die "the instance $INSTANCE_ID has no public IP"
}

allow_cidr() {
  local out
  if ! out=$(aws ec2 authorize-security-group-ingress --group-id "$1" --ip-permissions "IpProtocol=tcp,FromPort=22,ToPort=22,IpRanges=[{CidrIp=$2,Description=droid-office}]" 2>&1); then
    [[ "$out" == *InvalidPermission.Duplicate* ]] || die "could not allow $2: $out"
  fi
}

revoke_cidr() { aws ec2 revoke-security-group-ingress --group-id "$1" --protocol tcp --port "${3:-22}" --cidr "$2" >/dev/null 2>&1 || true; }

wait_healthy() {
  local i rc
  for ((i = 0; i < 30; i++)); do
    rc=0
    remote "for i in \$(seq 90); do curl -fs --max-time 4 http://127.0.0.1:$OFFICE_PORT/api/health >/dev/null && exit 0; sleep 2; done; exit 1" 2>/dev/null || rc=$?
    [[ $rc -eq 255 ]] || return "$rc"
    sleep 5
  done
  return 1
}

port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null || (exec 3<>"/dev/tcp/::1/$1") 2>/dev/null; }
pick_port() {
  local p
  if [[ $LOCAL_PORT_SET -eq 1 ]]; then port_busy "$LOCAL_PORT" && die "localhost:$LOCAL_PORT is already in use"; echo "$LOCAL_PORT"; return; fi
  for ((p = LOCAL_PORT; p < LOCAL_PORT + 50; p++)); do port_busy "$p" || { echo "$p"; return; }; done
  die "no free local port from $LOCAL_PORT up (pick one with --port)"
}

tunnel() {
  local path="${1:-/}" port pid i up=0
  port=$(pick_port) || exit 1
  ssh $(ssh_opts) -N -o ExitOnForwardFailure=yes -L "$port:127.0.0.1:$OFFICE_PORT" "$SSH_USER@$IP" &
  pid=$!
  trap 'kill "$pid" 2>/dev/null; echo; ok "Tunnel closed"; exit 0' INT TERM
  for ((i = 0; i < 40; i++)); do
    kill -0 "$pid" 2>/dev/null || die "couldn't open the SSH tunnel to $IP"
    curl -fs --max-time 2 "http://localhost:$port/api/health" >/dev/null 2>&1 && { up=1; break; }
    sleep 0.5
  done
  [[ $up -eq 1 ]] || { kill "$pid" 2>/dev/null; die "the tunnel opened but the office didn't answer — check: deploy/aws.sh logs$NAME_FLAG"; }
  ok "Your office: http://localhost:$port$path (Ctrl-C closes the SSH tunnel to $IP)"
  open_url "http://localhost:$port$path"
  wait "$pid" || true; trap - INT TERM
  warn "The tunnel dropped — reopen it with: deploy/aws.sh open$NAME_FLAG"
}

github_https() {
  local v="${1%.git}"; v="${v#git@github.com:}"; v="${v#https://github.com/}"; v="${v#ssh://git@github.com/}"
  [[ "$v" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || return 1; echo "https://github.com/$v"
}

cmd_up() {
  preflight; need ssh-keygen
  [[ -n "$APP_REPO" ]] || APP_REPO=$(github_https "$(git -C "$SCRIPT_DIR/.." remote get-url origin 2>/dev/null || true)" || echo "https://github.com/nikships/droid-office")
  local project_repo=""
  [[ -n "$PROJECT" ]] && { project_repo=$(github_https "$PROJECT") || die "--project must be a GitHub repo (owner/name or URL), got: $PROJECT"; }
  local gh_token="$GH_TOKEN_ARG"
  [[ -z "$gh_token" && $NO_GH_TOKEN -eq 0 ]] && command -v gh >/dev/null 2>&1 && gh_token=$(gh auth token 2>/dev/null || true)
  [[ $NO_GH_TOKEN -eq 1 ]] && gh_token=""

  local my; my=$(my_ip) || die "couldn't detect your public IP"
  local cidrs=("$my/32") a
  for a in "${EXTRA_ALLOW[@]+"${EXTRA_ALLOW[@]}"}"; do cidrs+=("$(to_cidr "$a")"); done

  say "Droid Office \"$NAME\" in $AWS_REGION (account $ACCOUNT): $INSTANCE_TYPE, ${DISK_GB} GiB, $APP_REPO @ $APP_REF, SSH from ${cidrs[*]}"
  mkdir -p "$STATE_DIR" && chmod 700 "$STATE_DIR"

  if [[ ! -f "$KEY_FILE" ]]; then
    if aws ec2 describe-key-pairs --key-names "$RESOURCE" >/dev/null 2>&1; then
      [[ -n "$(find_instance)" ]] && die "key pair $RESOURCE exists in AWS but its private key isn't here ($KEY_FILE)"
      aws ec2 delete-key-pair --key-name "$RESOURCE" >/dev/null
    fi
    ssh-keygen -q -t ed25519 -N '' -C "$RESOURCE" -f "$KEY_FILE"
  fi
  if ! aws ec2 describe-key-pairs --key-names "$RESOURCE" >/dev/null 2>&1; then
    aws ec2 import-key-pair --key-name "$RESOURCE" --public-key-material "fileb://$KEY_FILE.pub" --tag-specifications "ResourceType=key-pair,Tags=[{Key=droid-office,Value=$NAME}]" >/dev/null
    ok "SSH key pair $RESOURCE"
  fi

  local vpc sg c
  vpc=$(aws_ ec2 describe-vpcs --filters Name=isDefault,Values=true --query 'Vpcs[0].VpcId')
  [[ -n "$vpc" ]] || die "no default VPC in $AWS_REGION (create one with: aws ec2 create-default-vpc)"
  sg=$(find_sg)
  if [[ -z "$sg" ]]; then
    sg=$(aws_ ec2 create-security-group --group-name "$RESOURCE" --vpc-id "$vpc" --description "Droid Office $NAME - SSH from allowed IPs only" --tag-specifications "ResourceType=security-group,Tags=[{Key=droid-office,Value=$NAME},{Key=Name,Value=$RESOURCE}]" --query GroupId)
    ok "Security group $sg"
  fi
  for c in "${cidrs[@]}"; do allow_cidr "$sg" "$c"; done
  for c in $(allowed_cidrs "$sg" 443); do revoke_cidr "$sg" "$c" 443; done
  ok "SSH allowed from ${cidrs[*]}"

  INSTANCE_ID=$(find_instance)
  if [[ -z "$INSTANCE_ID" ]]; then
    local arch ami
    arch=$(type_arch "$INSTANCE_TYPE") || die "unknown instance type $INSTANCE_TYPE"
    [[ "$arch" == "x86_64" ]] && arch="amd64"
    ami=$(aws_ ssm get-parameter --name "/aws/service/canonical/ubuntu/server/24.04/stable/current/$arch/hvm/ebs-gp3/ami-id" --query Parameter.Value)
    say "Launching $INSTANCE_TYPE ($ami)"
    INSTANCE_ID=$(aws_ ec2 run-instances --image-id "$ami" --instance-type "$INSTANCE_TYPE" --key-name "$RESOURCE" --security-group-ids "$sg" \
      --block-device-mappings "DeviceName=/dev/sda1,Ebs={VolumeSize=$DISK_GB,VolumeType=gp3,DeleteOnTermination=true}" --metadata-options "HttpTokens=required,HttpEndpoint=enabled" \
      --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=$RESOURCE},{Key=droid-office,Value=$NAME}]" "ResourceType=volume,Tags=[{Key=Name,Value=$RESOURCE},{Key=droid-office,Value=$NAME}]" --query 'Instances[0].InstanceId')
  elif [[ $INSTANCE_TYPE_SET -eq 1 && "$(instance_field "$INSTANCE_ID" InstanceType)" != "$INSTANCE_TYPE" ]]; then resize_instance "$INSTANCE_ID" "$INSTANCE_TYPE"
  elif [[ "$(instance_field "$INSTANCE_ID" State.Name)" =~ ^(stopped|stopping)$ ]]; then start_instance "$INSTANCE_ID"
  else say "Reusing $INSTANCE_ID ($(instance_field "$INSTANCE_ID" InstanceType))"; fi
  aws ec2 wait instance-running --instance-ids "$INSTANCE_ID"
  ensure_eip "$INSTANCE_ID"; ok "Instance $INSTANCE_ID is running at $IP"

  say "Waiting for SSH"
  local i; for ((i = 0; i < 60; i++)); do remote true 2>/dev/null && break; sleep 5; done
  remote true || die "SSH never came up on $IP"

  say "Provisioning (Node, git, gh, Droid CLI, droid-office)"
  {
    printf 'export APP_REPO=%q APP_REF=%q PROJECT_REPO=%q GH_TOKEN=%q FACTORY_API_KEY=%q GIT_NAME=%q GIT_EMAIL=%q\n' \
      "$APP_REPO" "$APP_REF" "$project_repo" "$gh_token" "$FACTORY_KEY" "$(git config user.name 2>/dev/null || true)" "$(git config user.email 2>/dev/null || true)"
    cat "$SCRIPT_DIR/provision.sh"
  } | remote 'bash -s' || die "provisioning failed (re-run \"deploy/aws.sh up\" to retry)"

  say "Waiting for the office to answer"
  wait_healthy || die "the office didn't come up — check: deploy/aws.sh logs"
  ok "Your office is running on $IP (open: deploy/aws.sh open$NAME_FLAG | pause/resume | destroy)"
  [[ $NO_OPEN -eq 1 ]] || tunnel /
}

cmd_status() {
  preflight; INSTANCE_ID=$(find_instance)
  [[ -n "$INSTANCE_ID" ]] || { echo "No office named \"$NAME\" in $AWS_REGION."; return; }
  local sg state; sg=$(find_sg); state=$(instance_field "$INSTANCE_ID" State.Name); IP=$(instance_field "$INSTANCE_ID" PublicIpAddress)
  echo "office:    $NAME ($AWS_REGION)  |  $INSTANCE_ID $(instance_field "$INSTANCE_ID" InstanceType) $state  |  ${IP:-none}"
  if [[ "$state" =~ ^(stopped|stopping)$ ]]; then echo "status:    paused (deploy/aws.sh resume$NAME_FLAG)"
  elif [[ -n "$IP" && -f "$KEY_FILE" ]] && remote "curl -fs --max-time 4 http://127.0.0.1:$OFFICE_PORT/api/health" >/dev/null 2>&1; then echo "status:    up"
  else echo "status:    not answering"; fi
  echo "ssh from:  $(allowed_cidrs "$sg" | tr '\n' ' ')"
}

cmd_acl() {
  local op="$1"; preflight; [[ ${#POSITIONAL[@]} -gt 0 ]] || die "usage: deploy/aws.sh $op <ip|cidr|me> [...]"
  local sg c; sg=$(find_sg); [[ -n "$sg" ]] || die "no office named \"$NAME\""
  for c in "${POSITIONAL[@]}"; do c=$(to_cidr "$c"); "${op}_cidr" "$sg" "$c"; ok "${op^}d $c"; done
}

cmd_resize() {
  preflight; [[ ${#POSITIONAL[@]} -eq 1 ]] || die "usage: deploy/aws.sh resize <instance-type>"
  INSTANCE_ID=$(find_instance); [[ -n "$INSTANCE_ID" ]] || die "no office named \"$NAME\" in $AWS_REGION"
  resize_instance "$INSTANCE_ID" "${POSITIONAL[0]}"; ensure_eip "$INSTANCE_ID"
  say "Waiting for the office to answer"; wait_healthy || die "the office didn't come back — check: deploy/aws.sh logs"
  ok "Your office is back — open it with: deploy/aws.sh open$NAME_FLAG"
}

cmd_pause() {
  preflight; INSTANCE_ID=$(find_instance); [[ -n "$INSTANCE_ID" ]] || die "no office named \"$NAME\" in $AWS_REGION"
  local state; state=$(instance_field "$INSTANCE_ID" State.Name)
  if [[ "$state" != "stopped" ]]; then
    say "Pausing office \"$NAME\" ($INSTANCE_ID). Running workers stop and come back asleep when resumed."
    confirm "Continue? [y/N]" "^[Yy]"
    [[ "$state" == "pending" ]] && aws ec2 wait instance-running --instance-ids "$INSTANCE_ID"
    [[ "$state" != "stopping" ]] && aws ec2 stop-instances --instance-ids "$INSTANCE_ID" >/dev/null
    say "Stopping"; aws ec2 wait instance-stopped --instance-ids "$INSTANCE_ID"
  fi
  ok "Paused (resume with: deploy/aws.sh resume$NAME_FLAG)"
}

cmd_resume() {
  preflight; INSTANCE_ID=$(find_instance); [[ -n "$INSTANCE_ID" ]] || die "no office named \"$NAME\" in $AWS_REGION"
  start_instance "$INSTANCE_ID"; aws ec2 wait instance-running --instance-ids "$INSTANCE_ID"; ensure_eip "$INSTANCE_ID"
  say "Waiting for the office to answer"; wait_healthy || die "the office didn't come back — check: deploy/aws.sh logs$NAME_FLAG"
  ok "Your office is back"; [[ $NO_OPEN -eq 1 ]] || tunnel /
}

cmd_update() {
  preflight; require_instance; say "Updating droid-office on $IP"
  remote 'set -e
    ref=$(git -C /opt/droid-office rev-parse --abbrev-ref HEAD)
    git -C /opt/droid-office fetch --depth 1 origin "$ref" -q && git -C /opt/droid-office reset --hard FETCH_HEAD -q
    echo "   at $(git -C /opt/droid-office log -1 --format="%h %s")"
    (cd /opt/droid-office && npm install --no-audit --no-fund --loglevel=error >/dev/null)
    if [ "$(systemctl show --property=KillMode --value droid-office)" != process ]; then
      sudo mkdir -p /etc/systemd/system/droid-office.service.d
      printf "[Service]\nKillMode=process\n" | sudo tee /etc/systemd/system/droid-office.service.d/keep-workers.conf >/dev/null
      sudo systemctl daemon-reload
    fi
    sudo systemctl restart droid-office' || die "update failed"
  wait_healthy || die "the office didn't come back — check: deploy/aws.sh logs"
  ok "Updated and restarted"
}

cmd_down() {
  preflight; local inst sg eip_alloc alloc assoc eip i
  inst=$(find_instance); sg=$(find_sg); read -r alloc assoc eip <<<"$(find_eip)"; eip_alloc="$alloc"
  if [[ -z "$inst" && -z "$sg" && ( -z "$eip_alloc" || "$eip_alloc" == "None" ) ]] && ! aws ec2 describe-key-pairs --key-names "$RESOURCE" >/dev/null 2>&1; then
    echo "Nothing to delete for \"$NAME\" in $AWS_REGION."; rm -rf "$STATE_DIR"; return
  fi
  say "Permanently deletes office \"$NAME\" in $AWS_REGION: ${inst:-no instance}${sg:+, $sg}, Elastic IP, key pair $RESOURCE."
  confirm "Type the office name ($NAME) to confirm:" "^${NAME}$"
  if [[ -n "$inst" ]]; then
    aws ec2 terminate-instances --instance-ids "$inst" >/dev/null; say "Terminating $inst"
    aws ec2 wait instance-terminated --instance-ids "$inst"; ok "Instance terminated"
  fi
  if [[ -n "$sg" ]]; then
    for ((i = 0; i < 30; i++)); do aws ec2 delete-security-group --group-id "$sg" >/dev/null 2>&1 && break; sleep 5; done
    aws ec2 describe-security-groups --group-ids "$sg" >/dev/null 2>&1 && die "couldn't delete $sg yet — run destroy again in a minute"
    ok "Security group deleted"
  fi
  [[ -n "$alloc" && "$alloc" != "None" ]] && { aws ec2 release-address --allocation-id "$alloc" >/dev/null; ok "Elastic IP $eip released"; }
  aws ec2 delete-key-pair --key-name "$RESOURCE" >/dev/null 2>&1 || true; rm -rf "$STATE_DIR"; ok "All gone"
}

case "$CMD" in
  up) cmd_up ;;
  open) preflight; require_instance; wait_healthy || die "the office isn't answering — check: deploy/aws.sh logs$NAME_FLAG"; tunnel / ;;
  status) cmd_status ;;
  allow|revoke) cmd_acl "$CMD" ;;
  ssh) preflight; require_instance; exec ssh $(ssh_opts) -t "$SSH_USER@$IP" "${POSITIONAL[@]+"${POSITIONAL[@]}"}" ;;
  logs) preflight; require_instance; exec ssh $(ssh_opts) -t "$SSH_USER@$IP" 'sudo journalctl -u droid-office -n 100 -f' ;;
  resize) cmd_resize ;;
  pause) cmd_pause ;;
  resume) cmd_resume ;;
  update) cmd_update ;;
  destroy|down) cmd_down ;;
  help|-h|--help) usage ;;
  *) die "unknown command \"$CMD\" (see: deploy/aws.sh help)" ;;
esac
