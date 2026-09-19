"""Compare configurations of one harness against each other.

`report.py` answers "how do three harnesses compare"; this answers "did adding
something to bottega change anything", which needs different numbers. Outcome
alone cannot settle it: three identical 20-task runs scored 18/20 each and failed
*different* tasks, so on three tasks the pass count is noise wearing a number.

What a small run can settle is **behaviour**. If a feature is never invoked, no
number downstream of it means anything, and that is worth knowing on its own —
`grep` and `glob` shipped with prompt guidance and got zero uptake. So this
prints uptake first, then the continuous measures (steps, tokens, wall time)
where a paired per-task comparison has some chance of showing through the noise.

    python3 arm_report.py jobs/0810-0139-blit-bare jobs/0810-0139-blit-notes
    python3 arm_report.py --stamp 0810-0139
"""

from __future__ import annotations

import argparse
import json
import statistics
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent

# Tools that put a file in the editor, and so add to what the window is holding.
OPENS_FILE = ("read", "write", "edit")


@dataclass
class Run:
    """One trial: what it scored, what it spent, and what it did."""

    arm: str
    task: str
    trial: str
    resolved: bool = False
    outcome: str = ""
    steps: int = 0
    in_tok: int = 0
    out_tok: int = 0
    cache_read: int = 0
    cache_write: int = 0
    cost: float = 0.0
    peak: int = 0
    wall_s: float = 0.0
    infer_s: float = 0.0
    calls: Counter = field(default_factory=Counter)
    # Editor pressure: how many files the window was holding at its worst.
    peak_open: int = 0
    close_with_note: int = 0

    @property
    def notes_written(self) -> int:
        return self.calls["note_add"] + self.close_with_note


def wall_seconds(trial: dict) -> float:
    start, end = trial.get("started_at"), trial.get("finished_at")
    if not (start and end):
        return 0.0
    fmt = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
    return (fmt(end) - fmt(start)).total_seconds()


def read_trace(run: Run, trace: Path) -> None:
    """Add up what the agent actually did, step by step.

    The editor's file count is tracked rather than counted: with `close` in the
    tool set, distinct paths touched is no longer the number of panes the window
    is holding, which is the thing that costs.
    """
    if not trace.exists():
        return
    open_files: set[str] = set()
    for line in trace.read_text().splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            continue
        run.infer_s += (row.get("ms") or 0) / 1000
        for call in row.get("calls") or []:
            name = call.get("name") or "?"
            args = call.get("arguments") or {}
            run.calls[name] += 1
            if name in OPENS_FILE:
                path = args.get("path")
                if path:
                    open_files.add(Path(str(path)).name)
                    run.peak_open = max(run.peak_open, len(open_files))
            elif name == "close":
                target = Path(str(args.get("target") or args.get("window") or "")).name
                open_files.discard(target)
                if str(args.get("note") or "").strip():
                    run.close_with_note += 1


def collect(job_dir: Path, arm: str) -> list[Run]:
    runs: list[Run] = []
    for result_file in sorted(job_dir.glob("*/result.json")):
        try:
            trial = json.loads(result_file.read_text())
        except (json.JSONDecodeError, OSError):
            continue
        verifier = trial.get("verifier_result") or {}
        rewards = verifier.get("rewards") or {}
        context = trial.get("agent_result") or {}
        meta = context.get("metadata") or {}
        run = Run(
            arm=arm,
            task=trial.get("task_name", "?"),
            trial=trial.get("trial_name", "?"),
            resolved=bool(rewards) and all(float(v) >= 1.0 for v in rewards.values()),
            outcome=meta.get("outcome") or (trial.get("exception_info") or {}).get("exception_type", ""),
            steps=meta.get("steps") or 0,
            in_tok=context.get("n_input_tokens") or 0,
            out_tok=context.get("n_output_tokens") or 0,
            cache_read=context.get("n_cache_tokens") or 0,
            cache_write=meta.get("cache_write") or 0,
            cost=context.get("cost_usd") or 0.0,
            peak=meta.get("peak_prompt_tokens") or 0,
            wall_s=wall_seconds(trial),
        )
        read_trace(run, result_file.parent / "agent" / "trajectory" / "trace.jsonl")
        runs.append(run)
    return runs


def mean(values) -> float:
    nums = [v for v in values if isinstance(v, (int, float))]
    return sum(nums) / len(nums) if nums else 0.0


def spread(values) -> str:
    """Mean ± half-range. On four trials a standard deviation is theatre; the
    range is what actually happened and does not pretend to be a distribution."""
    nums = sorted(v for v in values if isinstance(v, (int, float)))
    if not nums:
        return "—"
    if len(nums) == 1:
        return f"{nums[0]:.0f}"
    return f"{statistics.mean(nums):.0f} [{nums[0]:.0f}–{nums[-1]:.0f}]"


