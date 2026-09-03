# /// script
# requires-python = ">=3.11"
# dependencies = ["rich>=13"]
# ///
"""Live progress for a running benchmark.

A long run is opaque while it happens: results only appear as files, and the
console prints nothing until every agent has finished. This reads the same files
the report will read, so it is never a second source of truth — just an earlier
look at the one that exists.

    uv run progress.py --total 69      # rich, fetched into a throwaway env
    python3 progress.py --once         # plain text, no dependencies
    python3 progress.py --stamp 0810-18

Shows what has finished, what is in flight, what is still queued, and — the
number worth watching — how many trials the verifier never reached. Those cost
no tokens and no time, so a run that is racing is usually a run that is failing.

A trial's state is decided in one place and drawn in two, so the plain view and
the rich one cannot come to disagree about what happened.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import time
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path

import trials

try:  # rich measures character width properly and is nicer; it is not required.
    from rich.console import Console, Group
    from rich.live import Live
    from rich.table import Table
    from rich.text import Text
except ImportError:  # pragma: no cover — the path taken without uv
    Console = None  # type: ignore[assignment]

HERE = Path(__file__).resolve().parent
JOBS = HERE / "jobs"

# The states a trial can be in, and how each is drawn: glyph, ASCII fallback,
# colour, legend (blank means the state is a shade of another one).
#
# An earlier version mixed emoji with text symbols and the table drifted: emoji
# take two terminal columns while `ljust` counts one. Measuring the mixture does
# not fix it either — ✓, › and ⚠ are *ambiguous*-width, so their column count is
# the terminal's configuration rather than a fact. The plain renderer keeps every
# mark to one column and lets colour carry what shape no longer has to; rich
# measures for itself and needs no such care.
STATES: dict[str, tuple[str, str, str, str]] = {
    "pass": ("✓", "+", "green", "pass"),
    "fail": ("✗", "x", "red", "fail"),
    "pass_slow": ("✓", "+", "yellow", ""),
    "fail_slow": ("✗", "x", "magenta", ""),
    "running": ("›", ">", "cyan", "running"),
    "queued": ("·", ".", "dim", "queued"),
    "ungraded": ("!", "!", "bold white on red", "never graded"),
    "unknown": ("?", "?", "dim", ""),
}
ANSI_COLOURS = {
    "green": "\033[32m",
    "red": "\033[31m",
    "yellow": "\033[33m",
    "magenta": "\033[35m",
    "cyan": "\033[36m",
    "dim": "\033[2m",
    "bold white on red": "\033[1;41m",
}
RESET = "\033[0m"
# Escape sequences are the only thing here whose width is not their length, and
# it is exactly zero — a fact, unlike the width of ✓.
ANSI = re.compile(r"\033\[[0-9;]*m")


# ─────────────────────────────── reading ────────────────────────────────


def latest_stamp() -> str:
    """The most recent run's timestamp prefix, from the job directories.

    A job is `<date>-<time>-<agent>` and an agent's name may contain dashes
    (`claude-code`), so the stamp is the first two fields. Splitting from the
    right yields `0810-183426-claude`, which still matches one agent's jobs — so
    the dashboard would report confidently on a third of a run without ever
    looking wrong.
    """
    dirs = sorted(JOBS.glob("[0-9]*-*"), key=lambda p: p.stat().st_mtime, reverse=True)
    return "-".join(dirs[0].name.split("-", 2)[:2]) if dirs else ""


def suite_tasks(path: Path) -> list[str]:
    """The tasks a run was asked for, in the order the suite lists them."""
    if not path.exists():
        return []
    return [ln.strip() for ln in path.read_text().splitlines() if ln.strip() and not ln.startswith("#")]


def in_flight() -> Counter:
    """Running containers by task — what the machine is actually doing now."""
    try:
        out = subprocess.run(
            ["docker", "ps", "--format", "{{.Names}}"], capture_output=True, text=True, timeout=15
        ).stdout
    except Exception:
        return Counter()
    return Counter(name.split("__")[0] for name in out.split() if "__" in name)


def started_when(trial_dir: Path) -> float:
    """When a trial began, so a cell reads left to right in the order it happened.

    Trial directories are named `<task>__<random id>`, so sorting by name orders
    the attempts alphabetically by a random suffix — the first mark in a cell is
    then not the first attempt, and a reader who assumes it is will misread every
    cell. Attempts of one task also run concurrently, so a later one really can
    finish first; that is a fact worth showing, and it can only be seen once the
    order means something.
    """
    result = trial_dir / "result.json"
    if result.exists():
        try:
            at = json.loads(result.read_text()).get("started_at")
            if at:
                return datetime.fromisoformat(at.replace("Z", "+00:00")).timestamp()
        except (json.JSONDecodeError, OSError, ValueError):
            pass
    stat = trial_dir.stat()
    return getattr(stat, "st_birthtime", stat.st_ctime)


_TRIAL_CACHE: dict[tuple[str, float], trials.Trial | None] = {}


def read_one(trial_dir: Path, agent: str):
    """A finished trial, read once and remembered until its result changes.

    Everything the dashboard says about a trial — did it pass, was it graded at
    all, what did it cost — comes from `trials`, so the live view and the report
    cannot come to different conclusions about the same run. Cached on the result
    file's mtime, because a finished trial is settled however often this redraws.
    """
    result = trial_dir / "result.json"
    try:
        key = (str(trial_dir), result.stat().st_mtime)
    except OSError:
        return None
    if key not in _TRIAL_CACHE:
        _TRIAL_CACHE[key] = trials.read_trial(trial_dir, agent)
    return _TRIAL_CACHE[key]


def trial_state(trial_dir: Path, agent: str = "") -> str:
    """The state a cell draws. `running` is this module's business, not `trials`'."""
    if not (trial_dir / "result.json").exists():
        return "running"
    trial = read_one(trial_dir, agent)
    if trial is None:
        return "unknown"
    if not trial.graded:
        return "ungraded"
    return trial.verdict + ("_slow" if trial.timed_out else "")


def attempts_of(stamp: str) -> int:
    """How many attempts per task this run is actually making.

    Read from the run rather than assumed. The dashboard used to draw three
    columns whatever it was watching, so a one-trial run looked two thirds
    unfinished forever — a progress bar that cannot reach its end is worse than
    none, and this one was reporting a suite as incomplete that had finished.
    """
    most = 0
    for job in JOBS.glob(f"{stamp}*"):
        per: Counter = Counter()
        for trial_dir in job.glob("*__*"):
            per[trial_dir.name.split("__")[0]] += 1
        most = max([most, *per.values()]) if per else most
    return most or 1


def read_run(stamp: str, tasks: list[str], attempts: int) -> dict:
    """Everything the dashboard shows, gathered once."""
    grid: dict[str, dict[str, list[str]]] = {}
    totals: dict[str, Counter] = {}
    started: list[datetime] = []
    recent: list[tuple[datetime, str, str, str]] = []
    at = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))

    for job in sorted(JOBS.glob(f"{stamp}*")):
        agent = job.name.split("-", 2)[-1]
        cells = grid.setdefault(agent, {task: [] for task in tasks})
        counts = totals.setdefault(agent, Counter())
        for trial_dir in sorted(job.glob("*__*"), key=started_when):
            task = trial_dir.name.split("__")[0]
            state = trial_state(trial_dir, agent)
            cells.setdefault(task, []).append(state)
            if state == "running":
                continue
            counts["done"] += 1
            counts["pass" if state.startswith("pass") else "fail"] += 1
            if state == "ungraded":
                counts["ungraded"] += 1
            elif state.endswith("_slow"):
                counts["timeout"] += 1
            try:
                data = json.loads((trial_dir / "result.json").read_text())
            except (json.JSONDecodeError, OSError):
                continue
            got = read_one(trial_dir, agent)
            if got:
                counts["cost_milli"] += int(got.cost * 1000)
                counts["claimed_milli"] += int(got.reported_cost * 1000)
            if data.get("started_at"):
                started.append(at(data["started_at"]))
            if data.get("finished_at"):
                recent.append((at(data["finished_at"]), agent, data.get("task_name", "?"), state))
    for cells in grid.values():
        for task, states in cells.items():
            cells[task] = states + ["queued"] * max(0, attempts - len(states))
    recent.sort(reverse=True)
    return {"grid": grid, "totals": totals, "since": min(started) if started else None, "recent": recent[:6]}


def eta(state: dict, target: int) -> str:
    if not (state["since"] and target):
        return ""
    done = sum(c["done"] for c in state["totals"].values())
    elapsed = (datetime.now(UTC) - state["since"]).total_seconds()
    left = target * len(state["totals"]) - done
    if left <= 0 or not done or not elapsed:
        return ""
    return f"{left} left · ~{int(left * elapsed / done) // 60}m at the current rate"


def header(state: dict) -> str:
    done = sum(c["done"] for c in state["totals"].values())
    if not state["since"]:
        return f"{done} trials done"
    seconds = int((datetime.now(UTC) - state["since"]).total_seconds())
    return f"elapsed {seconds // 60}m{seconds % 60:02d}s  ·  {done} trials done"


# ─────────────────────────────── drawing ────────────────────────────────


def plain(stamp: str, state: dict, tasks: list[str], target: int, colour: bool, ascii_only: bool) -> str:
    def draw(kind: str) -> str:
        glyph = STATES[kind][1 if ascii_only else 0]
        return f"{ANSI_COLOURS[STATES[kind][2]]}{glyph}{RESET}" if colour else glyph

    def pad(text: str, columns: int) -> str:
        return text + " " * max(0, columns - len(ANSI.sub("", text)))

    grid, totals = state["grid"], state["totals"]
    order = sorted(grid)
    lines = [f"── {stamp}  ·  {header(state)}", ""]
    if tasks and order:
        width = max(14, max((len(a) for a in order), default=0) + 2)
        lines.append("  " + pad("task", 26) + "".join(pad(a, width) for a in order))
        for task in tasks:
            row = "".join(pad(" ".join(draw(k) for k in grid[a].get(task, [])), width) for a in order)
            lines.append("  " + pad(task, 26) + row)
        legend = "   ".join(f"{draw(k)} {v[3]}" for k, v in STATES.items() if v[3])
        lines.append("  " + legend + ("   amber = hit the time cap" if colour else ""))
        lines.append("")
    lines.append(
        f"  {'agent':<14}{'done':>10}{'pass':>7}{'fail':>7}{'timeout':>9}{'ungraded':>10}{'cost':>9}{'claimed':>10}"
    )
    for agent in order:
        c = totals.get(agent, Counter())
        lines.append(
            f"  {agent:<14}{str(c['done']) + (f'/{target}' if target else ''):>10}{c['pass']:>7}"
            f"{c['fail']:>7}{c['timeout']:>9}{c['ungraded']:>10}"
            f"{'$' + format(c['cost_milli'] / 1000, '.2f'):>9}"
            f"{'$' + format(c['claimed_milli'] / 1000, '.2f'):>10}"
        )
    if pace := eta(state, target):
        lines.append(f"  {pace}")
    running = in_flight()
    if running:
        shown = ", ".join(f"{t}×{n}" if n > 1 else t for t, n in running.most_common(6))
        lines.append(f"  in flight ({sum(running.values())}): {shown}")
    now = datetime.now(UTC)
    for when, agent, task, kind in state["recent"]:
        ago = int((now - when).total_seconds())
        lines.append(f"    {draw(kind)} {agent:<13}{task:<28}{ago // 60}m{ago % 60:02d}s ago")
    return "\n".join(lines)


def fancy(stamp: str, state: dict, tasks: list[str], target: int):
    """The same state as a rich renderable — rich does its own measuring."""
    grid, totals = state["grid"], state["totals"]
    order = sorted(grid)

    def cell(states: list[str]) -> Text:
        out = Text()
        for i, kind in enumerate(states):
            out.append(("" if i == 0 else " ") + STATES[kind][0], style=STATES[kind][2])
        return out

    # Natural widths, not stretched: filling the screen is what the alternate
    # buffer is for, and a table pulled to 140 columns just spreads three marks
    # across sixty of them.
    # `pad_edge` on, so the first and last columns are not flush against the
    # border. Rich's default is off, which reads as a rendering mistake rather
    # than a tight layout.
    board = Table(title=f"{stamp} · {header(state)}", title_justify="left", expand=False, padding=(0, 1))
    board.add_column("task", style="bold", no_wrap=True)
    for agent in order:
        board.add_column(agent, justify="left", no_wrap=True)
    for task in tasks:
        board.add_row(task, *(cell(grid[a].get(task, [])) for a in order))

    summary = Table(show_header=True, expand=False, padding=(0, 1))
    for name, side in (
        ("agent", "left"),
        ("", "left"),
        ("done", "right"),
        ("ok", "right"),
        ("bad", "right"),
        ("slow", "right"),
        ("ungraded", "right"),
        ("cost", "right"),
        ("claimed", "right"),
    ):
        summary.add_column(name, justify=side, no_wrap=True)
    for agent in order:
        c = totals.get(agent, Counter())
        filled = min(14, int(14 * c["done"] / target)) if target else 0
        bar = Text("━" * filled, style="green") + Text("━" * (14 - filled), style="dim")
        summary.add_row(
            agent,
            bar,
            f"{c['done']}/{target}" if target else str(c["done"]),
            Text(str(c["pass"]), style="green"),
            Text(str(c["fail"]), style="red"),
            Text(str(c["timeout"]), style="yellow"),
            Text(str(c["ungraded"]), style="bold white on red" if c["ungraded"] else "dim"),
            f"${c['cost_milli'] / 1000:.2f}",
            Text(f"${c['claimed_milli'] / 1000:.2f}", style="dim"),
        )

    legend = Text("  ")
    for glyph, _, style, label in STATES.values():
        if label:
            legend.append(glyph, style=style)
            legend.append(f" {label}   ")
    legend.append("amber = hit the time cap", style="yellow")

    tail = Text()
    if pace := eta(state, target):
        tail.append(f"  {pace}\n", style="dim")
    running = in_flight()
    if running:
        shown = ", ".join(f"{t}×{n}" if n > 1 else t for t, n in running.most_common(6))
        tail.append(f"  in flight ({sum(running.values())}): ", style="cyan")
        tail.append(shown + "\n", style="dim")
    now = datetime.now(UTC)
    for when, agent, task, kind in state["recent"]:
        ago = int((now - when).total_seconds())
        tail.append("    ")
        tail.append(STATES[kind][0], style=STATES[kind][2])
        tail.append(f" {agent:<13}{task:<28}", style="dim")
        tail.append(f"{ago // 60}m{ago % 60:02d}s ago\n", style="dim")
    return Group(board, legend, Text(), summary, tail)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--stamp", default="")
    ap.add_argument("--total", type=int, default=0, help="trials expected per agent")
    ap.add_argument("--once", action="store_true")
    ap.add_argument("--every", type=float, default=5.0)
    ap.add_argument("--suite", default=str(HERE / "suite-baseline.txt"))
    ap.add_argument(
        "--trials", type=int, default=0, help="attempts per task; inferred from the run when not given"
    )
    ap.add_argument("--no-color", action="store_true")
    ap.add_argument("--plain", action="store_true", help="skip rich even when it is installed")
    ap.add_argument("--ascii", action="store_true", help="+ and x, for a terminal that draws ✓ wide")
    ap.add_argument(
        "--windowed", action="store_true", help="draw in the normal buffer instead of taking the whole screen"
    )
    args = ap.parse_args()

    stamp = args.stamp or latest_stamp()
    if not stamp:
        raise SystemExit("no runs in jobs/")
    tasks = suite_tasks(Path(args.suite))
    attempts = args.trials or attempts_of(stamp)
    gather = lambda: read_run(stamp, tasks, attempts)

    if Console is not None and not (args.plain or args.ascii):
        console = Console(no_color=args.no_color)
        if args.once:
            console.print(fancy(stamp, gather(), tasks, args.total))
            return
        with Live(
            fancy(stamp, gather(), tasks, args.total),
            console=console,
            refresh_per_second=4,
            # The alternate screen: the dashboard owns the terminal while it runs
            # and hands it back with the scrollback intact, rather than leaving a
            # hundred redrawn copies of itself in the history.
            screen=not args.windowed,
        ) as live:
            while True:
                time.sleep(args.every)
                live.update(fancy(stamp, gather(), tasks, args.total))

    colour = not args.no_color and sys.stdout.isatty()
    if args.once:
        print(plain(stamp, gather(), tasks, args.total, colour, args.ascii))
        return
    full = colour and not args.windowed
    if full:
        print("\033[?1049h\033[?25l", end="", flush=True)  # alternate screen, hide cursor
    try:
        while True:
            text = plain(stamp, gather(), tasks, args.total, colour, args.ascii)
            print("\033[2J\033[H" + text, flush=True)
            time.sleep(args.every)
    except KeyboardInterrupt:
        pass
    finally:
        if full:
            print("\033[?25h\033[?1049l", end="", flush=True)  # give the terminal back


if __name__ == "__main__":
    main()
