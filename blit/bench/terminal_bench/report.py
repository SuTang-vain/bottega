#!/usr/bin/env python3
"""Build the three-way comparison report from a set of job directories.

Reads what each harness actually recorded rather than a single summary line,
because the three record different things in different places: viewport writes a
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
import re
import statistics as st
from pathlib import Path

HERE = Path(__file__).resolve().parent
AGENTS = ("viewport", "claude-code", "pi")


def _int(v) -> int:
    return v if isinstance(v, (int, float)) else 0


def usage_viewport(trial: Path) -> dict | None:
    """Per-step trace: the only source that survives a killed run."""
    trace = trial / "agent" / "trajectory" / "trace.jsonl"
    if not trace.exists():
        return None
    total = collections.Counter()
    steps = peak = calls = 0
    tools: collections.Counter = collections.Counter()
    for line in trace.read_text().splitlines():
        row = json.loads(line)
        steps += 1
        calls += len(row["calls"])
        for call in row["calls"]:
            tools[call["name"]] += 1
        total["fresh"] += _int(row.get("in"))
        total["out"] += _int(row.get("out"))
        total["cr"] += _int(row.get("cache_read"))
        total["cw"] += _int(row.get("cache_write"))
        peak = max(peak, _int(row.get("prompt_tokens")))
    if not steps:
        return None
    return dict(steps=steps, calls=calls, peak=peak, tools=dict(tools), **total)


def usage_claude_code(trial: Path) -> dict | None:
    """The final `result` object carries the whole run's usage."""
    log = trial / "agent" / "claude-code.txt"
    if not log.exists():
        return None
    last = None
    for line in log.read_text(errors="replace").splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if event.get("type") == "result":
            last = event
    if not last:
        return None
    u = last.get("usage") or {}
    return dict(steps=_int(last.get("num_turns")), calls=0, peak=0, tools={},
                fresh=_int(u.get("input_tokens")), cw=_int(u.get("cache_creation_input_tokens")),
                cr=_int(u.get("cache_read_input_tokens")), out=_int(u.get("output_tokens")))


def usage_pi(trial: Path) -> dict | None:
    """One `message_end` per assistant turn, each with its own usage."""
    log = trial / "agent" / "pi.txt"
    if not log.exists():
        return None
    total = collections.Counter()
    steps = 0
    for line in log.read_text(errors="replace").splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if event.get("type") != "message_end":
            continue
        message = event.get("message") or {}
        if message.get("role") != "assistant":
            continue
        steps += 1
        u = message.get("usage") or {}
        total["fresh"] += _int(u.get("input"))
        total["out"] += _int(u.get("output"))
        total["cr"] += _int(u.get("cacheRead"))
        total["cw"] += _int(u.get("cacheWrite"))
    return dict(steps=steps, calls=0, peak=0, tools={}, **total) if steps else None


READERS = {"viewport": usage_viewport, "claude-code": usage_claude_code, "pi": usage_pi}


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

    rows = []
    stamps = sorted({stamp_of(job) for job in jobs})
    for job in jobs:
        round_index = stamps.index(stamp_of(job)) + 1
        for result in sorted((jobs_dir / job).glob("*/result.json")):
            data = json.loads(result.read_text())
            exception = (data.get("exception_info") or {}).get("exception_type")
            if exception == "CancelledError":
                continue
            agent = (data.get("agent_info") or {}).get("name") or job.split("-")[-1]
            rewards = (data.get("verifier_result") or {}).get("rewards")
            usage = READERS[agent](result.parent) or {}
            rows.append(dict(
                round=round_index, agent=agent, task=data.get("task_name"),
                passed=bool(rewards) and all(float(v) >= 1 for v in rewards.values()),
                exception=exception,
                outcome=((data.get("agent_result") or {}).get("metadata") or {}).get("outcome"),
                cost=(data.get("agent_result") or {}).get("cost_usd") or 0.0,
                **usage))
    return rows


def summarise(rows: list[dict]) -> dict:
    tasks = sorted({r["task"] for r in rows})
    rounds = sorted({r["round"] for r in rows})

    by_round = {}
    for agent in AGENTS:
        by_round[agent] = []
        for rnd in rounds:
            these = [r for r in rows if r["agent"] == agent and r["round"] == rnd]
            by_round[agent].append(dict(
                passed=sum(1 for r in these if r["passed"]), n=len(these),
                cost=round(sum(r["cost"] for r in these), 2),
                steps=sum(r.get("steps") or 0 for r in these)))

    grid = []
    for task in tasks:
        cell = {}
        for agent in AGENTS:
            these = sorted((r for r in rows if r["agent"] == agent and r["task"] == task),
                           key=lambda r: r["round"])
            cell[agent] = dict(
                runs=[dict(passed=r["passed"], steps=r.get("steps"), cost=round(r["cost"], 2),
                           outcome=r.get("outcome"), exception=r.get("exception")) for r in these],
                passes=sum(1 for r in these if r["passed"]), n=len(these),
                steps_med=int(st.median([r.get("steps") or 0 for r in these])) if these else 0,
                cost_med=round(st.median([r["cost"] for r in these]), 3) if these else 0,
                fresh=int(st.median([r.get("fresh") or 0 for r in these])) if these else 0,
                cr=int(st.median([r.get("cr") or 0 for r in these])) if these else 0,
                cw=int(st.median([r.get("cw") or 0 for r in these])) if these else 0,
                out=int(st.median([r.get("out") or 0 for r in these])) if these else 0,
                peak=int(st.median([r.get("peak") or 0 for r in these])) if these else 0)
        grid.append(dict(task=task, agents=cell))

    totals = {}
    for agent in AGENTS:
        these = [r for r in rows if r["agent"] == agent]
        totals[agent] = dict(
            passed=sum(1 for r in these if r["passed"]), n=len(these),
            steps=sum(r.get("steps") or 0 for r in these),
            fresh=sum(r.get("fresh") or 0 for r in these),
            cr=sum(r.get("cr") or 0 for r in these),
            cw=sum(r.get("cw") or 0 for r in these),
            out=sum(r.get("out") or 0 for r in these),
            cost=round(sum(r["cost"] for r in these), 2))

    tools = collections.Counter()
    calls = steps = 0
    for r in rows:
        if r["agent"] != "viewport":
            continue
        tools.update(r.get("tools") or {})
        calls += r.get("calls") or 0
        steps += r.get("steps") or 0

    flips = [g["task"] for g in grid
             if any(0 < g["agents"][a]["passes"] < g["agents"][a]["n"] for a in AGENTS)]

    return dict(tasks=tasks, rounds=rounds, by_round=by_round, grid=grid, totals=totals,
                tools=dict(tools.most_common()), calls_per_step=round(calls / steps, 2) if steps else 0,
                flips=flips, trials=len(rows))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--jobs-dir", default=str(HERE / "jobs"))
    ap.add_argument("--match", default="", help="substring the job names must contain")
    ap.add_argument("--rounds", type=int, default=3)
    ap.add_argument("--out", default=str(HERE / "compare.json"))
    args = ap.parse_args()

    jobs_dir = Path(args.jobs_dir)
    names = [p.name for p in jobs_dir.iterdir()
             if p.is_dir() and (not args.match or args.match in p.name)]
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
    wanted = [f"{stamp}-{agent}" for stamp in complete[-args.rounds:] for agent in AGENTS]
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
