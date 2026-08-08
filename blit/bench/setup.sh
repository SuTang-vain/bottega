#!/bin/bash
# Fetch the Aider polyglot benchmark. Not vendored: it is someone else's corpus,
# and a shallow clone is cheap.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
data="$here/.data"
mkdir -p "$data"
if [ -d "$data/python" ]; then
  echo "already present at $data"
  exit 0
fi
tmp="$(mktemp -d)"
git clone --depth 1 -q https://github.com/Aider-AI/polyglot-benchmark.git "$tmp"
cp -R "$tmp/python" "$data/python"
rm -rf "$tmp"
echo "fetched $(ls "$data/python/exercises/practice" | wc -l | tr -d ' ') python exercises into $data"
