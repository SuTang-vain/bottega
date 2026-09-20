#!/bin/bash
# What the files do not know: OpenRouter spend since the night's baseline, containers, memory.
set -a; source ~/.bottega/.env; set +a
u=$(curl -s -m 15 https://openrouter.ai/api/v1/auth/key -H "Authorization: Bearer $OPENROUTER_API_KEY" | python3 -c "import json,sys; print(round(json.load(sys.stdin)['data']['usage']-1328.983773983,2))" 2>/dev/null || echo "?")
echo "OpenRouter spend since 05:16 UTC: \$$u (ceiling \$900) · $(docker ps -q | wc -l) containers · $(free -g | awk '/Mem/{print $7}') GB free · $(tail -n 1 ~/bench-logs/overnight.log | cut -c1-90)"
