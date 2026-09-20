#!/bin/bash
# Terminal-Bench 2.1, every task but the timed query-optimize (run alone afterwards): three harnesses,
# DeepSeek V4.1 Flash, agent budgets as declared, graders at twice theirs, 8 concurrent per arm.
# Expected knowledge: the three harnesses' pass rates on the whole 2.1 set under identical conditions
# (the report's first complete, leaderboard-comparable number, flash tier); where bottega's failures
# concentrate by difficulty and category; an 88-task per-task matrix as the regression baseline for
# later rounds. ~$40, 3–4 hours.
export PATH=$HOME/.local/bin:$PATH; set -a; source ~/.bottega/.env; set +a
HP=~/.local/share/uv/tools/harbor/bin/python
cd ~/umwelt/bench/terminal_bench
grep -v "^#" ~/bench-logs/suite-2.1-all.txt | grep -v "^query-optimize$" | grep -v "^$" > ~/bench-logs/suite-2.1-all-88.txt
nohup $HP bench.py --dataset terminal-bench/terminal-bench-2-1 --suite ~/bench-logs/suite-2.1-all-88.txt --arm "bottega@r3:context=64000;apps=problem,files,editor,terminal,notes,tasks,journal" --arm pi --arm claude-code --model openrouter/deepseek/deepseek-v4.1-flash --csv results/tb21-full-flash.csv --timeout-x 2 --agent-timeout-x 1 --concurrency 8 > ~/bench-logs/tb21-full.log 2>&1 < /dev/null &
echo "tb2.1 full launched $(date -u +%H:%M) on $(wc -l < ~/bench-logs/suite-2.1-all-88.txt) tasks"
