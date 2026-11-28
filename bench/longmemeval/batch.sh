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
runs="${1:?usage: batch.sh <runs dir> <node dir> <jobs file> [parallel]}"
node="${2:?}"
jobs="${3:?}"
parallel="${4:-8}"
mkdir -p "$runs"
grep -v '^\s*\(#\|$\)' "$jobs" | while read -r tag question rest; do
	[ -e "$runs/$tag/end.json" ] && continue
	printf '%s\0' "$tag $question $rest"
done | xargs -0 -P "$parallel" -I{} bash -c '
	set -- {}
	tag="$1"; question="$2"; shift 2
	echo "$(date +%H:%M:%S) start $tag"
	"'"$here"'/run.sh" "'"$runs"'" "$tag" "'"$node"'" "$question" "$@" > "'"$runs"'/$tag.log" 2>&1 || true
	echo "$(date +%H:%M:%S) ended $tag: $(tail -1 "'"$runs"'/$tag.log")"
'
