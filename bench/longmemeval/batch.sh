#!/bin/bash
# A batch of runs, a few at a time: each line of <jobs> is `<tag> <question file> [run.sh flags…]`.
#
#   bench/longmemeval/batch.sh <runs dir> <node dir> <jobs file> [parallel, default 8]
#
# A run with an `end.json` ended (a failure is a result) and is not run again;
# one without was cut off and is run again from the start. So after a restart
# the same command goes on where the batch was. Each run's console goes to
# <runs dir>/<tag>.log.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
if [ "${1:-}" = --one ]; then
	runs="$2" node="$3"
	read -r -a job <<<"$4"
	tag="${job[0]}"
	echo "$(date +%H:%M:%S) start $tag"
	"$here/run.sh" "$runs" "$tag" "$node" "${job[@]:1}" >"$runs/$tag.log" 2>&1 || true
	echo "$(date +%H:%M:%S) ended $tag: $(tail -1 "$runs/$tag.log")"
	exit 0
fi
runs="${1:?usage: batch.sh <runs dir> <node dir> <jobs file> [parallel]}"
node="${2:?}"
jobs="${3:?}"
parallel="${4:-8}"
mkdir -p "$runs"
runs="$(cd "$runs" && pwd)"
grep -v '^[[:space:]]*\(#\|$\)' "$jobs" | while read -r tag rest; do
	[ -e "$runs/$tag/end.json" ] && continue
	printf '%s\0' "$tag $rest"
done | xargs -0 -n 1 -P "$parallel" "$0" --one "$runs" "$node"
