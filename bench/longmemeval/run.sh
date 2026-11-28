#!/bin/bash
# One LongMemEval question in a container: the agent has a shell, and the
# machine it runs commands on should not be this one.
#
#   bench/longmemeval/run.sh <runs dir> <tag> <node dir> <question file> [--pi] [run.ts or pi.ts flags…]
#
# <node dir> is an unpacked Linux Node 24+ for the container's architecture.
# The repository and the question are mounted read-only; the run lands in
# <runs dir>/<tag>/. The keys and the model catalog are this machine's,
# mounted read-only. An open model is pinned to its provider (`route` in
# bench/terminal_bench/providers.toml) unless BOTTEGA_OPENROUTER_ROUTING is set.

set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
usage="usage: run.sh <runs dir> <tag> <node dir> <question file> [--pi] [flags]"
runs="${1:?$usage}"
tag="${2:?$usage}"
node="$(cd "${3:?$usage}" && pwd)"
question="${4:?$usage}"
shift 4
driver=longmemeval/run.ts
if [ "${1:-}" = "--pi" ]; then
	driver=longmemeval/pi.ts
	shift
fi
mkdir -p "$runs"
runs="$(cd "$runs" && pwd)"
qdir="$(cd "$(dirname "$question")" && pwd)"
qfile="$(basename "$question")"
home="${BOTTEGA_HOME:-$HOME/.bottega}"
commit="$(git -C "$repo" rev-parse --short HEAD 2>/dev/null || echo unknown)"
[ -n "$(git -C "$repo" status --porcelain -- ':(exclude,glob)**/*.md' 2>/dev/null)" ] && commit="$commit+dirty"

if [ -z "${BOTTEGA_OPENROUTER_ROUTING:-}" ]; then
	model=deepseek/deepseek-v4.1-flash
	provider=openrouter
	args=("$@")
	for ((i = 0; i < ${#args[@]} - 1; i++)); do
		case "${args[i]}" in
		--model) model="${args[i + 1]}" ;;
		--provider) provider="${args[i + 1]}" ;;
		esac
	done
	BOTTEGA_OPENROUTER_ROUTING="$(python3 "$repo/bench/terminal_bench/providers.py" route "$provider/$model")"
	[ -n "$BOTTEGA_OPENROUTER_ROUTING" ] || BOTTEGA_OPENROUTER_ROUTING=default
fi
export BOTTEGA_OPENROUTER_ROUTING

mounts=(-v "$repo:/repo:ro" -v "$node:/opt/node:ro" -v "$runs:/runs" -v "$qdir:/questions:ro")
for shared in .env catalog settings.json; do
	[ -e "$home/$shared" ] && mounts+=(-v "$home/$shared:/root/.bottega/$shared:ro")
done

exec docker run --rm --name "lme-$tag" --platform "linux/$(uname -m | sed 's/x86_64/amd64/')" "${mounts[@]}" \
	-e HOME=/root -e PATH=/opt/node/bin:/usr/local/bin:/usr/bin:/bin -e PYTHONDONTWRITEBYTECODE=1 \
	-e "LONGMEMEVAL_COMMIT=$commit" -e BOTTEGA_OPENROUTER_ROUTING \
	-w /repo/bench python:3.13-slim \
	node "$driver" --question "/questions/$qfile" --out "/runs/$tag" "$@"
