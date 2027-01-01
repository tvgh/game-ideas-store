#!/bin/bash
# From the project checkout. Only copy the explicit runtime allowlist.
set -euo pipefail
cd "$(dirname "$0")/.."
role="${1:-}" host="${2:-}" action="${3:---check}"
if [[ ! "$role" =~ ^(macmini|worker)$ || ! "$host" =~ ^[a-zA-Z0-9_][a-zA-Z0-9._@-]*$ ||
      ! "$action" =~ ^--(apply|check)$ ]]; then
  echo 'Usage: bash scripts/deploy-media-host.sh macmini|worker SSH_HOST [--check|--apply]' >&2
  exit 2
fi
files=(scripts/media-node.mjs scripts/media-queue.mjs scripts/media-convert.mjs
       web/src/lib/media.ts web/src/lib/media-limits.ts)
if [[ "$role" == macmini ]]; then
  files+=(scripts/media-sync.mjs scripts/media-discover.mjs scripts/media-state.mjs scripts/install-media.sh)
else
  files+=(scripts/install-media-node.sh)
fi
for file in "${files[@]}"; do
  if [[ "$file" == *.mjs ]]; then node --check "$file"; fi
done
stage=$(ssh "$host" 'umask 077; mktemp -d /tmp/gameidea-stage.XXXXXXXX')
[[ "$stage" =~ ^/tmp/gameidea-stage\.[a-zA-Z0-9]+$ ]]
trap 'ssh "$host" "cd $stage && find . -type f -delete && find . -depth -type d -empty ! -name . -delete && rmdir $stage"' EXIT
COPYFILE_DISABLE=1 tar -czf - "${files[@]}" | ssh "$host" "cd $stage && tar -xzf -"
shasum -a 256 "${files[@]}" | ssh "$host" "cd $stage && shasum -a 256 -c -"
ssh "$host" "bash -se -- $role $action $stage" <<'REMOTE'
set -euo pipefail
role=$1 action=$2 stage=$3
cd "$stage"
if [[ "$role" == macmini ]]; then
  root="$HOME/.local/share/ke-wan-ji-media"
  plist="$HOME/Library/LaunchAgents/net.gameidea.media.plist"
  export PATH="/opt/homebrew/bin:$PATH"
  if [[ -f "$plist" ]]; then
    export PATH="$(dirname "$(plutil -extract ProgramArguments.0 raw -o - "$plist")"):$PATH"
  fi
  installer=scripts/install-media.sh
else
  root=/opt/gameidea-media
  test "$(id -u)" = 0
  id gameidea-media >/dev/null
  export PATH="$root/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin"
  test -x "$root/bin/node"
  for exe in flock systemctl runuser; do command -v "$exe" >/dev/null; done
  installer=scripts/install-media-node.sh
fi
for exe in node curl ffprobe ffmpeg cwebp; do command -v "$exe" >/dev/null; done
node -e 'if (process.versions.node.split(".")[0]!=="24") process.exit(1)'
nas=$(node --input-type=module -e 'import {defaultRoot} from "./scripts/media-queue.mjs"; console.log(defaultRoot)')
test -d "$nas/archive"
echo "NAS $nas"
if [[ "$role" == worker ]]; then runuser -u gameidea-media -- test -w "$nas/queue"; fi
bash -n "$installer"
if [[ "$role" == macmini ]]; then
  # The staged installer owns both agents and the entire replacement transaction.
  exec bash "$installer" "$action"
fi
for file in scripts/*.mjs; do node --check "$file"; done
if [[ "$action" == --check ]]; then echo 'Preflight OK. No deployment.'; exit 0; fi
backupBase=/mnt/nas/bak/download/backup-bycodex
test -d "$backupBase"
backup=$(mktemp -d "$backupBase/gameidea-media-$role-XXXXXXXX")
echo "Backup $backup"
cd "$root"
install -d -o gameidea-media -g gameidea-media -m 750 /var/lib/gameidea-media
exec 9>>/var/lib/gameidea-media/encoding.lock
chown gameidea-media:gameidea-media /var/lib/gameidea-media/encoding.lock
flock -n 9 || { echo 'Worker busy. Retry after current job.' >&2; exit 1; }
for path in "$stage"/scripts/* "$stage"/web/src/lib/*; do
  file=${path#"$stage"/}
  mkdir -p "$(dirname "$file")" "$backup/$(dirname "$file")"
  if [[ -f "$file" ]]; then cp "$file" "$backup/$file"; fi
  install -m 644 "$path" "$file.new"
  mv "$file.new" "$file"
done
bash "$installer" --check
bash "$installer" --enable
REMOTE
