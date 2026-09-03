#!/bin/bash
cd "$1" || exit 1
v=$(cat VERSION | tr -d '[:space:]')
for f in setup.py package.json docs/install.md; do
  grep -q "$v" "$f" || { echo "$f still not $v"; exit 1; }
done
! grep -rqE "2\.(2\.0|3\.[01])" setup.py package.json docs/install.md || { echo "a stale version remains"; exit 1; }
