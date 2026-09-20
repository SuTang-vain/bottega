#!/bin/bash
# An Anthropic-messages front for a provider that serves none, so Claude Code can run
# against the same model the other harnesses reach directly. LiteLLM on the host, port
# 4000, reachable from the containers as http://host.docker.internal:4000 (the compose
# overlay maps the name). Its model list is generated from providers.toml; keys come
# from ~/.bottega/.env — each provider's, and MESSAGES_PROXY_KEY for the proxy itself.
#
#   ops/messages-proxy.sh          # start (idempotent), then a smoke test
#   ops/messages-proxy.sh stop
#   PROXY_DEBUG=1 ops/messages-proxy.sh   # log every request and what was sent on
set -e
export PATH=$HOME/.local/bin:$PATH
set -a; source ~/.bottega/.env; set +a
: "${MESSAGES_PROXY_KEY:?set MESSAGES_PROXY_KEY in ~/.bottega/.env}"
HERE=$(cd "$(dirname "$0")" && pwd)
LOG=~/bench-logs/messages-proxy.log
CONFIG=$HERE/litellm.generated.yaml
# The proxy's own process and nothing that merely mentions it (a shell quoting this script did).
PROXY_PATTERN='^\S*/bin/python\S* \S*/bin/litellm --config'
mkdir -p ~/bench-logs
if [ "$1" = stop ]; then pkill -f "$PROXY_PATTERN" || true; echo "messages proxy stopped"; exit 0; fi
command -v litellm >/dev/null || uv tool install "litellm[proxy]" >/dev/null
python3 "$HERE/../providers.py" litellm > "$CONFIG"
if ! pgrep -f "$PROXY_PATTERN" >/dev/null; then
  nohup litellm --config "$CONFIG" --host 0.0.0.0 --port 4000 ${PROXY_DEBUG:+--detailed_debug} >"$LOG" 2>&1 </dev/null &
  for _ in $(seq 1 60); do curl -sf http://127.0.0.1:4000/health/liveliness >/dev/null && break; sleep 1; done
fi
# The smoke test is the request Claude Code makes: a system block, a tool, and a
# turn that should call it — against the first proxied model.
MODEL=$(python3 "$HERE/../providers.py" proxied | head -1)
curl -s http://127.0.0.1:4000/v1/messages -H "x-api-key: $MESSAGES_PROXY_KEY" -H "anthropic-version: 2023-06-01" \
  -H "content-type: application/json" -d "{\"model\":\"$MODEL\",\"max_tokens\":200,
  \"system\":[{\"type\":\"text\",\"text\":\"You are terse.\"}],
  \"tools\":[{\"name\":\"ls\",\"description\":\"list a directory\",\"input_schema\":{\"type\":\"object\",\"properties\":{\"path\":{\"type\":\"string\"}},\"required\":[\"path\"]}}],
  \"messages\":[{\"role\":\"user\",\"content\":\"List /tmp with the tool.\"}]}" | head -c 600; echo
echo "messages proxy on :4000 (pid $(pgrep -f "$PROXY_PATTERN" | head -1)), $MODEL, log $LOG"
