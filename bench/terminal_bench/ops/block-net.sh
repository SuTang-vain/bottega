#!/bin/bash
# The task containers reach the model API, the package registries graders install from, and
# nothing else. A harness with a shell can otherwise fetch a public benchmark's tests (pi and
# Claude Code did, from GitHub) or ask the web — none of which is the harness being measured;
# graders, though, pip-install pytest, npm ci, cargo build and apt-get at grading time, and a
# registry holds no answers. One chain hung off DOCKER-USER, so it is one command to lift.
set -e
sudo iptables -N BENCH-NET 2>/dev/null || sudo iptables -F BENCH-NET
sudo iptables -A BENCH-NET -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
sudo iptables -A BENCH-NET -d 169.254.0.0/16 -j REJECT          # the instance metadata service
sudo iptables -A BENCH-NET -d 10.0.0.0/8 -j RETURN              # compose networks, the host
sudo iptables -A BENCH-NET -d 172.16.0.0/12 -j RETURN
sudo iptables -A BENCH-NET -d 192.168.0.0/16 -j RETURN
sudo iptables -A BENCH-NET -p udp --dport 53 -j RETURN
sudo iptables -A BENCH-NET -p tcp --dport 53 -j RETURN
allow() { # host ports...
  local host=$1; shift
  for ip in $(dig +short "$host" A | grep -E '^[0-9.]+$'); do for port in "$@"; do sudo iptables -A BENCH-NET -d "$ip/32" -p tcp --dport "$port" -j RETURN; done; done
}
for h in $(python3 "$(dirname "$0")/../providers.py" hosts); do allow "$h" 443; done   # the model providers
# what graders install from
for h in pypi.org files.pythonhosted.org registry.npmjs.org static.crates.io index.crates.io crates.io \
         repo.maven.apache.org repo1.maven.org plugins.gradle.org services.gradle.org plugins-artifacts.gradle.org \
         proxy.golang.org sum.golang.org storage.googleapis.com astral.sh; do allow "$h" 443; done
for h in deb.debian.org security.debian.org snapshot.debian.org archive.ubuntu.com security.ubuntu.com ports.ubuntu.com; do allow "$h" 80 443; done
# GitHub stays blocked: Claude Code (DeepSeek) went looking for
# raw.githubusercontent.com/harbor-framework/terminal-bench-2-1/main/tasks/<task>/solution/ — the
# benchmark's own solutions. The three 2.1 graders that fetch from GitHub (sam-cell-seg,
# fix-ocaml-gc, train-fasttext) are run separately with GitHub allowed and their agent logs audited.
allow download.pytorch.org 443
# Hugging Face, for graders and tasks that fetch a dataset or a model (2.1's reshard-c4-data grader
# HEADs a C4 shard; hf-model-inference needs a model). The hub holds no benchmark answers.
for h in huggingface.co cdn-lfs.huggingface.co cdn-lfs-us-1.huggingface.co cdn-lfs-eu-1.huggingface.co datasets-server.huggingface.co cas-bridge.xethub.hf.co transfer.xethub.hf.co; do allow "$h" 443; done
sudo iptables -A BENCH-NET -j REJECT --reject-with icmp-port-unreachable
sudo iptables -C DOCKER-USER -j BENCH-NET 2>/dev/null || sudo iptables -I DOCKER-USER 1 -j BENCH-NET
echo "containers: model API, package registries and DNS only ($(sudo iptables -S BENCH-NET | grep -c RETURN) allow rules)"
