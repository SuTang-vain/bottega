#!/bin/bash
# One LongMemEval question in a container: the agent has a shell, and the
# machine it runs commands on should not be this one.
#
#   bench/longmemeval/run.sh <runs dir> <tag> <node dir> <question file> [--pi] [run.ts or pi.ts flags…]
#
# <node dir> is an unpacked Linux Node 24+ for the container's architecture.
# The run lands in <runs dir>/<tag>/. An open model is pinned to its provider
# (`route` in bench/terminal_bench/providers.toml) unless
# BOTTEGA_OPENROUTER_ROUTING is set.
#
# The container is sealed: the agent works as the account `work` in /home/work
# (the run's `home/`), and cannot read what would tell it the answer or that it
# is being tested. The repository, this question and the run's record are under
# /var/lib/bottega, root's only; this machine's keys and model catalog are
# under /root, mounted read-only. bottega's commands run as `work` and its file
# tools refuse those places (BOTTEGA_RUN_AS, BOTTEGA_CLOSED); pi runs as `work`
# altogether and reaches the model through the driver, which keeps the key.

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
question="$(cd "$(dirname "$question")" && pwd)/$(basename "$question")"
rm -rf "${runs:?}/$tag"
mkdir -p "$runs/$tag/home"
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

sealed=/var/lib/bottega
mounts=(-v "$repo:$sealed/repo:ro" -v "$question:$sealed/question.json:ro" -v "$runs/$tag:$sealed/run"
	-v "$runs/$tag/home:/home/work" -v "$node:/opt/node:ro")
for shared in .env catalog settings.json; do
	[ -e "$home/$shared" ] && mounts+=(-v "$home/$shared:/root/.bottega/$shared:ro")
done
as=()
if [ "$driver" = longmemeval/pi.ts ]; then
	mounts+=(-v "$repo/node_modules:/opt/pi/node_modules:ro")
	as=(--run-as work --modules /opt/pi/node_modules)
fi

exec docker run --rm --name "lme-$tag" --platform "linux/$(uname -m | sed 's/x86_64/amd64/')" "${mounts[@]}" \
	-e HOME=/root -e PATH=/opt/node/bin:/usr/local/bin:/usr/bin:/bin -e PYTHONDONTWRITEBYTECODE=1 \
	-e "LONGMEMEVAL_COMMIT=$commit" -e BOTTEGA_OPENROUTER_ROUTING \
	-e BOTTEGA_RUN_AS=work -e "BOTTEGA_CLOSED=$sealed:/root:/proc" \
	-w "$sealed/repo/bench" python:3.13-slim \
	bash -c '/usr/sbin/useradd -M -d /home/work -u 1000 -s /bin/bash work && chmod 700 /var/lib/bottega /root && chmod 777 /home/work && exec "$@"' seal \
	node "$driver" --question "$sealed/question.json" --out "$sealed/run" --workdir /home/work ${as[@]+"${as[@]}"} "$@"
