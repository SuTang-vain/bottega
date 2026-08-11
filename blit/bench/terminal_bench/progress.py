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
import re
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
JOBS = HERE / "jobs"

# One mark per trial, and all of them from one alphabet.
#
# The first version mixed registers — ✅ and ❌ as emoji, ▶ · ⚠ as text symbols —
# and the table drifted, because emoji occupy two terminal columns while `ljust`
# counts one. Measuring the mixture cannot fix it: emoji are unambiguously wide,
# but ▶ and ⚠ are *ambiguous*-width, so their column count is the terminal's
# configuration and no table is right everywhere. The fix is to stop mixing, and
# to keep every mark to a single column so colour can carry what shape no longer
# has to.
COLOURS = {
    "pass": "\033[32m", "fail": "\033[31m",
    "pass_slow": "\033[33m", "fail_slow": "\033[35m",
    "running": "\033[36m", "queued": "\033[2m", "ungraded": "\033[1;41m", "unknown": "\033[2m",
}
# ASCII has no check mark: ✓ is U+2713, and its East Asian Width is *Ambiguous* —
# one column in most terminals, two in one configured for CJK, which is the same
# trap emoji set. So it is the default because it reads better, and `--ascii` is
# the escape hatch for a terminal that renders it wide.
GLYPHS = {
    "pass": "✓", "fail": "✗",
    "pass_slow": "✓", "fail_slow": "✗",
    "running": "›", "queued": "·", "ungraded": "!", "unknown": "?",
}
ASCII_GLYPHS = {
    "pass": "+", "fail": "x",
    "pass_slow": "+", "fail_slow": "x",
    "running": ">", "queued": ".", "ungraded": "!", "unknown": "?",
}
RESET = "\033[0m"
# Escape sequences are the only thing on this screen with a width that is not its
# length, and it is exactly zero — a fact, unlike the width of ▶.
ANSI = re.compile(r"\033\[[0-9;]*m")


def mark(kind: str, colour: bool, ascii_only: bool = False) -> str:
    glyph = (ASCII_GLYPHS if ascii_only else GLYPHS)[kind]
    return f"{COLOURS[kind]}{glyph}{RESET}" if colour else glyph


def pad(text: str, columns: int) -> str:
    """Left-justify to display width: character count, less the escape codes."""
    return text + " " * max(0, columns - len(ANSI.sub("", text)))


def latest_stamp() -> str:
    """The most recent run's timestamp prefix, from the job directories.

    A job is `<date>-<time>-<agent>` and the agent's own name may contain dashes
    (`claude-code`), so the stamp is the first two fields and nothing else.
    Splitting from the right instead yields `0810-183426-claude`, which still
    matches one agent's jobs — so the dashboard reports confidently on a third of
    the run without ever looking wrong.
    """
    dirs = sorted(JOBS.glob("[0-9]*-*"), key=lambda p: p.stat().st_mtime, reverse=True)
    return "-".join(dirs[0].name.split("-", 2)[:2]) if dirs else ""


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


def suite_tasks(path: Path) -> list[str]:
    """The tasks a run was asked for, in the order the suite lists them."""
    if not path.exists():
        return []
    return [
        line.strip()
        for line in path.read_text().splitlines()
        if line.strip() and not line.startswith("#")
    ]


def matrix(stamp: str, tasks: list[str], trials: int, colour: bool, plain: bool = False) -> dict[str, dict[str, list[str]]]:
    """Per agent, per task, one mark per trial.

    Harbor makes a trial's directory when it starts and writes `result.json` when
    it ends, so the two together separate *running* from *finished* — and any task
    with neither is still queued. Without that distinction a dashboard can only
    say how many are done, which is the one thing it does not help to know.
    """
    grid: dict[str, dict[str, list[str]]] = {}
    for job in JOBS.glob(f"{stamp}*"):
        agent = job.name.split("-", 2)[-1]
        cells = grid.setdefault(agent, {task: [] for task in tasks})
        for trial_dir in sorted(job.glob("*__*")):
            task = trial_dir.name.split("__")[0]
            if task not in cells:
                cells[task] = []
            result = trial_dir / "result.json"
            if not result.exists():
                cells[task].append(mark("running", colour, plain))
                continue
            try:
                data = json.loads(result.read_text())
            except (json.JSONDecodeError, OSError):
                cells[task].append(mark("unknown", colour, plain))
                continue
            # Graded means it is a result, whatever else went wrong. An agent
            # that ran out of time did something — claude-code hit the 45-minute
            # cap on largest-eigenval after 3.1M tokens and still scored full
            # marks. Only a trial the verifier never reached is an error, and
            # that is the case worth interrupting a run for.
            rewards = (data.get("verifier_result") or {}).get("rewards") or {}
            error = (data.get("exception_info") or {}).get("exception_type", "")
            if not rewards:
                cells[task].append(mark("ungraded", colour, plain))
                continue
            passed = all(float(v) >= 1.0 for v in rewards.values())
            slow = "_slow" if "Timeout" in error else ""
            cells[task].append(mark(("pass" if passed else "fail") + slow, colour, plain))
    for cells in grid.values():
        for task, marks in cells.items():
            cells[task] = marks + [mark("queued", colour, plain)] * max(0, trials - len(marks))
    return grid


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
        # Only an ungraded trial is an environment error. A timeout is the agent
        # running out of time, which is a fact about the agent.
        if not rewards:
            counts["error"] += 1
        elif "Timeout" in error:
            counts["timeout"] += 1
        cost = (trial.get("agent_result") or {}).get("cost_usd") or 0
        counts["cost_milli"] += int(cost * 1000)
        at = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
        if trial.get("started_at"):
            started.append(at(trial["started_at"]))
        if trial.get("finished_at"):
            latest.append((at(trial["finished_at"]), agent, trial.get("task_name", "?"), passed))
    latest.sort(reverse=True)
    return {"agents": agents, "since": min(started) if started else None, "latest": latest[:6]}


