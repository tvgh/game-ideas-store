#!/bin/bash
# Run from a staged copy or the installed tree. Never source a credentials file.
set -euo pipefail
umask 077
action="${1:-}"
[[ "$action" == --check || "$action" == --apply || "$action" == --enable ]] || {
  echo "Use --check or --apply" >&2
  exit 2
}
cd "$(dirname "$0")/.."
stage="$PWD"
root="$HOME/.local/share/ke-wan-ji-media"
agents="$HOME/Library/LaunchAgents"
domain="gui/$(id -u)"
labels=(net.gameidea.media.discover net.gameidea.media)
interval=60
files=(scripts/media-node.mjs scripts/media-queue.mjs scripts/media-convert.mjs
       scripts/media-sync.mjs scripts/media-discover.mjs scripts/media-state.mjs
       scripts/install-media.sh web/src/lib/media.ts web/src/lib/media-limits.ts)
node="$(command -v node)"
"$node" -e 'if (process.versions.node.split(".")[0] !== "24") process.exit(1)'
for binary in ffmpeg ffprobe cwebp curl plutil launchctl; do command -v "$binary" >/dev/null; done
for file in "${files[@]}"; do
  test -s "$file"
  if [[ "$file" == *.mjs ]]; then "$node" --check "$file"; fi
done
"$node" --disable-warning=ExperimentalWarning --input-type=module -e '
  import { storageClient } from "./scripts/media-sync.mjs";
  await storageClient();
'
"$node" --disable-warning=ExperimentalWarning scripts/media-discover.mjs --check

tmp=$(mktemp -d "${TMPDIR:-/tmp}/media-install.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
make_plist() {
  local label="$1" script="$2" arg="$3" log="$4"
  cat > "$tmp/$label.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array>
    <string>$node</string><string>--disable-warning=ExperimentalWarning</string>
    <string>$root/scripts/$script</string><string>$arg</string>
  </array>
  <key>WorkingDirectory</key><string>$root</string>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>$interval</integer>
  <key>ProcessType</key><string>Background</string>
  <key>Nice</key><integer>10</integer>
  <key>StandardOutPath</key><string>$root/$log</string>
  <key>StandardErrorPath</key><string>$root/$log</string>
</dict></plist>
PLIST
  plutil -lint "$tmp/$label.plist"
}
make_plist "${labels[0]}" media-discover.mjs --once discovery.log
make_plist "${labels[1]}" media-sync.mjs --sync sync.log
if [[ "$action" == --check ]]; then exit 0; fi

require_idle() {
  local status
  status=$(launchctl print "$domain/$1") || return 1
  grep -q 'state = not running' <<<"$status" || { echo "$1 busy" >&2; exit 1; }
}
for label in "${labels[@]}"; do
  if launchctl print "$domain/$label" >/dev/null 2>&1; then
    require_idle "$label"
    test -f "$agents/$label.plist"
    touch "$tmp/$label.loaded"
  fi
done

backupBase=/Users/Shared/nas/bak/download/backup-bycodex
test -d "$backupBase"
backup=$(mktemp -d "$backupBase/gameidea-media-macmini-XXXXXXXX")
echo "Backup $backup"
mkdir -p "$agents" "$root/scripts" "$root/web/src/lib" "$backup/scripts" "$backup/web/src/lib"
backup_file() {
  if [[ -f "$1" ]]; then
    test ! -L "$1"
    install -m 600 "$1" "$backup/$2"
  fi
}
for file in "${files[@]}"; do backup_file "$root/$file" "$file"; done
for label in "${labels[@]}"; do backup_file "$agents/$label.plist" "$label.plist"; done

bootstrap() {
  local delay
  for delay in 1 2 4 8; do
    if launchctl bootstrap "$domain" "$agents/$1.plist"; then return 0; fi
    if [[ "$delay" != 8 ]]; then sleep "$delay"; fi
  done
  return 1
}

restore_file() {
  if [[ -f "$backup/$2" ]]; then
    install -m "$3" "$backup/$2" "$1.new" && mv -f "$1.new" "$1"
  else
    rm -f "$1"
  fi
}

rollback() {
  local code=$? label file
  trap - EXIT
  set +e
  echo "Install failed, restoring from $backup" >&2
  for label in "${labels[@]}"; do
    if [[ -f "$tmp/$label.started" ]]; then launchctl bootout "$domain/$label"; fi
  done
  # A bootstrapped scanner may already have progressed. Never restore stale state.
  if [[ -f "$tmp/replacing" ]]; then
    for file in "${files[@]}"; do restore_file "$root/$file" "$file" 644; done
    for label in "${labels[@]}"; do restore_file "$agents/$label.plist" "$label.plist" 600; done
  fi
  for label in "${labels[@]}"; do
    if [[ -f "$tmp/$label.stopped" ]]; then bootstrap "$label" || echo "Restore $label manually" >&2; fi
  done
  rm -rf "$tmp"
  exit "$code"
}

trap rollback EXIT
for label in "${labels[@]}"; do
  if [[ -f "$tmp/$label.loaded" ]]; then
    require_idle "$label"
    launchctl bootout "$domain/$label"
    touch "$tmp/$label.stopped"
  fi
done
for file in state.json discovery.json; do backup_file "$root/$file" "$file"; done
touch "$tmp/replacing"
if [[ "$stage" != "$root" ]]; then
  for file in "${files[@]}"; do
    install -m 644 "$stage/$file" "$root/$file.new"
    mv -f "$root/$file.new" "$root/$file"
  done
fi
for label in "${labels[@]}"; do
  install -m 600 "$tmp/$label.plist" "$agents/$label.plist.new"
  mv -f "$agents/$label.plist.new" "$agents/$label.plist"
done
for label in "${labels[@]}"; do
  bootstrap "$label"
  touch "$tmp/$label.started"
done
trap 'rm -rf "$tmp"' EXIT
echo 'Both LaunchAgents installed.'
