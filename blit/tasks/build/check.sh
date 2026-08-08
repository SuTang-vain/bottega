#!/bin/bash
cd "$1" || exit 1
out=$(python3 test_slug.py 2>&1) || { echo "test failed: $(echo "$out" | tail -1)"; exit 1; }
