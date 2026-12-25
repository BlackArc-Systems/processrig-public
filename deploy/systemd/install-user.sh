#!/usr/bin/env bash
set -euo pipefail

if [[ $# -gt 1 || ( $# -eq 1 && $1 != --tailscale ) ]]; then
  echo "Usage: $0 [--tailscale]" >&2
  exit 2
fi

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)"
node_path="$(type -P node)"
"$node_path" -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major < 22 || (major === 22 && minor < 13)) { console.error("ProcessRig needs Node.js 22.13 or newer."); process.exit(1) }'
if [[ ! -f "$root/apps/web/dist/index.html" ]]; then
  echo "Run npm ci and npm run build in $root first." >&2
  exit 1
fi

quote_unit_path() {
  local path=$1
  path=${path//\\/\\\\}
  path=${path//\"/\\\"}
  path=${path//%/%%}
  printf '"%s"' "$path"
}

unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
staging_dir="$(mktemp -d)"
trap 'rm -r -- "$staging_dir"' EXIT
root_setting=${root//%/%%}
node_setting="$(quote_unit_path "$node_path")"
cat > "$staging_dir/processrig.service" <<UNIT
[Unit]
Description=ProcessRig control plane

[Service]
Type=exec
WorkingDirectory=$root_setting
ExecStart=:$node_setting --env-file-if-exists=.env apps/server/src/index.mjs
Restart=on-failure
RestartSec=3s
TimeoutStopSec=30s
UMask=0077

[Install]
WantedBy=default.target
UNIT

units=(processrig.service)
if [[ ${1:-} == --tailscale ]]; then
  cat > "$staging_dir/processrig-tailnet.service" <<UNIT
[Unit]
Description=ProcessRig Tailscale gateway
Wants=processrig.service
After=processrig.service

[Service]
Type=exec
WorkingDirectory=$root_setting
EnvironmentFile=-%h/.config/processrig/tailnet.env
ExecStart=:$node_setting deploy/systemd/tailnet-gateway.mjs
Restart=on-failure
RestartSec=3s
TimeoutStopSec=15s
UMask=0077

[Install]
WantedBy=default.target
UNIT
  units+=(processrig-tailnet.service)
fi

systemd-analyze --user verify "${units[@]/#/$staging_dir/}"
mkdir -p -- "$unit_dir"
install -m 0644 -- "${units[@]/#/$staging_dir/}" "$unit_dir/"
systemctl --user daemon-reload
systemctl --user enable --now "${units[@]}"
