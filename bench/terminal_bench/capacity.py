"""How many trials this Docker can hold, and what each task's image costs.

Nothing here knows what a benchmark is. It asks Docker what it has — memory,
CPUs, address pools, images already pulled — and answers the one question the
driver has: how many containers of these tasks fit at once without the night
turning into `unknown_agent_error` and grader timeouts. Kept apart from
bench.py because it changes when Docker does, not when the benchmark does.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from typing import Protocol


class Sized(Protocol):
    """What the planner needs to know about a task: what it asks for, and its image."""

    id: str
    memory_mb: int
    cpus: int
    image: str
    image_gb: float


# Leave the VM's own overhead some room. Every trial is a container sized by its
# task's declared memory, and overcommitting is how a night of runs turns into
# `unknown_agent_error` and grader timeouts. The fraction is of what Docker has,
# not of the host — on this machine the VM was given half the box until it was
# raised, and the host's own headroom is the VM's business, not ours.
MEMORY_HEADROOM = 0.7


def local_image_sizes() -> dict[str, float]:
    """Sizes in GB of the task images already pulled, so weight can count them."""
    try:
        out = subprocess.run(
            ["docker", "image", "ls", "--format", "{{.Repository}}:{{.Tag}}\t{{.Size}}"],
            capture_output=True,
            text=True,
            check=True,
            timeout=30,
        )
    except Exception:
        return {}
    sizes: dict[str, float] = {}
    for line in out.stdout.splitlines():
        name, _, size = line.partition("\t")
        match = re.fullmatch(r"\s*([\d.]+)\s*([KMGT]?)B\s*", size, re.I)
        if not match:
            continue
        scale = {"K": 1 / 1024 / 1024, "M": 1 / 1024, "G": 1.0, "T": 1024.0, "": 1 / 1024 / 1024 / 1024}
        sizes[name] = float(match.group(1)) * scale[match.group(2).upper()]
    return sizes


def network_capacity() -> tuple[int, int]:
    """Networks currently defined, and how many the daemon's address pools allow.

    Every trial builds its own compose network, so this is a hard concurrency
    limit nobody thinks about until it bites — and it bites in disguise. When the
    pools are full the failure is `all predefined address pools have been fully
    subnetted` at compose-up, which Harbor records as a RuntimeError per trial and
    charges nothing for, so a whole agent's run can finish in seconds with a
    perfect zero and look like a broken harness rather than a full daemon.

    Leftovers are the usual cause: a killed run's networks outlive its containers.
    """
    try:
        pools = subprocess.run(
            ["docker", "info", "--format", "{{json .DefaultAddressPools}}"],
            capture_output=True,
            text=True,
            check=True,
            timeout=30,
        ).stdout.strip()
        # Only IPv4 pools carry compose networks here. A pool is a base
        # prefix carved into networks of `Size` bits: 10.128.0.0/10 at size 24
        # is 2^14 of them, and the daemon's default (172.17.0.0/12 at 16, and
        # 192.168.0.0/16 at 20) is 31 — the number that ended the first
        # aider-flash phase on 2026-09-16 with 60 trials that never got a network.
        allowed = 0
        for pool in json.loads(pools or "[]"):
            base = str(pool.get("Base", ""))
            if ":" in base or "/" not in base:
                continue
            prefix = int(base.rsplit("/", 1)[1])
            allowed += 2 ** max(0, int(pool.get("Size", prefix)) - prefix)
        existing = subprocess.run(
            ["docker", "network", "ls", "--format", "{{.Name}}"],
            capture_output=True,
            text=True,
            check=True,
            timeout=30,
        ).stdout.split()
        # bridge/host/none are built in and take nothing from the pools.
        used = [n for n in existing if n not in ("bridge", "host", "none")]
        return len(used), allowed
    except Exception:
        return 0, 0


def prune_networks() -> int:
    """Drop networks nothing is attached to. Returns how many went."""
    try:
        out = subprocess.run(
            ["docker", "network", "prune", "-f"], capture_output=True, text=True, timeout=120
        ).stdout
        return sum(1 for line in out.splitlines() if line.strip() and "Deleted" not in line)
    except Exception:
        return 0


def docker_capacity() -> tuple[int, int]:
    """The memory (MB) and CPUs available *to containers*.

    Not the host's. On macOS the containers live in Docker Desktop's VM, which is
    given a slice of the machine — 15.7 GB of a 32 GB box here. Reading the host
    instead is how a "16 GB machine" got written down as the reason six containers
    starved: the box was never the limit, the VM was.
    """
    try:
        out = subprocess.run(
            ["docker", "info", "--format", "{{.MemTotal}} {{.NCPU}}"],
            capture_output=True,
            text=True,
            check=True,
            timeout=30,
        )
        memory, cpus = out.stdout.split()
        return int(memory) // (1024 * 1024), int(cpus)
    except Exception:
        pass
    try:
        if sys.platform == "darwin":
            out = subprocess.run(["sysctl", "-n", "hw.memsize"], capture_output=True, text=True, check=True)
            return int(out.stdout.strip()) // (1024 * 1024), os.cpu_count() or 4
        memory = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") // (1024 * 1024)
        return int(memory), os.cpu_count() or 4
    except Exception:
        return 16 * 1024, 4


def container_ceiling(tasks: list[Sized]) -> int:
    """How many of *these* trials fit at once, by memory and by CPU.

    Both matter, and the second is the one that bit before: a trial that is not
    starved of memory can still be starved of CPU, and when that happens it is
    the *grader* that times out — so a task the agent solved is recorded as a
    failure. Leave the host a couple of cores and take the tighter bound.
    """
    memory_mb, cpus = docker_capacity()
    heaviest_mem = max((t.memory_mb for t in tasks), default=2048)
    heaviest_cpu = max((t.cpus for t in tasks), default=1)
    by_memory = int(memory_mb * MEMORY_HEADROOM) // max(heaviest_mem, 1)
    by_cpu = max(1, cpus - 2) // max(heaviest_cpu, 1)
    return max(1, min(by_memory, by_cpu))


def prepull_images(tasks: list[Sized]) -> None:
    """Fetch every selected task's image before any trial starts.

    A trial's environment has to be up within the task's `build_timeout_sec`, and
    a cold pull competing with three other cold pulls does not make it: running
    four fresh tasks at once, the two smaller images landed and `prove-plus-comm`
    died on `EnvironmentStartTimeoutError` after 600s — an infrastructure failure
    that looks exactly like a task failure in the results. Pulling serially up
    front costs the same bandwidth once and takes it off the clock.
    """
    missing = []
    for task in tasks:
        if not task.image:
            continue
        present = subprocess.run(
            ["docker", "image", "inspect", task.image],
            capture_output=True,
            text=True,
        )
        if present.returncode != 0:
            missing.append(task.image)
    for i, image in enumerate(dict.fromkeys(missing), start=1):
        print(f"  pulling {i}/{len(set(missing))}: {image}")
        pull = subprocess.run(["docker", "pull", "-q", image], capture_output=True, text=True)
        if pull.returncode != 0:
            print(f"    ! pull failed: {(pull.stderr or '').strip().splitlines()[-1:] or ''}")
