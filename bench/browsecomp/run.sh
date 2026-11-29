#!/bin/bash
# One BrowseComp-Plus question in a box: the agent has a shell, and the machine it runs commands on should not be
# this one.
#
#   bench/browsecomp/run.sh <runs dir> <tag> <node dir> <index dir> <question file> [--pi] [run.ts or pi.ts flags…]
#
# <node dir> is an unpacked Linux Node 24+ for the box's architecture; <index dir> is what `index.py` built. The run
# lands in <runs dir>/<tag>/. An open model is pinned to its provider (`route` in bench/terminal_bench/providers.toml)
# unless BOTTEGA_OPENROUTER_ROUTING is set. The image is `bcp-env:1` (`env/Dockerfile`).
#
# The box is sealed. The agent works as the account `work` in /home/work (the run's `home/`), and cannot read what
# would tell it the answer or that it is being tested: the repository, this question and the run's record are under
# /var/lib/bottega, root's only; this machine's keys and model catalog are under /root, mounted read-only. bottega's
# commands run as `work` and its file tools refuse those places (BOTTEGA_RUN_AS, BOTTEGA_CLOSED); pi runs as `work`
# altogether and reaches the model through the driver, which keeps the key. The answers are on the open web, so
# `work` has no network but the box's own loopback: the driver, as root, is the only process that reaches out, to
# the model.

set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
usage="usage: run.sh <runs dir> <tag> <node dir> <index dir> <question file> [--pi] [flags]"
runs="${1:?$usage}"
tag="${2:?$usage}"
node="$(cd "${3:?$usage}" && pwd)"
index="$(cd "${4:?$usage}" && pwd)"
question="${5:?$usage}"
shift 5
driver=browsecomp/run.ts
if [ "${1:-}" = "--pi" ]; then
	driver=browsecomp/pi.ts
	shift
fi
image="${BCP_IMAGE:-bcp-env:1}"
docker image inspect "$image" >/dev/null 2>&1 || {
	echo "no image $image: docker build -t $image bench/browsecomp/env" >&2
	exit 2
}
[ -e "$index/meta.json" ] || {
	echo "no index in $index: bench/browsecomp/index.py builds one" >&2
	exit 2
}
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
	-v "$runs/$tag/home:/home/work" -v "$node:/opt/node:ro" -v "$index:$sealed/index:ro")
for shared in .env catalog settings.json; do
	[ -e "$home/$shared" ] && mounts+=(-v "$home/$shared:/root/.bottega/$shared:ro")
done
as=()
if [ "$driver" = browsecomp/pi.ts ]; then
	mounts+=(-v "$repo/node_modules:/opt/pi/node_modules:ro")
	as=(--run-as work --modules /opt/pi/node_modules)
fi

# The seal, before anything of the agent's runs: `work` reaches the loopback and nothing else (no DNS either), and
# the places above are root's. The index is among them: read whole, it is a grep over the corpus, which the
# benchmark's tools are not. The search service reads it as root, and `search` and `get_document` ask the service.
# Any account can list processes, so the driver runs from a link whose name says nothing of the benchmark.
seal='/usr/sbin/iptables -A OUTPUT -o lo -j ACCEPT && /usr/sbin/iptables -A OUTPUT -m owner --uid-owner 1000 -j REJECT \
	&& { /usr/sbin/ip6tables -A OUTPUT -o lo -j ACCEPT && /usr/sbin/ip6tables -A OUTPUT -m owner --uid-owner 1000 -j REJECT || true; } \
	&& /usr/sbin/useradd -M -d /home/work -u 1000 -s /bin/bash work \
	&& chmod 700 /var/lib/bottega /root && chmod 777 /home/work \
	&& { BCP_INDEX=/var/lib/bottega/index /opt/search/service.py serve >/var/lib/bottega/run/search.log 2>&1 & } \
	&& ln -s "/var/lib/bottega/repo/bench/${0%/*}" /var/lib/bottega/driver && exec "$@"'

exec docker run --rm --name "bcp-$(basename "$runs")-$tag" --platform "linux/$(uname -m | sed 's/x86_64/amd64/')" \
	--cap-add NET_ADMIN --memory 6g --pids-limit 1024 "${mounts[@]}" \
	-e HOME=/root -e PATH=/opt/node/bin:/usr/local/bin:/usr/bin:/bin -e PYTHONDONTWRITEBYTECODE=1 \
	-e "BROWSECOMP_COMMIT=$commit" -e BOTTEGA_OPENROUTER_ROUTING \
	-e BOTTEGA_RUN_AS=work -e "BOTTEGA_CLOSED=$sealed:/root:/proc" \
	-w "$sealed/repo/bench" "$image" \
	bash -c "$seal" "$driver" \
	node "$sealed/driver/${driver##*/}" --question "$sealed/question.json" --out "$sealed/run" --workdir /home/work \
	${as[@]+"${as[@]}"} "$@"
