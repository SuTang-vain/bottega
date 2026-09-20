#!/bin/bash
# Make-up runs for the full 2.1: trials the harness or the graders lost, not the agents.
#  1. The four tasks whose graders need GitHub, every arm, with GitHub allowed for the duration
#     (agent logs audited afterwards); then GitHub blocked again.
#  2. reshard-c4-data, every arm (its grader needs Hugging Face, allowed only since ~09:50).
#  3. bottega alone on build-pov-ray (the walk hang) and regex-chess (the misreported overflow), on the fixed harness.
#  4. query-optimize, every arm, one at a time (the grader times the query).
# Expected knowledge: the missing cells of the 89-task matrix, so the three arms are compared on the same tasks.
export PATH=$HOME/.local/bin:$PATH; set -a; source ~/.bottega/.env; set +a
HP=~/.local/share/uv/tools/harbor/bin/python
cd ~/umwelt/bench/terminal_bench
DS=terminal-bench/terminal-bench-2-1; M=openrouter/deepseek/deepseek-v4.1-flash
BOTTEGA='bottega@r3:context=64000;apps=problem,files,editor,terminal,notes,tasks,journal'
CC='claude-code:disallowed_tools=WebFetch,WebSearch'
printf "sam-cell-seg\nfix-ocaml-gc\ntrain-fasttext\npytorch-model-cli\n" > ~/bench-logs/suite-makeup-github.txt
printf "reshard-c4-data\n" > ~/bench-logs/suite-makeup-hf.txt
printf "build-pov-ray\nregex-chess\n" > ~/bench-logs/suite-makeup-bottega.txt
printf "query-optimize\n" > ~/bench-logs/suite-qo.txt
echo "=== makeup 1 (github graders) $(date -u +%H:%M)"
sed 's/^# GitHub stays blocked.*//' ~/block-net.sh > ~/block-net-github.sh
python3 - <<PY
s=open('/home/ubuntu/block-net-github.sh').read()
s=s.replace('allow download.pytorch.org 443\n','allow download.pytorch.org 443\nfor h in github.com api.github.com codeload.github.com objects.githubusercontent.com; do allow "\$h" 443; done\nfor cidr in 140.82.112.0/20 143.55.64.0/20; do sudo iptables -A BENCH-NET -d "\$cidr" -p tcp --dport 443 -j RETURN; done\n')
open('/home/ubuntu/block-net-github.sh','w').write(s)
PY
bash ~/block-net-github.sh | tail -1
$HP bench.py --dataset $DS --suite ~/bench-logs/suite-makeup-github.txt --arm "$BOTTEGA" --arm pi --arm "$CC" --model $M --csv results/tb21-makeup-github.csv --timeout-x 2 --agent-timeout-x 1 --concurrency 4 > ~/bench-logs/makeup-github.log 2>&1
bash ~/block-net.sh | tail -1
echo "=== makeup 2 (hf grader) $(date -u +%H:%M)"
$HP bench.py --dataset $DS --suite ~/bench-logs/suite-makeup-hf.txt --arm "$BOTTEGA" --arm pi --arm "$CC" --model $M --csv results/tb21-makeup-hf.csv --timeout-x 2 --agent-timeout-x 1 --concurrency 1 > ~/bench-logs/makeup-hf.log 2>&1
echo "=== makeup 3 (bottega harness losses) $(date -u +%H:%M)"
$HP bench.py --dataset $DS --suite ~/bench-logs/suite-makeup-bottega.txt --arm "$BOTTEGA" --model $M --csv results/tb21-makeup-bottega.csv --timeout-x 2 --agent-timeout-x 1 --concurrency 2 > ~/bench-logs/makeup-bottega.log 2>&1
echo "=== makeup 4 (query-optimize, timed) $(date -u +%H:%M)"
$HP bench.py --dataset $DS --suite ~/bench-logs/suite-qo.txt --arm "$BOTTEGA" --arm pi --arm "$CC" --model $M --csv results/tb21-makeup-qo.csv --timeout-x 2 --agent-timeout-x 1 --sequential > ~/bench-logs/makeup-qo.log 2>&1
echo "=== makeups done $(date -u +%H:%M)"
