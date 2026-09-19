#!/usr/bin/env python3
"""Build the three-way comparison report from a set of job directories.

Reads what each harness actually recorded rather than a single summary line,
because the three record different things in different places: bottega writes a
trajectory per step, Claude Code a stream-json log whose final `result` object
carries the usage, pi a `message_end` per assistant turn. Normalising them here
is what makes step counts and cache figures comparable at all.

    python report.py --rounds 3 --out report.html

Every run is its own pass@1. Nothing is merged across rounds except to show the
spread — a task that passes twice in three rounds is reported as 2/3, never as
"passed", because the difference between those two readings is the whole reason
to run it more than once.
"""

from __future__ import annotations

import argparse
import collections
import json
import statistics as st
from pathlib import Path

import trials

HERE = Path(__file__).resolve().parent
RESULTS = HERE / "results"
# A round is a job for every harness the bench knows, in the order it lists them.
AGENTS = trials.AGENTS


def _int(v) -> int:
    return v if isinstance(v, (int, float)) else 0


def collect(jobs_dir: Path, jobs: list[str]) -> list[dict]:
    """One row per trial, with the round it belongs to.

    A round is one launch of the whole suite across every harness, so it is
    identified by the timestamp the three jobs share — not by position in a
    sorted list, which interleaves the agents and scatters one round across
    three.
    """

    def stamp_of(job: str) -> str:
        for agent in AGENTS:
            if job.endswith(f"-{agent}"):
                return job[: -len(agent) - 1]
        return job

    rows: list[dict] = []
    ungraded: list[dict] = []
    stamps = sorted({stamp_of(job) for job in jobs})
    for job in jobs:
        round_index = stamps.index(stamp_of(job)) + 1
        for result in sorted((jobs_dir / job).glob("*/result.json")):
            data = json.loads(result.read_text())
            exception = (data.get("exception_info") or {}).get("exception_type")
            if exception == "CancelledError":
                continue
            agent = (data.get("agent_info") or {}).get("name") or job.split("-")[-1]
            trial = trials.read_trial(result.parent, agent)
            if trial is None:
                continue
            # A trial the verifier never reached is a hole, not a zero. Counting
            # it as a failure is how thirteen environment failures once moved a
            # three-way comparison by four points, unevenly.
            if not trial.graded:
                ungraded.append(dict(round=round_index, agent=agent, task=trial.task, why=trial.why_ungraded))
                continue
            rows.append(
                dict(
                    round=round_index,
                    agent=agent,
                    task=trial.task,
                    passed=trial.passed,
                    exception=exception,
                    outcome=((data.get("agent_result") or {}).get("metadata") or {}).get("outcome"),
                    cost=trial.cost,
                    reported_cost=trial.reported_cost,
                    steps=trial.n_steps,
                    calls=trial.n_calls,
                    peak=trial.peak_prompt,
                    tools=dict(trial.tools),
                    fresh=trial.tokens["fresh"],
                    out=trial.tokens["output"],
                    cr=trial.tokens["cache_read"],
                    cw=trial.tokens["cache_write"],
                )
            )
    if ungraded:
        print(f"skipped {len(ungraded)} trial(s) the verifier never reached:")
        for u in ungraded:
            print(f"  round {u['round']}  {u['agent']:12} {u['task']:26} {u['why']}")
    return rows


