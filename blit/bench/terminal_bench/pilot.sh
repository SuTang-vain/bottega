#!/bin/bash
# Run one task set through every harness, one harness at a time.
#
#   bench/terminal_bench/pilot.sh <tb-checkout> "<task ids>" [model]
#
# Sequential by harness so a rate limit or a wedged container is attributable to
# one agent rather than smeared across four.
set -u
TB="${1:?usage: pilot.sh <tb-checkout> \"<task ids>\" [model]}"
TASKS="${2:?}"
MODEL="${3:-anthropic/claude-opus-5}"
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"

export PYTHONPATH="$HERE"
export OPENROUTER_API_KEY="${OPENROUTER_API_KEY:-$(grep OPENROUTER_API_KEY "$REPO/.env" | cut -d= -f2)}"

declare -a AGENTS=(
  "viewport:viewport_agent:ViewportAgent"
  "claude-code:openrouter_agents:ClaudeCodeOpenRouter"
  "pi:openrouter_agents:PiAgent"
)

args=()
for t in $TASKS; do args+=(--task-id "$t"); done

cd "$TB"
for entry in "${AGENTS[@]}"; do
  label="${entry%%:*}"; import="${entry#*:}"
  echo "════ $label ════"
  start=$(date +%s)
  out=$(uv run tb run --dataset terminal-bench-core==0.1.1 \
    --agent-import-path "$import" \
    --agent-kwarg "model_name=$MODEL" \
    "${args[@]}" --n-concurrent 2 2>&1)
  # The final results.json is the truth; the progress bar shows transient 0%.
  run=$(echo "$out" | grep -oE "runs/[0-9_-]+/results.json" | tail -1)
  [ -n "$run" ] && node -e "
    const j=require('$TB/'+process.argv[1]);
    for (const r of j.results) console.log('  '+r.task_id.padEnd(32)+(r.is_resolved?'PASS':'FAIL'));
  " "$run" || echo "$out" | grep -aE "Error running agent" | head -3
  echo "  wall: $(( $(date +%s) - start ))s"
done
