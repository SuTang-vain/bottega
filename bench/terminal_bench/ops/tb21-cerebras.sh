#!/bin/bash
# Terminal-Bench 2.1 on Qwen 3.8 27B served by Cerebras, reached directly: three harnesses, agent
# budgets as declared, graders at twice theirs. Claude Code goes through the messages proxy on the
# host (ops/messages-proxy.sh, started first). The arms run one after another: Cerebras's Developer
# limit (150K uncached / 450K total tokens per minute for the model) is the pace, and shared it would
# throttle whichever arm asks most. Concurrency per arm from the DeepSeek run's token rates — a bottega
# trial-minute costs ~170K input tokens, pi ~120K, Claude Code ~100K.
# Expected knowledge: whether a 27B model can drive bottega at all (the same three-way matrix as the
# DeepSeek run, on the same tasks and budgets); wall-clock per trial on a ~1850 tok/s provider; how
# much of the day a rate-limited provider costs. ~$480 at Cerebras list if tokens match DeepSeek's.
export PATH=$HOME/.local/bin:$PATH; set -a; source ~/.bottega/.env; set +a
HP=~/.local/share/uv/tools/harbor/bin/python
bash ~/umwelt/bench/terminal_bench/ops/uv-mounts.sh >/dev/null   # the graders' uv and Python, mounted
cd ~/umwelt/bench/terminal_bench
SUITE=${SUITE:-~/bench-logs/suite-2.1-all.txt}
CSV=${CSV:-results/tb21-full-qwen-cerebras.csv}
CONC=${CONC:-bottega@r3=2,pi=3,claude-code=3}
curl -sf http://127.0.0.1:4000/health/liveliness >/dev/null || { echo "start ops/messages-proxy.sh first"; exit 1; }
nohup $HP bench.py --dataset terminal-bench/terminal-bench-2-1 --suite "$SUITE" \
  --arm "bottega@r3:context=64000;apps=problem,files,editor,terminal,notes,tasks,journal" --arm pi \
  --arm "claude-code:disallowed_tools=WebFetch,WebSearch" \
  --model cerebras/qwen-3.8-27b \
  --csv "$CSV" --timeout-x 2 --agent-timeout-x 1 --concurrency "$CONC" --sequential > ~/bench-logs/tb21-cerebras.log 2>&1 < /dev/null &
echo "tb2.1 on cerebras launched $(date -u +%H:%M) on $(grep -cv '^#\|^$' "$SUITE") tasks, $CONC"
