#!/bin/bash
# A batch of runs, a few at a time: each line of <jobs> is `<tag> <question file> [run.sh flags…]` (`jobs.py` writes
# them).
#
#   bench/browsecomp/batch.sh <runs dir> <node dir> <index dir> <jobs file> [parallel, default 4]
#
# A run with an `end.json` ended (a failure is a result) and is not run again; one without was cut off and is run
# again from the start, unless its box is still running (a batch started twice leaves the first one's runs be). So
# after a restart or a reboot the same command goes on where the batch was. Each run's console, a line per model
# call, goes to <runs dir>/<tag>.log; this prints a line when each starts and ends.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
if [ "${1:-}" = --one ]; then
	runs="$2" node="$3" index="$4"
	read -r -a job <<<"$5"
	tag="${job[0]}"
	echo "$(date +%H:%M:%S) start $tag"
	"$here/run.sh" "$runs" "$tag" "$node" "$index" "${job[@]:1}" >"$runs/$tag.log" 2>&1 || true
	echo "$(date +%H:%M:%S) ended $tag: $(grep '^ended:' "$runs/$tag.log" | tail -1 || tail -1 "$runs/$tag.log")"
	exit 0
fi
usage="usage: batch.sh <runs dir> <node dir> <index dir> <jobs file> [parallel]"
runs="${1:?$usage}"
node="${2:?$usage}"
index="${3:?$usage}"
jobs="${4:?$usage}"
parallel="${5:-4}"
mkdir -p "$runs"
runs="$(cd "$runs" && pwd)"
running="$(docker ps --format '{{.Names}}' | grep '^bcp-' || true)"
grep -v '^[[:space:]]*\(#\|$\)' "$jobs" | while read -r tag rest; do
	[ -e "$runs/$tag/end.json" ] && continue
	grep -qx "bcp-$(basename "$runs")-$tag" <<<"$running" && continue
	printf '%s\0' "$tag $rest"
done | xargs -0 -n 1 -P "$parallel" "$0" --one "$runs" "$node" "$index"
echo "$(date +%H:%M:%S) batch done: $(find "$runs" -maxdepth 2 -name end.json | wc -l | tr -d ' ') runs ended in $runs"