def render(stamp: str, total_per_agent: int, tasks: list[str], trials: int, colour: bool = True, plain: bool = False) -> str:
    state = snapshot(stamp)
    agents = state["agents"]
    now = datetime.now(timezone.utc)
    elapsed = (now - state["since"]).total_seconds() if state["since"] else 0
    done = sum(c["done"] for c in agents.values())

    lines = [f"── {stamp}  ·  elapsed {int(elapsed) // 60}m{int(elapsed) % 60:02d}s  ·  {done} trials done"]

    if tasks:
        grid = matrix(stamp, tasks, trials, colour, plain)
        order = sorted(grid)
        lines.append("")
        column = max(14, trials * 2 + 2)
        lines.append("  " + pad("task", 26) + "".join(pad(a, column) for a in order))
        blank = [mark("queued", colour, plain)] * trials
        for task in tasks:
            row = "".join(pad(" ".join(grid[a].get(task, blank)), column) for a in order)
            lines.append("  " + pad(task, 26) + row)
        # The glyph always states the outcome; colour adds that the agent ran out
        # of time. So a pipe with no colour loses the nuance and never the fact —
        # a trial that timed out and still scored full marks is a pass either way.
        legend = [("pass", "pass"), ("fail", "fail"), ("running", "running"),
                  ("queued", "queued"), ("ungraded", "never graded")]
        lines.append(
            "  " + "   ".join(f"{mark(k, colour, plain)} {label}" for k, label in legend)
            + ("   " + COLOURS["pass_slow"] + "amber" + RESET + " = hit the time cap" if colour else "")
        )
        lines.append("")
    lines.append(f"  {'agent':<14}{'done':>10}{'pass':>7}{'fail':>7}{'timeout':>9}{'env err':>9}{'cost':>9}")
    for agent, counts in sorted(agents.items()):
        target = f"/{total_per_agent}" if total_per_agent else ""
        # Environment errors are called out separately: they are not results, and
        # a column of them is the signal to stop the run rather than wait it out.
        flag = "  ← env errors" if counts["error"] else ""
        lines.append(
            f"  {agent:<14}{str(counts['done']) + target:>10}{counts['pass']:>7}"
            f"{counts['fail']:>7}{counts['timeout']:>9}{counts['error']:>9}"
            f"{'$' + format(counts['cost_milli'] / 1000, '.2f'):>9}{flag}"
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
    ap.add_argument("--suite", default=str(HERE / "suite-baseline.txt"),
                    help="the task list, so queued tasks can be shown as queued")
    ap.add_argument("--trials", type=int, default=3, help="attempts per task")
    ap.add_argument("--no-color", action="store_true", help="plain glyphs, for a pipe or a log")
    ap.add_argument("--ascii", action="store_true",
                    help="+ and x instead of the check marks, for a terminal that "
                         "renders ambiguous-width characters as two columns")
    args = ap.parse_args()

    stamp = args.stamp or latest_stamp()
    if not stamp:
        raise SystemExit("no runs in jobs/")
    tasks = suite_tasks(Path(args.suite))
    colour = not args.no_color and sys.stdout.isatty()
    while True:
        text = render(stamp, args.total, tasks, args.trials, colour, args.ascii)
        if args.once:
            print(text)
            return
        print("\033[2J\033[H" + text, flush=True)
        time.sleep(args.every)


if __name__ == "__main__":
    main()
