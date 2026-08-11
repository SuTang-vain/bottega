"""Live progress for a running benchmark.

A long run is opaque while it happens: results only appear as files, and the
console prints nothing until every agent has finished. This reads the same files
the report will read, so it is never a second source of truth — just an earlier
look at the one that exists.

    python3 progress.py                # latest run, refreshing
    python3 progress.py --once         # one snapshot, for a script
    python3 progress.py --stamp 0810-19

Shows what has finished, what is in flight, and — the number worth watching — how
many trials failed *before the agent ran*. An environment error costs no tokens
and takes no time, so a run that is racing is usually a run that is failing.
"""

from __future__ import annotations

import argparse
import glob
import json
import subprocess
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
JOBS = HERE / "jobs"


def latest_stamp() -> str:
    """The most recent run's timestamp prefix, from the job directories."""
    dirs = sorted(JOBS.glob("[0-9]*-*"), key=lambda p: p.stat().st_mtime, reverse=True)
    return dirs[0].name.rsplit("-", 1)[0] if dirs else ""


def in_flight() -> Counter:
    """Running containers, by task — what the machine is actually doing now."""
    try:
        out = subprocess.run(
            ["docker", "ps", "--format", "{{.Names}}"],
            capture_output=True, text=True, timeout=15,
        ).stdout
    except Exception:
        return Counter()
    return Counter(name.split("__")[0] for name in out.split() if "__" in name)


def snapshot(stamp: str) -> dict:
    agents: dict[str, Counter] = {}
    started: list[datetime] = []
    latest: list[tuple[datetime, str, str, bool]] = []
    for result_file in glob.glob(str(JOBS / f"{stamp}*" / "*" / "result.json")):
        agent = Path(result_file).parent.parent.name.split("-", 2)[-1]
        try:
            trial = json.loads(Path(result_file).read_text())
        except (json.JSONDecodeError, OSError):
            continue
        rewards = (trial.get("verifier_result") or {}).get("rewards") or {}
        passed = bool(rewards) and all(float(v) >= 1.0 for v in rewards.values())
        error = (trial.get("exception_info") or {}).get("exception_type", "")
        counts = agents.setdefault(agent, Counter())
        counts["done"] += 1
        counts["pass" if passed else "fail"] += 1
        if error:
            counts["error"] += 1
        cost = (trial.get("agent_result") or {}).get("cost_usd") or 0
        counts["cost_milli"] += int(cost * 1000)
        at = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
        if trial.get("started_at"):
            started.append(at(trial["started_at"]))
        if trial.get("finished_at"):
            latest.append((at(trial["finished_at"]), agent, trial.get("task_name", "?"), passed))
    latest.sort(reverse=True)
    return {"agents": agents, "since": min(started) if started else None, "latest": latest[:6]}


def render(stamp: str, total_per_agent: int) -> str:
    state = snapshot(stamp)
    agents = state["agents"]
    now = datetime.now(timezone.utc)
    elapsed = (now - state["since"]).total_seconds() if state["since"] else 0
    done = sum(c["done"] for c in agents.values())

    lines = [f"── {stamp}  ·  elapsed {int(elapsed) // 60}m{int(elapsed) % 60:02d}s  ·  {done} trials done"]
    lines.append(f"  {'agent':<14}{'done':>10}{'pass':>7}{'fail':>7}{'env err':>9}{'cost':>9}")
    for agent, counts in sorted(agents.items()):
        target = f"/{total_per_agent}" if total_per_agent else ""
        # Environment errors are called out separately: they are not results, and
        # a column of them is the signal to stop the run rather than wait it out.
        flag = "  ← env errors" if counts["error"] else ""
        lines.append(
            f"  {agent:<14}{str(counts['done']) + target:>10}{counts['pass']:>7}"
            f"{counts['fail']:>7}{counts['error']:>9}{'$' + format(counts['cost_milli'] / 1000, '.2f'):>9}{flag}"
        )
    if done and elapsed:
        rate = done / elapsed
        left = (total_per_agent * len(agents) - done) if total_per_agent else 0
        if left > 0 and rate > 0:
            lines.append(f"  {left} left · ~{int(left / rate) // 60}m at the current rate")

    running = in_flight()
    if running:
        shown = ", ".join(f"{task}×{n}" if n > 1 else task for task, n in running.most_common(6))
        lines.append(f"  in flight ({sum(running.values())}): {shown}")

    for when, agent, task, passed in state["latest"]:
        ago = int((now - when).total_seconds())
        lines.append(f"    {'✅' if passed else '❌'} {agent:<13}{task:<28}{ago // 60}m{ago % 60:02d}s ago")
    return "\n".join(lines)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--stamp", default="")
    ap.add_argument("--total", type=int, default=0, help="trials expected per agent")
    ap.add_argument("--once", action="store_true")
    ap.add_argument("--every", type=float, default=15.0)
    args = ap.parse_args()

    stamp = args.stamp or latest_stamp()
    if not stamp:
        raise SystemExit("no runs in jobs/")
    while True:
        text = render(stamp, args.total)
        if args.once:
            print(text)
            return
        print("\033[2J\033[H" + text, flush=True)
        time.sleep(args.every)


if __name__ == "__main__":
    main()
