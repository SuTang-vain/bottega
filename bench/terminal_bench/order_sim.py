"""Which windows should paint last, measured on runs already made.

`volatile` is the flag that says "this window changes often enough that its
position must not be guessed at — put it at the end". The journal has always
carried it. The open question is whether the agent's other memory does: notes, a
plan and the conversation change *when the agent decides to*, which recency
cannot predict, and a window in the prefix that changes throws away everything
behind it.

Reordering is a permutation of text that is already recorded, so the answer can
be computed instead of bought. This reads the screens of a finished job, splits
them into per-window blocks, re-emits each screen under a candidate volatile set
using the renderer's own rule — volatile last, then least-recently-changed
first, ties by the order they opened — and reports the prefix each set wins.

    python3 order_sim.py --job jobs/0812-131624-blit

`--user-every K` puts back the half of a session a benchmark does not have. A
run here is one task handed over and then silence, so the conversation window is
nearly static by construction — which is exactly the wrong evidence for deciding
where to paint it. Injecting a message every K steps found the crossover at
K≈6, which is why the chat's flag is `"interactive"` rather than a boolean.

Damage is re-derived here by comparing each window's block with its block on the
previous screen, which is what the renderer's hashes do. The status line is
always emitted last and the header always first, as the renderer does.

One warning about old jobs: before one-command-one-window, a run had a single
terminal that changed every step, and it is the largest block on the screen.
Policies are ranked very differently there — pure LRU scores 21% instead of 45%,
because the journal ties with that terminal and lands in front of it. Prefer
jobs from the current design.
"""

from __future__ import annotations

import argparse
import glob
import os
import re
import statistics
from collections import defaultdict
from pathlib import Path

BLOCK = re.compile(r"(?m)^(?=─── )")
NAMED = re.compile(r"─── (?:(w\d+) (\w+)|(screen))")


def segments(screen: str) -> list[tuple[str, str, str]]:
    """(window id, app, text) in emitted order; header and status are marked."""
    out: list[tuple[str, str, str]] = []
    for part in BLOCK.split(screen):
        if not part:
            continue
        m = NAMED.match(part)
        if m and m.group(2):
            out.append((m.group(1), m.group(2), part))
        elif m and m.group(3):
            out.append(("", "status", part))
        else:
            out.append(("", "header", part))
    return out


def common_prefix(a: str, b: str) -> int:
    limit = min(len(a), len(b))
    i = 0
    while i < limit and a[i] == b[i]:
        i += 1
    return i


def with_a_person(screens: list[str], every: int) -> list[str]:
    """The same run, with somebody talking to it every `every` steps.

    A benchmark run is one message and then silence, so the conversation window
    is nearly static by construction — which is exactly the wrong data to decide
    where to paint it from. This puts the missing half back: a turn is a person
    speaking, some steps, and an answer, so the chat block gains a line at the
    start of each turn and another at its end.
    """
    if every <= 0:
        return screens
    out: list[str] = []
    said: list[str] = []
    for step, screen in enumerate(screens):
        if step % every == 0:
            said.append(f"user: and now the {len(said) + 1}th thing I want")
        elif step % every == every - 1:
            said.append(f"agent: done with the {len(said)}th thing")
        if not said:
            out.append(screen)
            continue
        # Into the chat block, which is where those lines really land.
        parts = BLOCK.split(screen)
        for i, part in enumerate(parts):
            m = NAMED.match(part)
            if m and m.group(2) == "chat":
                parts[i] = part.rstrip("\n") + "\n" + "\n".join(said) + "\n\n"
                break
        out.append("".join(parts))
    return out


