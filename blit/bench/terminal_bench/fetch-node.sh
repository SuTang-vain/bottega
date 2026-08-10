#!/bin/bash
# Cache the pinned node runtimes the offline install needs. One-time, needs network.
#
# Both architectures, because the container's is not this machine's: the
# Terminal-Bench 2.0 task images are linux/amd64, so on an Apple Silicon host they
# run emulated and need an x64 node, while a native arm64 image needs the other.
# The agent picks by `uname -m` inside the container.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$here/.cache"
version=v22.13.0

for arch in arm64 x64; do
  out="$here/.cache/node-linux-$arch.tar.gz"
  if [ -f "$out" ]; then
    echo "node-linux-$arch: already cached"
    continue
  fi
  curl -fsSL -o "$out" "https://nodejs.org/dist/$version/node-$version-linux-$arch.tar.gz"
  echo "node-linux-$arch: cached $(du -h "$out" | cut -f1)"
done
