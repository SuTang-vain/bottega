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

Damage is re-derived here by comparing each window's block with its block on the
previous screen, which is what the renderer's hashes do. The status line is
always emitted last and the header always first, as the renderer does.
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
POLICIES: dict[str, set[str] | None] = {
    "none (pure LRU)": set(),
    "journal (shipped)": {"journal"},
    "+ notes, tasks": {"journal", "notes", "tasks"},
    "+ notes, tasks, chat": {"journal", "notes", "tasks", "chat"},
    "+ chat only": {"journal", "chat"},
    "memory + terminal": {"journal", "notes", "tasks", "chat", "terminal"},
    # No flag: each window ranked by its own measured change rate.
    "by measured rate": None,
}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--job", action="append", default=[], dest="jobs", required=True)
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
        screens = [Path(f).read_text(errors="ignore") for f in files]
        if len(screens) < 3:
            continue
        task = Path(steps_dir).parents[2].name
        for name, volatile in POLICIES.items():
            shares = reuse_by_rate(screens) if volatile is None else reuse(screens, volatile)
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
        print(f"  {task[:38].ljust(38)} " + "  ".join(f"{results[name]:.0%}" for name in POLICIES) + f"   best: {best}")
    print("  " + " " * 38 + "  ".join(name.split(" ")[0][:5].rjust(4) for name in POLICIES))


if __name__ == "__main__":
    main()
