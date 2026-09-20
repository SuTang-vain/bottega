"""Compare what a rendering change did to the cache, task by task.

Aggregate cache-hit numbers are almost useless here. A suite mixes tasks that end
in four steps with tasks that run forty, and prefix reuse only accumulates with
turns — so a change that helps every long task and hurts every short one can show
up as no change at all, which is exactly what the first attempt reported.

Cost is worse: it moves with run length, and run length moves for reasons that
have nothing to do with caching. db-wal-recovery went from $3.46 to $0.28 across
these runs, and most of that was a prompt fix that let it finish in 8 steps
instead of flailing for 28.

So this pairs by task, reports the hit rate as the clean signal, and shows steps
beside cost so the two are never confused.

    python3 cache_compare.py 0810-183426-blit=baseline 0811-060227-blit=breakpoint
"""

from __future__ import annotations

import argparse
import statistics
from collections import Counter, defaultdict
from pathlib import Path

import trials

HERE = Path(__file__).resolve().parent


def load(job: str) -> dict[str, list[trials.Trial]]:
    out: dict[str, list[trials.Trial]] = defaultdict(list)
    for trial_dir in sorted((HERE / "jobs" / job).glob("*__*")):
        trial = trials.read_trial(trial_dir, "bottega")
        if trial and trial.graded:
            out[trial.task].append(trial)
    return out


def summarise(rows: list[trials.Trial]) -> dict:
    tok: Counter = Counter()
    for row in rows:
        tok.update(row.tokens)
    prompt = tok["fresh"] + tok["cache_read"] + tok["cache_write"]
    return {
        "n": len(rows),
        "hit": tok["cache_read"] / max(1, prompt),
        "cost": statistics.mean([r.cost for r in rows]),
        "steps": statistics.mean([r.n_steps for r in rows]),
        "passed": sum(r.passed for r in rows),
        "cw": tok["cache_write"] / max(1, len(rows)),
    }


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("arms", nargs="+", help="job=label, in the order to compare")
    ap.add_argument(
        "--min-steps", type=int, default=0, help="only tasks whose baseline run took at least this many steps"
    )
    args = ap.parse_args()

    labels: list[str] = []
    data: dict[str, dict[str, list[trials.Trial]]] = {}
    for spec in args.arms:
        job, _, label = spec.partition("=")
        label = label or job
        labels.append(label)
        data[label] = load(job)

    first, last = labels[0], labels[-1]
    tasks = sorted(set(data[first]) & set(data[last]))
    if args.min_steps:
        tasks = [t for t in tasks if summarise(data[first][t])["steps"] >= args.min_steps]

    print(
        f"\n| task | steps {first} | "
        + " | ".join(f"hit {l}" for l in labels)
        + " | "
        + " | ".join(f"${l}" for l in labels)
        + " |"
    )
    print("|---" * (2 + 2 * len(labels)) + "|")
    for task in tasks:
        cells = []
        for label in labels:
            rows = data[label].get(task)
            cells.append(f"{100 * summarise(rows)['hit']:.0f}%" if rows else "—")
        costs = []
        for label in labels:
            rows = data[label].get(task)
            costs.append(f"${summarise(rows)['cost']:.2f}" if rows else "—")
        base = summarise(data[first][task])
        print(f"| {task} | {base['steps']:.0f} | " + " | ".join(cells) + " | " + " | ".join(costs) + " |")

    print("\n| arm | tasks | trial | pass | steps/run | hit | cache write/run | $/run |")
    print("|---|---|---|---|---|---|---|---|")
    for label in labels:
        rows = [r for task in tasks for r in data[label].get(task, [])]
        if not rows:
            continue
        s = summarise(rows)
        print(
            f"| {label} | {len(tasks)} | {s['n']} | {s['passed']}/{s['n']} | {s['steps']:.1f} | "
            f"{100 * s['hit']:.0f}% | {s['cw']:,.0f} | ${s['cost']:.2f} |"
        )

    # Reuse accumulates with turns, so the effect must be read against run length.
    print("\nGrouped by run length (by " + first + "'s step count):\n")
    print("| group | tasks | " + " | ".join(f"hit {l}" for l in labels) + " |")
    print("|---" * (2 + len(labels)) + "|")
    for name, lo, hi in (("short (<10 steps)", 0, 10), ("medium (10–25)", 10, 25), ("long (≥25)", 25, 10**9)):
        group = [t for t in tasks if lo <= summarise(data[first][t])["steps"] < hi]
        if not group:
            continue
        cells = []
        for label in labels:
            rows = [r for t in group for r in data[label].get(t, [])]
            cells.append(f"{100 * summarise(rows)['hit']:.0f}%" if rows else "—")
        print(f"| {name} | {len(group)} | " + " | ".join(cells) + " |")


if __name__ == "__main__":
    main()
