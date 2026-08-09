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
TRIALS="${TRIALS:-3}"
CONTEXT="${CONTEXT:-}"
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

CSV="${CSV:-$REPO/viewport/bench/terminal_bench/pilot-metrics.csv}"
echo "agent,task,trial,result,failure_mode,agent_wall_s,test_wall_s,steps,input_tok,output_tok,cost_usd,peak_prompt" > "$CSV"
echo "metrics → $CSV"

cd "$TB"
for entry in "${AGENTS[@]}"; do
  label="${entry%%:*}"; import="${entry#*:}"
  echo "════ $label ════"
  start=$(date +%s)
  out=$(uv run tb run --dataset terminal-bench-core==0.1.1 \
    --agent-import-path "$import" \
    --agent-kwarg "model_name=$MODEL" \
    ${CONTEXT:+--agent-kwarg "context_window=$CONTEXT"} \
    "${args[@]}" --n-attempts "$TRIALS" --n-concurrent 3 2>&1)
  # The final results.json is the truth; the progress bar shows transient 0%.
  run=$(echo "$out" | grep -oE "runs/[0-9_-]+/results.json" | tail -1)
  if [ -n "$run" ]; then node -e "
    const j=require('$TB/'+process.argv[1]);
    const by={};
    for (const r of j.results){ (by[r.task_id]??=[]).push(r); }
    for (const [task,rs] of Object.entries(by)){
      const pass=rs.filter(r=>r.is_resolved).length;
      console.log('  '+task.padEnd(30)+pass+'/'+rs.length+' pass');
    }
  " "$run"; else echo "$out" | grep -aE "Error running agent" | head -3; fi
  # Append every trial's metrics to the CSV, whatever the outcome.
  if [ -n "$run" ]; then
    node "$HERE/collect.mjs" "$TB/$(dirname "$run")" "$label" 2>/dev/null >> "$CSV" && echo "  metrics: $(dirname "$run")"
  fi
  echo "  wall: $(( $(date +%s) - start ))s"
done