def reuse_by_rate(screens: list[str], half_life: float = 6.0) -> list[float]:
    """No flag at all: rank each window by how often it has actually changed.

    `volatile` is a guess at a rate, written once per app by hand. A window keeps
    its own: a decayed count of the steps on which its block moved. The journal
    reaches 1.0 on its own, a file read once and left alone falls away, and a
    notes window that turns out to be written every other step sorts itself to
    the back without anybody deciding that notes are noisy.
    """
    rate: dict[str, float] = {}
    seen: dict[str, int] = {}
    last_text: dict[str, str] = {}
    changed_at: dict[str, int] = {}
    opened_at: dict[str, int] = {}
    previous: str | None = None
    shares: list[float] = []
    decay = 0.5 ** (1 / half_life)

    for step, screen in enumerate(screens):
        segs = segments(screen)
        for wid, app, text in segs:
            if app in ("header", "status"):
                continue
            opened_at.setdefault(wid, step)
            moved = last_text.get(wid) != text
            if moved:
                changed_at[wid] = step
                last_text[wid] = text
            # Decayed, so a window that was busy ten steps ago and is quiet now
            # can come forward again — which is the whole failure of a static flag.
            rate[wid] = rate.get(wid, 0.0) * decay + (1.0 - decay) * (1.0 if moved else 0.0)
            seen[wid] = seen.get(wid, 0) + 1

        header = [s for s in segs if s[1] == "header"]
        status = [s for s in segs if s[1] == "status"]
        windows = [s for s in segs if s[1] not in ("header", "status")]
        windows.sort(key=lambda s: (round(rate[s[0]], 3), changed_at[s[0]], opened_at[s[0]]))
        emitted = "".join(text for _, _, text in header + windows + status)
        if previous is not None:
            shares.append(common_prefix(previous, emitted) / max(1, len(emitted)))
        previous = emitted
    return shares


def reuse_sticky(screens: list[str], threshold: float = 0.34, sample: int = 3) -> list[float]:
    """No flag and no mode: a window that has proved noisy stays at the back.

    The rate policy lost to a hand-written flag because its ranks oscillated, and
    a window that changes *place* breaks the prefix exactly as one that changes
    content does. So this measures the same thing and then refuses to change its
    mind: once a window has moved on more than `threshold` of the steps it has
    been open for, it is painted last for the rest of the session.

    That makes the answer depend on how the session is actually being used rather
    than on what somebody guessed when they wrote the app: the conversation is
    quiet in a batch run and noisy when a person is talking, and this notices.
    """
    moves: dict[str, int] = {}
    seen: dict[str, int] = {}
    sticky: set[str] = set()
    last_text: dict[str, str] = {}
    changed_at: dict[str, int] = {}
    opened_at: dict[str, int] = {}
    previous: str | None = None
    shares: list[float] = []

    for step, screen in enumerate(screens):
        segs = segments(screen)
        for wid, app, text in segs:
            if app in ("header", "status"):
                continue
            fresh = wid not in opened_at
            opened_at.setdefault(wid, step)
            if last_text.get(wid) != text:
                changed_at[wid] = step
                last_text[wid] = text
                # The step a window opens is not evidence of anything: every window
                # changes then, so counting it makes every window look noisy.
                if not fresh:
                    moves[wid] = moves.get(wid, 0) + 1
            if not fresh:
                seen[wid] = seen.get(wid, 0) + 1
            if seen.get(wid, 0) >= sample and moves.get(wid, 0) / seen[wid] > threshold:
                sticky.add(wid)

        header = [s for s in segs if s[1] == "header"]
        status = [s for s in segs if s[1] == "status"]
        windows = [s for s in segs if s[1] not in ("header", "status")]
        windows.sort(key=lambda s: (s[0] in sticky, changed_at[s[0]], opened_at[s[0]]))
        emitted = "".join(text for _, _, text in header + windows + status)
        if previous is not None:
            shares.append(common_prefix(previous, emitted) / max(1, len(emitted)))
        previous = emitted
    return shares


