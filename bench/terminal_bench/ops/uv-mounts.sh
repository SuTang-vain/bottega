#!/bin/bash
# The graders' uv, uvx and Python, built once on the host for grader-cache.yaml to mount.
# A 2.1 grader curls uv's installer (GitHub, refused) and asks uv for a Python (GitHub
# again); with these on its path both failures are harmless. Under $HOME, not /tmp: a
# reboot emptied /tmp and the next run's graders would have been offline again.
#
#   ops/uv-mounts.sh            # bench.py finds the result at HARBOR_UV_ROOT (default ~/harbor-uv)
set -e
export PATH=$HOME/.local/bin:$PATH
UV_VERSION=${UV_VERSION:-0.9.5}
ROOT=${HARBOR_UV_ROOT:-$HOME/harbor-uv}
mkdir -p "$ROOT/bin" "$ROOT/python" "$ROOT/cache"
# The tasks do not agree on an architecture, so both binaries and a shim that picks.
for arch in x86_64 aarch64; do
  [ -x "$ROOT/bin/$arch/uv" ] && continue
  mkdir -p "$ROOT/bin/$arch"
  curl -sSL "https://github.com/astral-sh/uv/releases/download/$UV_VERSION/uv-$arch-unknown-linux-gnu.tar.gz" \
    | tar -xz -C "$ROOT/bin/$arch" --strip-components=1
done
for tool in uv uvx; do
  printf '#!/bin/sh\nexec "$(dirname "$0")/$(uname -m)/%s" "$@"\n' "$tool" > "$ROOT/bin/$tool"
  chmod 755 "$ROOT/bin/$tool"
done
# What test.sh sources after the installer it could not run: the installer's own env file.
printf '#!/bin/sh\ncase ":${PATH}:" in *:"$HOME/.local/bin":*) ;; *) export PATH="$HOME/.local/bin:$PATH" ;; esac\n' > "$ROOT/bin/env"
chmod 644 "$ROOT/bin/env"
# The managed Python `uvx -p 3.13` asks for, fetched here where GitHub is reachable — by the
# same uv the graders run, because a newer uv on the host writes a layout the older one does
# not read, and then every grader asks GitHub for a Python and is refused (2026-09-19, 4 trials).
# Every version a 2.1 grader names: 3.13 for most, 3.11 for train-fasttext (2026-09-19).
GRADER_UV="$ROOT/bin/$(uname -m)/uv"
for v in 3.11 3.12 3.13; do
  if ! UV_PYTHON_INSTALL_DIR="$ROOT/python" "$GRADER_UV" python list --only-installed 2>/dev/null | grep -q "cpython-$v"; then
    UV_PYTHON_INSTALL_DIR="$ROOT/python" "$GRADER_UV" python install "$v" >/dev/null 2>&1 || true
  fi
done
# The graders write .pyc files into the Python as root; they are theirs to keep.
chmod -R a+rX "$ROOT/bin" "$ROOT/python" 2>/dev/null || true
# The cache fills with root-owned files from the graders; they are theirs to keep.
chmod -R a+rwX "$ROOT/cache" 2>/dev/null || true
echo "graders' uv $("$GRADER_UV" --version | cut -d" " -f2) and $(ls "$ROOT/python" | head -1) under $ROOT"
