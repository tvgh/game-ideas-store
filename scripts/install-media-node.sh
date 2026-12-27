#!/bin/bash
# Linux, run as root. Keep this directory local and root-owned.
set -euo pipefail
cd /opt/gameidea-media
export PATH="$PWD/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin"
id gameidea-media >/dev/null
for binary in node ffmpeg ffprobe cwebp curl flock; do command -v "$binary" >/dev/null; done
node -e 'if (process.versions.node.split(".")[0] !== "24") process.exit(1)'
node --check scripts/media-node.mjs
interval=$(node --input-type=module -e 'import {mediaPool} from "./web/src/lib/media-limits.ts"; console.log(mediaPool.nodeIntervalSeconds)')
root=$(node --input-type=module -e 'import {mediaPool} from "./web/src/lib/media-limits.ts"; console.log(mediaPool.linuxRoot)')
[[ "$root" =~ ^/[a-zA-Z0-9_/-]+$ ]]
[[ "$interval" =~ ^[1-9][0-9]*$ ]]
[[ "${1:-}" == --enable || "${1:-}" == --check ]] || exit 2
test -d "$root/archive"
runuser -u gameidea-media -- test -w "$root/queue"
if [[ "$1" == --check ]]; then exit 0; fi
cat >/etc/systemd/system/gameidea-media.service <<UNIT
[Unit]
Description=Gameidea NAS video processor
After=network-online.target
RequiresMountsFor=$root

[Service]
Type=oneshot
User=gameidea-media
WorkingDirectory=/opt/gameidea-media
Environment=PATH=$PATH
StateDirectory=gameidea-media
ExecStart=/usr/bin/flock -n -E 0 /var/lib/gameidea-media/encoding.lock /opt/gameidea-media/bin/node scripts/media-node.mjs --once
Nice=12
IOSchedulingClass=best-effort
IOSchedulingPriority=7
TimeoutStartSec=infinity
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=$root/queue
UMask=0007
UNIT
cat >/etc/systemd/system/gameidea-media.timer <<UNIT
[Unit]
Description=Periodically claim Gameidea media jobs

[Timer]
OnActiveSec=10s
OnUnitInactiveSec=${interval}s
AccuracySec=10s

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable gameidea-media.timer
systemctl restart gameidea-media.timer
