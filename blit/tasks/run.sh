#!/bin/bash
# Run the task set against one model and report pass/fail plus action mix.
#
#   tasks/run.sh <provider> <model> [steps] [tag]
#
# Each task gets a fresh sandbox and a fresh workspace, so runs are independent.
# `check.sh <sandbox> <log>` decides pass/fail: the point of the whole exercise
# is that success is judged by the world, not by what the agent says it did.

set -u
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
cli="$repo/viewport/src/cli.ts"

provider="${1:?usage: run.sh <provider> <model> [steps] [tag]}"
model="${2:?}"
steps="${3:-24}"
tag="${4:-run}"

out="$repo/sandboxes/bench-$tag"
rm -rf "$out"
mkdir -p "$out"

printf '%-13s %-6s %-6s %-6s %-6s %-7s %s\n' task result steps nav act "\$" note
printf -- '---------------------------------------------------------------------------\n'

for dir in "$here"/*/; do
	task="$(basename "$dir")"
	[ -f "$dir/task.md" ] || continue

	sandbox="$out/$task"
	cp -R "$dir/setup" "$sandbox"
	log="$out/$task.log"
	ws="bench_${tag}_${task//-/_}"

	rm -rf "$repo/.viewport/$ws"
	(cd "$repo" && node "$cli" new "$ws" --provider "$provider" --model "$model" \
		--workdir "$sandbox" --thinking low >/dev/null &&
		node "$cli" say "$ws" "$(cat "$dir/task.md")" >/dev/null &&
		node "$cli" run "$ws" --steps "$steps" >"$log" 2>&1)

	note="$(bash "$dir/check.sh" "$sandbox" "$log" 2>&1 | head -1)"
	result=$([ -z "$note" ] && echo PASS || echo FAIL)

	used=$(grep -cE '^── step' "$log")
	# Navigation is everything that only changes what the agent is looking at.
	nav=$(grep -oE '^  · [a-z_]+' "$log" | grep -cE 'editor_tab|editor_goto|editor_peek|scroll_|resize|focus|screen_budget|move|files_select|files_up|files_open')
	act=$(grep -oE '^  · [a-z_]+' "$log" | grep -cvE 'editor_tab|editor_goto|editor_peek|scroll_|resize|focus|screen_budget|move|files_select|files_up|files_open')
	cost=$(grep -oE '\$[0-9.]+' "$log" | tr -d '$' | awk '{s+=$1} END {printf "%.2f", s}')
	done_called=$(grep -c 'status: done' "$log")

	printf '%-13s %-6s %-6s %-6s %-6s %-7s %s\n' \
		"$task" "$result" "$used" "$nav" "$act" "$cost" \
		"${note:-$([ "$done_called" -gt 0 ] && echo "done" || echo "ran out of steps")}"
done

printf -- '---------------------------------------------------------------------------\n'
echo "logs and sandboxes under $out"
