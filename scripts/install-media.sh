#!/bin/bash
# Run on the Mac mini from the staged project root, after the R2 pilot passes.
set -euo pipefail
umask 077
root="$HOME/.local/share/ke-wan-ji-media"
label=net.gameidea.media
plist="$HOME/Library/LaunchAgents/$label.plist"
domain="gui/$(id -u)"
cd "$root"
node="$(command -v node)"
"$node" -e 'if (Number(process.versions.node.split(".")[0]) !== 24) process.exit(1)'
for binary in ffmpeg ffprobe cwebp; do command -v "$binary" >/dev/null; done
test -f scripts/media-sync.mjs
test -f scripts/media-convert.mjs
test -f scripts/media-queue.mjs
test -f scripts/media-node.mjs
test -f web/src/lib/media.ts
test -f web/src/lib/media-limits.ts
interval="$("$node" --input-type=module -e 'import {mediaPool} from "./web/src/lib/media-limits.ts"; console.log(mediaPool.macIntervalSeconds)')"
[[ "$interval" =~ ^[1-9][0-9]*$ ]]
mkdir -p "$HOME/Library/LaunchAgents"
tmp="$(mktemp "$root/job.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
cat > "$tmp" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array>
    <string>$node</string><string>--disable-warning=ExperimentalWarning</string>
    <string>$root/scripts/media-sync.mjs</string><string>--sync</string>
  </array>
  <key>WorkingDirectory</key><string>$root</string>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>$interval</integer>
  <key>ProcessType</key><string>Background</string>
  <key>Nice</key><integer>10</integer>
  <key>StandardOutPath</key><string>$root/sync.log</string>
  <key>StandardErrorPath</key><string>$root/errors.log</string>
</dict></plist>
PLIST
plutil -lint "$tmp"
if [[ "${1:-}" == "--check" ]]; then exit 0; fi
if [[ "${1:-}" != "--enable" ]]; then echo "Use --check or --enable" >&2; exit 2; fi
test -s "$HOME/.config/ke-wan-ji/media-upload.env"
if launchctl print "$domain/$label" >/dev/null 2>&1; then
  launchctl bootout "$domain/$label"
fi
mv "$tmp" "$plist"
# bootout may return before launchd finishes removing the prior instance.
for delay in 1 2 4 8; do
  if launchctl bootstrap "$domain" "$plist" 2>"$tmp"; then break; fi
  if [[ "$delay" == 8 ]]; then cat "$tmp" >&2; exit 1; fi
  sleep "$delay"
done
launchctl print "$domain/$label" | grep -E 'state =|run interval ='
