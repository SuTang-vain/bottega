#!/bin/bash
# Run one task set through every harness.
#
#   bench/terminal_bench/pilot.sh <tb-checkout> "<task ids>" [model]
#
# All three harnesses run at once by default, each with its own trials in flight,
# so a small task set finishes in one wall-clock window instead of three. Knobs:
#
#   TRIALS=N     attempts per task            (default 3)
#   NCONC=N      trials in flight per agent   (default 2)
#   AGENT_PAR=0  run agents one at a time      (default 1: all agents at once)
#   CONTEXT=N    context-window ceiling passed to every agent
#   CSV=path     where metrics land
#
# Total containers in flight ≈ (agents running) × NCONC, and each runs a coding
# agent in its own container — so this is bounded by RAM, not just cores. On a
# 10-core / 16 GB machine, ~6 at once is the ceiling; 15 (3 agents × 5) drove
# every trial to unknown_agent_error. The default (3 agents × 2 = 6) stays under
# it. Drop AGENT_PAR to 0 to isolate a wedged or throttled harness.
set -u
TB="${1:?usage: pilot.sh <tb-checkout> \"<task ids>\" [model]}"
TASKS="${2:?}"
MODEL="${3:-anthropic/claude-opus-5}"
TRIALS="${TRIALS:-3}"
NCONC="${NCONC:-2}"
AGENT_PAR="${AGENT_PAR:-1}"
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
HDR="agent,task,trial,result,failure_mode,agent_wall_s,test_wall_s,steps,input_tok,output_tok,cost_usd,peak_prompt"
WORK="$(mktemp -d)"
echo "metrics → $CSV"
echo "agents=${#AGENTS[@]} trials=$TRIALS n-concurrent=$NCONC parallel-agents=$AGENT_PAR"

# One harness end to end: run its trials, print its pass table, drop a CSV
# fragment and a wall time into $WORK. Writes nothing shared, so it is safe to
# background — the parent merges the fragments once everyone is done.
run_agent() {
  local label="$1" import="$2" log="$WORK/$1.log" frag="$WORK/$1.csv"
  local start; start=$(date +%s)
  # Each harness writes to its own output tree. tb names a run `<output>/<second>`,
  # so agents started in the same second would otherwise collide on one directory
  # and crash — separate output paths make concurrent runs independent.
  local outdir="runs-$label"
  ( cd "$TB" && uv run tb run --dataset terminal-bench-core==0.1.1 \
      --output-path "$outdir" \
      --agent-import-path "$import" \
      --agent-kwarg "model_name=$MODEL" \
      ${CONTEXT:+--agent-kwarg "context_window=$CONTEXT"} \
      "${args[@]}" --n-attempts "$TRIALS" --n-concurrent "$NCONC" ) > "$log" 2>&1
  local run; run=$(grep -oE "runs-[a-z-]+/[0-9_-]+/results.json" "$log" | tail -1)
  {
    echo "════ $label ════"
    if [ -n "$run" ]; then
      node -e "
        const j=require('$TB/'+process.argv[1]);
        const by={}; for (const r of j.results){ (by[r.task_id]??=[]).push(r); }
        for (const [task,rs] of Object.entries(by)){
          const pass=rs.filter(r=>r.is_resolved).length;
          console.log('  '+task.padEnd(30)+pass+'/'+rs.length+' pass');
        }" "$run"
      node "$HERE/collect.mjs" "$TB/$(dirname "$run")" "$label" 2>/dev/null > "$frag" && echo "  metrics: $(dirname "$run") ($(wc -l < "$frag") rows)"
    else
      grep -aE "Error running agent|Traceback" "$log" | head -3 | sed 's/^/  /'
    fi
    echo "  wall: $(( $(date +%s) - start ))s"
  } > "$WORK/$label.report"
}

if [ "$AGENT_PAR" = "1" ]; then
  for entry in "${AGENTS[@]}"; do run_agent "${entry%%:*}" "${entry#*:}" & done
  wait
else
  for entry in "${AGENTS[@]}"; do run_agent "${entry%%:*}" "${entry#*:}"; done
fi

# Merge: header once, then each agent's fragment. Reports print in a stable order
# regardless of who finished first.
echo "$HDR" > "$CSV"
for entry in "${AGENTS[@]}"; do
  label="${entry%%:*}"
  [ -f "$WORK/$label.report" ] && cat "$WORK/$label.report"
  [ -f "$WORK/$label.csv" ] && cat "$WORK/$label.csv" >> "$CSV"
done
rm -rf "$WORK"