def reuse(screens: list[str], volatile: set[str]) -> list[float]:
    """Prefix share each screen would have kept from the one before it."""
    changed_at: dict[str, int] = {}
    opened_at: dict[str, int] = {}
    last_text: dict[str, str] = {}
    previous: str | None = None
    shares: list[float] = []

    for step, screen in enumerate(screens):
        segs = segments(screen)
        for wid, app, text in segs:
            if app in ("header", "status"):
                continue
            opened_at.setdefault(wid, step)
            if last_text.get(wid) != text:
                changed_at[wid] = step
                last_text[wid] = text

        header = [s for s in segs if s[1] == "header"]
        status = [s for s in segs if s[1] == "status"]
        windows = [s for s in segs if s[1] not in ("header", "status")]
        # The renderer's rule, with `volatile` as the variable under test.
        windows.sort(key=lambda s: (s[1] in volatile, changed_at[s[0]], opened_at[s[0]]))
        emitted = "".join(text for _, _, text in header + windows + status)

        if previous is not None:
            shares.append(common_prefix(previous, emitted) / max(1, len(emitted)))
        previous = emitted
    return shares


#: Each candidate is a set of apps painted last. `journal` is what ships today.
POLICIES: dict[str, set[str] | None | str] = {
    "none (pure LRU)": set(),
    "journal (shipped)": {"journal"},
    "+ notes, tasks": {"journal", "notes", "tasks"},
    "+ notes, tasks, chat": {"journal", "notes", "tasks", "chat"},
    "+ chat only": {"journal", "chat"},
    "memory + terminal": {"journal", "notes", "tasks", "chat", "terminal"},
    # No flag: each window ranked by its own measured change rate.
    "by measured rate": None,
    "sticky: noisy once, last forever": "sticky",
}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--job", action="append", default=[], dest="jobs", required=True)
    ap.add_argument(
        "--user-every",
        type=int,
        default=0,
        metavar="K",
        help="simulate a person speaking every K steps (0 = the run as recorded)",
    )
    args = ap.parse_args()

    runs: list[str] = []
    for job in args.jobs:
        runs += sorted(glob.glob(os.path.join(job, "*", "agent", "trajectory", "steps")))
    if not runs:
        raise SystemExit("no recorded steps under " + ", ".join(args.jobs))

    per_policy: dict[str, list[float]] = defaultdict(list)
    per_run: dict[str, dict[str, float]] = defaultdict(dict)
    for steps_dir in runs:
        files = sorted(
            glob.glob(os.path.join(steps_dir, "*.prompt.txt")),
            key=lambda p: int(re.sub(r"\D", "", os.path.basename(p)) or 0),
        )
        screens = with_a_person([Path(f).read_text(errors="ignore") for f in files], args.user_every)
        if len(screens) < 3:
            continue
        task = Path(steps_dir).parents[2].name
        for name, volatile in POLICIES.items():
            if volatile is None:
                shares = reuse_by_rate(screens)
            elif volatile == "sticky":
                shares = reuse_sticky(screens)
            else:
                shares = reuse(screens, volatile)
            per_policy[name] += shares
            per_run[task][name] = statistics.mean(shares) if shares else 0.0

    width = max(len(name) for name in POLICIES)
    print(f"{len(runs)} run(s), {sum(len(v) for v in per_policy.values()) // len(POLICIES)} turn(s)\n")
    print(f"{'painted last'.ljust(width)}  mean   median")
    base = statistics.mean(per_policy["journal (shipped)"])
    for name in POLICIES:
        shares = per_policy[name]
        mean = statistics.mean(shares)
        mark = "" if name == "journal (shipped)" else f"   {(mean - base) * 100:+.1f} pts"
        print(f"{name.ljust(width)}  {mean:.1%}  {statistics.median(shares):.1%}{mark}")

    print("\nby run")
    for task, results in sorted(per_run.items()):
        best = max(results, key=lambda name: results[name])
        print(
            f"  {task[:38].ljust(38)} "
            + "  ".join(f"{results[name]:.0%}" for name in POLICIES)
            + f"   best: {best}"
        )
    print("  " + " " * 38 + "  ".join(name.split(" ")[0][:5].rjust(4) for name in POLICIES))


if __name__ == "__main__":
    main()