def report(by_arm: dict[str, list[Run]]) -> None:
    arms = list(by_arm)
    tasks = sorted({r.task for runs in by_arm.values() for r in runs})

    print("\n═══ uptake — was the thing used at all ═══\n")
    print(
        f"  {'arm':<18}{'close':>7}{'close+note':>12}{'note_add':>10}{'note_upd':>10}"
        f"{'note_rm':>9}{'open':>6}{'peak files':>12}"
    )
    for arm in arms:
        runs = by_arm[arm]
        c = Counter()
        for r in runs:
            c.update(r.calls)
            c["close_note"] += r.close_with_note
        print(
            f"  {arm:<18}{c['close']:>7}{c['close_note']:>12}{c['note_add']:>10}"
            f"{c['note_update']:>10}{c['note_remove']:>9}{c['open']:>6}"
            f"{max((r.peak_open for r in runs), default=0):>12}"
        )
    print("\n  (totals across every trial in the arm, not per-run averages)")

    print("\n═══ what it cost ═══\n")
    head = f"  {'task':<24}{'arm':<16}{'pass':>6}{'steps':>16}{'in_tok':>18}{'cost':>9}{'wall_s':>16}"
    print(head)
    for task in tasks:
        for arm in arms:
            runs = [r for r in by_arm[arm] if r.task == task]
            if not runs:
                continue
            hits = sum(1 for r in runs if r.resolved)
            print(
                f"  {task:<24}{arm:<16}{f'{hits}/{len(runs)}':>6}"
                f"{spread([r.steps for r in runs]):>16}"
                f"{spread([r.in_tok for r in runs]):>18}"
                f"{mean([r.cost for r in runs]):>8.2f}"
                f"{spread([r.wall_s for r in runs]):>16}"
            )
        print()

    print("═══ totals ═══\n")
    print(
        f"  {'arm':<16}{'pass':>7}{'steps/run':>12}{'in_tok/run':>13}{'out_tok/run':>13}"
        f"{'cost/run':>10}{'wall/run':>10}{'infer/run':>11}{'peak_ctx':>10}"
    )
    for arm in arms:
        runs = by_arm[arm]
        hits = sum(1 for r in runs if r.resolved)
        print(
            f"  {arm:<16}{f'{hits}/{len(runs)}':>7}{mean([r.steps for r in runs]):>12.1f}"
            f"{mean([r.in_tok for r in runs]):>13,.0f}{mean([r.out_tok for r in runs]):>13,.0f}"
            f"{mean([r.cost for r in runs]):>10.2f}{mean([r.wall_s for r in runs]):>10.0f}"
            f"{mean([r.infer_s for r in runs]):>11.0f}{mean([r.peak for r in runs]):>10,.0f}"
        )

    # Paired per task: the same task under both arms is the only comparison with
    # any power here, since between tasks the variance dwarfs any effect.
    if len(arms) == 2:
        a, b = arms
        print(f"\n═══ paired, {b} vs {a} ═══\n")
        print(f"  {'task':<24}{'Δ steps':>12}{'Δ in_tok':>14}{'Δ wall_s':>12}{'Δ pass':>9}")
        for task in tasks:
            ra = [r for r in by_arm[a] if r.task == task]
            rb = [r for r in by_arm[b] if r.task == task]
            if not (ra and rb):
                continue
            d_steps = mean([r.steps for r in rb]) - mean([r.steps for r in ra])
            d_tok = mean([r.in_tok for r in rb]) - mean([r.in_tok for r in ra])
            d_wall = mean([r.wall_s for r in rb]) - mean([r.wall_s for r in ra])
            d_pass = sum(r.resolved for r in rb) - sum(r.resolved for r in ra)
            print(f"  {task:<24}{d_steps:>+12.1f}{d_tok:>+14,.0f}{d_wall:>+12.0f}{d_pass:>+9d}")

    failures = [r for runs in by_arm.values() for r in runs if not r.resolved]
    if failures:
        print("\n═══ did not pass ═══\n")
        for r in sorted(failures, key=lambda r: (r.arm, r.task)):
            print(f"  {r.arm:<16}{r.task:<24}{r.outcome or '?':<20}{r.steps} steps")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("jobs", nargs="*", help="job directories, one per arm")
    ap.add_argument("--stamp", default="", help="find jobs by their timestamp prefix instead")
    ap.add_argument("--jobs-dir", default=str(HERE / "jobs"))
    args = ap.parse_args()

    dirs = [Path(j) for j in args.jobs]
    if args.stamp:
        dirs = sorted(Path(args.jobs_dir).glob(f"{args.stamp}*"))
    if not dirs:
        raise SystemExit("give job directories, or --stamp <prefix>")

    by_arm: dict[str, list[Run]] = {}
    for job in dirs:
        # jobs/0810-0139-blit-notes → blit-notes: a recording keeps the name it was made under
        arm = job.name.split("-", 2)[-1]
        runs = collect(job, arm)
        if runs:
            by_arm[arm] = runs
        print(f"{job.name}: {len(runs)} trial(s)")
    if not by_arm:
        raise SystemExit("no trials found in those jobs")
    report(by_arm)


if __name__ == "__main__":
    main()
