#!/bin/bash
# Cache the pinned node runtime the offline install needs. One-time, needs network.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"; mkdir -p "$here/.cache"
out="$here/.cache/node-linux-arm64.tar.gz"
[ -f "$out" ] && { echo "already cached"; exit 0; }
curl -fsSL -o "$out" https://nodejs.org/dist/v22.13.0/node-v22.13.0-linux-arm64.tar.gz
echo "cached $(du -h "$out" | cut -f1)"
