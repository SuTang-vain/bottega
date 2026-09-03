#!/bin/bash
cd "$1" || exit 1
! grep -rq "fmt_row" . || { echo "fmt_row still present: $(grep -rl fmt_row . | tr '\n' ' ')"; exit 1; }
for f in store.py report.py README.md; do grep -q "format_row" "$f" || { echo "$f not updated"; exit 1; }; done
python3 report.py >/dev/null 2>&1 || { echo "report.py no longer runs"; exit 1; }
