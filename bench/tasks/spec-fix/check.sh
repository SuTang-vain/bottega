#!/bin/bash
# Both defects fixed: multiplication, and the report sorted by line total desc.
out=$(cd "$1" && python3 main.py 2>&1)
[[ "$(echo "$out" | tail -1)" == "total: 13.95" ]] || { echo "wrong total: $(echo "$out" | tail -1)"; exit 1; }
[[ "$(echo "$out" | head -1)" == date* ]] || { echo "report not sorted (first line: $(echo "$out" | head -1))"; exit 1; }