def summarise(rows: list[dict]) -> dict:
    tasks = sorted({r["task"] for r in rows})
    rounds = sorted({r["round"] for r in rows})

    by_round = {}
    for agent in AGENTS:
        by_round[agent] = []
        for rnd in rounds:
            these = [r for r in rows if r["agent"] == agent and r["round"] == rnd]
            by_round[agent].append(
                dict(
                    passed=sum(1 for r in these if r["passed"]),
                    n=len(these),
                    cost=round(sum(r["cost"] for r in these), 2),
                    steps=sum(r.get("steps") or 0 for r in these),
                )
            )

    grid = []
    for task in tasks:
        cell = {}
        for agent in AGENTS:
            these = sorted(
                (r for r in rows if r["agent"] == agent and r["task"] == task), key=lambda r: r["round"]
            )
            cell[agent] = dict(
                runs=[
                    dict(
                        passed=r["passed"],
                        steps=r.get("steps"),
                        cost=round(r["cost"], 2),
                        outcome=r.get("outcome"),
                        exception=r.get("exception"),
                    )
                    for r in these
                ],
                passes=sum(1 for r in these if r["passed"]),
                n=len(these),
                steps_med=int(st.median([r.get("steps") or 0 for r in these])) if these else 0,
                cost_med=round(st.median([r["cost"] for r in these]), 3) if these else 0,
                fresh=int(st.median([r.get("fresh") or 0 for r in these])) if these else 0,
                cr=int(st.median([r.get("cr") or 0 for r in these])) if these else 0,
                cw=int(st.median([r.get("cw") or 0 for r in these])) if these else 0,
                out=int(st.median([r.get("out") or 0 for r in these])) if these else 0,
                peak=int(st.median([r.get("peak") or 0 for r in these])) if these else 0,
            )
        grid.append(dict(task=task, agents=cell))

    totals = {}
    for agent in AGENTS:
        these = [r for r in rows if r["agent"] == agent]
        totals[agent] = dict(
            passed=sum(1 for r in these if r["passed"]),
            n=len(these),
            steps=sum(r.get("steps") or 0 for r in these),
            fresh=sum(r.get("fresh") or 0 for r in these),
            cr=sum(r.get("cr") or 0 for r in these),
            cw=sum(r.get("cw") or 0 for r in these),
            out=sum(r.get("out") or 0 for r in these),
            cost=round(sum(r["cost"] for r in these), 2),
        )

    tools = collections.Counter()
    calls = steps = 0
    for r in rows:
        if r["agent"] != "bottega":
            continue
        tools.update(r.get("tools") or {})
        calls += r.get("calls") or 0
        steps += r.get("steps") or 0

    flips = [
        g["task"] for g in grid if any(0 < g["agents"][a]["passes"] < g["agents"][a]["n"] for a in AGENTS)
    ]

    return dict(
        tasks=tasks,
        rounds=rounds,
        by_round=by_round,
        grid=grid,
        totals=totals,
        tools=dict(tools.most_common()),
        calls_per_step=round(calls / steps, 2) if steps else 0,
        flips=flips,
        trials=len(rows),
    )


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--jobs-dir", default=str(HERE / "jobs"))
    ap.add_argument("--match", default="", help="substring the job names must contain")
    ap.add_argument("--rounds", type=int, default=3)
    ap.add_argument("--out", default=str(RESULTS / "compare.json"))
    args = ap.parse_args()

    jobs_dir = Path(args.jobs_dir)
    names = [p.name for p in jobs_dir.iterdir() if p.is_dir() and (not args.match or args.match in p.name)]
    # A round is a timestamp with a job for every harness. Selecting by "the last
    # N*3 job directories" instead silently absorbs any unrelated run that shares
    # the prefix and shifts the window by one, which is how a round lost an agent.
    by_stamp: dict[str, set[str]] = collections.defaultdict(set)
    for name in names:
        # Split on the agent name, not on the last hyphen: `claude-code` has one.
        for agent in AGENTS:
            if name.endswith(f"-{agent}"):
                by_stamp[name[: -len(agent) - 1]].add(agent)
                break
    complete = sorted(s for s, agents in by_stamp.items() if set(AGENTS) <= agents)
    if not complete:
        raise SystemExit(f"no round in {jobs_dir} has a job for each of {', '.join(AGENTS)}")
    wanted = [f"{stamp}-{agent}" for stamp in complete[-args.rounds :] for agent in AGENTS]
    rows = collect(jobs_dir, wanted)
    summary = summarise(rows)
    summary["jobs"] = wanted
    Path(args.out).write_text(json.dumps(summary, indent=1))
    print(f"{summary['trials']} trials from {len(wanted)} jobs → {args.out}")
    for agent in AGENTS:
        t = summary["totals"][agent]
        print(f"  {agent:<12} {t['passed']}/{t['n']} · {t['steps']} steps · ${t['cost']}")


if __name__ == "__main__":
    main()
