"""What a different paint order would have cached, measured on runs already made.

Cache reuse is prefix-only on every API we can reach, so the whole question is
how much of the screen survives unchanged at the front. Today's answer is 13%,
and the reason is structural rather than subtle: the terminal is 55% of a typical
screen and changes on almost every step, and the status line — which carries the
step number, so it changes by definition — sits between the packed windows and
the docked ones, guaranteeing that notes, tasks and the journal are never reused.

Reordering is a permutation of segments that are already recorded, so its effect
can be computed rather than run. This takes the screens from a finished job,
splits them into named segments, re-emits them under a candidate policy, and
reports the prefix each policy would have won — before any of it is built.

    python3 prefix_sim.py --job jobs/0810-183426-blit

**The question this was built to answer has been answered, and the answer
shipped.** On the 1209 turns of the 0810-1834 baseline: splitting the composite
windows and leaving the pieces in place is 1.24×, reordering without splitting is
1.18×, and doing both is **4.09×** — 13.4% to 54.8% median prefix. So there are
no panes any more; one file, one command and one search each get a window, and
the window manager paints least-recently-changed first.

Two consequences for anyone running this again. Against a *recent* job the split
policies are close to no-ops, because the recorded screens are already split —
`as-is` on such a job is the shipped design, not the old one. And the reorder
policy will read slightly *worse* than `as-is` there, because the real renderer
already orders by damage and this one re-derives that order from emitted text,
which is a noisier signal than the renderer's own hashes.
"""

from __future__ import annotations

import argparse
import glob
import os
import re
import statistics
from collections import defaultdict
from pathlib import Path

# A screen is a run of blocks, each starting with `─── `. The first chunk is the
# workspace header, which no block marker precedes.
BLOCK = re.compile(r"(?m)^(?=─── )")
NAMED = re.compile(r"─── (?:(w\d+) (\w+)|(screen))")

#: Apps whose content is a log of what just happened, so they change every step
#: whatever else does. Where they sit decides everything behind them.
VOLATILE = ("terminal", "journal")


def segments(screen: str) -> list[tuple[str, str]]:
    """(name, text) in emitted order. `header` and `status` are not windows."""
    out: list[tuple[str, str]] = []
    for part in BLOCK.split(screen):
        if not part:
            continue
        m = NAMED.match(part)
        if m and m.group(2):
            out.append((m.group(2), part))
        elif m and m.group(3):
            out.append(("status", part))
        else:
            out.append(("header", part))
    return out


def common_prefix(a: str, b: str) -> int:
    limit = min(len(a), len(b))
    i = 0
    while i < limit and a[i] == b[i]:
        i += 1
    return i


# ─────────────────────────────── policies ───────────────────────────────
#
# Each takes the segments of one screen and returns them in the order it would
# emit them. They may only permute: changing content is a different experiment.


def as_is(segs: list[tuple[str, str]]) -> list[tuple[str, str]]:
    return segs


def status_last(segs: list[tuple[str, str]]) -> list[tuple[str, str]]:
    """Move the step counter behind everything it currently invalidates."""
    body = [s for s in segs if s[0] != "status"]
    tail = [s for s in segs if s[0] == "status"]
    return body + tail


def volatile_last(segs: list[tuple[str, str]]) -> list[tuple[str, str]]:
    """Everything that changes by its nature goes to the back, status included.

    The order among the stable segments is left exactly as it was: this measures
    the cost of *where the noisy things sit*, not of re-sorting the quiet ones.
    """
    head = [s for s in segs if s[0] not in VOLATILE and s[0] != "status"]
    noisy = [s for s in segs if s[0] in VOLATILE]
    tail = [s for s in segs if s[0] == "status"]
    return head + noisy + tail


def header_only_once(segs: list[tuple[str, str]]) -> list[tuple[str, str]]:
    """volatile_last, and the terminal after the journal.

    Of the two log-shaped windows the terminal is by far the larger, so whichever
    of them changes less often should go first. This is the same idea applied
    inside the noisy group.
    """
    head = [s for s in segs if s[0] not in VOLATILE and s[0] != "status"]
    journal = [s for s in segs if s[0] == "journal"]
    terminal = [s for s in segs if s[0] == "terminal"]
    tail = [s for s in segs if s[0] == "status"]
    return head + journal + terminal + tail


def split_hot_windows(segs):
    """What the screen would look like if a pane were a window.

    The proposal is that no app owns a composite window: every file in the editor
    and every command in the terminal is a window of its own, ordered by the
    window manager like any other. Its cache value is that the hot thing shrinks —
    today the terminal changes as one 55% block, and only its last command is
    actually new.

    This approximates it by cutting the recorded terminal and editor blocks at
    their internal headers and emitting the pieces in place. It cannot simulate
    the extra title bar each window would pay for, so read the result as a
    ceiling rather than a forecast.
    """
    out = []
    for name, part in segs:
        if name == "terminal":
            pieces = re.split(r"(?m)^(?=c\d+ \$ )", part)
            out += [(f"{name}#{i}", p) for i, p in enumerate(pieces) if p]
        elif name == "editor":
            pieces = re.split(r"(?m)^(?=\[[^\]]+\] ln )", part)
            out += [(f"{name}#{i}", p) for i, p in enumerate(pieces) if p]
        else:
            out.append((name, part))
    return out


def panes_as_windows(segs):
    return split_hot_windows(volatile_last(segs))


def piece_name(name: str, part: str) -> str:
    """A name for a split piece that means the same thing on the next screen.

    Position will not do: `terminal#3` is a different command once an earlier one
    is closed or folded, and comparing a piece against whatever landed at its
    index measures churn that the real thing would not have. The pieces carry
    their own identity — a command id, a file path — so use it.
    """
    head = part.split("\n", 1)[0]
    m = re.match(r"c(\d+) \$ ", head)
    if m:
        return f"terminal:c{m.group(1)}"
    m = re.match(r"\[([^\]]+)\] ln ", head)
    if m:
        return f"editor:{m.group(1)}"
    return name


class LruWindows:
    """Split the composites *and* paint least-recently-changed first.

    The two halves of the proposal are separable and only one of them was ever
    measured. Splitting alone (`panes_as_windows`) leaves each piece where it sat,
    so a new command still lands in front of ten stable ones and the prefix dies
    in exactly the same place — which is what that policy measured, and why it
    measured nothing.

    The value is supposed to come from the *order*: once a command is a window,
    the window manager can sort it like any other, and the one thing that changed
    goes last. That needs memory across screens, which a stateless policy cannot
    have, so this one keeps its own.
    """

    def __init__(self, split: bool = True) -> None:
        self.split = split
        self.changed: dict[str, int] = {}
        self.text: dict[str, str] = {}
        self.step = 0

    def __call__(self, segs: list[tuple[str, str]]) -> list[tuple[str, str]]:
        self.step += 1
        pieces = split_hot_windows(segs) if self.split else list(segs)
        named = [(piece_name(n, p), p) for n, p in pieces]
        for name, part in named:
            if self.text.get(name) != part:
                self.text[name] = part
                self.changed[name] = self.step
        head = [s for s in named if s[0] == "header"]
        tail = [s for s in named if s[0] == "status"]
        body = [s for s in named if s[0] not in ("header", "status")]
        body.sort(key=lambda s: self.changed.get(s[0], 0))
        return head + body + tail


POLICIES = {
    "as-is (today)": as_is,
    "status last": status_last,
    "all volatile last + status last": volatile_last,
    "…and journal before terminal": header_only_once,
    "pane as window (split in place)": panes_as_windows,
    "reorder only, no split (LRU)": LruWindows(split=False),
    "pane as window + LRU reorder": LruWindows(split=True),
}


def prompts_of(steps_dir: str) -> list[str]:
    files = sorted(
        glob.glob(os.path.join(steps_dir, "*.prompt.txt")),
        key=lambda p: int(re.sub(r"\D", "", os.path.basename(p)) or 0),
    )
    return [Path(f).read_text(errors="ignore") for f in files]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--job", default="jobs/0810-183426-blit")
    ap.add_argument("--limit", type=int, default=0, help="only this many runs")
    args = ap.parse_args()

    runs = sorted(glob.glob(os.path.join(args.job, "*", "agent", "trajectory", "steps")))
    if args.limit:
        runs = runs[: args.limit]
    if not runs:
        raise SystemExit(f"no recorded steps under {args.job}")

    shares: dict[str, list[float]] = defaultdict(list)
    died_in: dict[str, defaultdict] = {name: defaultdict(int) for name in POLICIES}

    for steps_dir in runs:
        screens = prompts_of(steps_dir)
        # A stateful policy remembers when each window last changed, and that
        # memory belongs to one run: carrying it into the next would date every
        # window in it to a screen from another task.
        for name, make in POLICIES.items():
            policy = (
                make()
                if isinstance(make, type)
                else (LruWindows(split=make.split) if isinstance(make, LruWindows) else make)
            )
            previous = None
            for screen in screens:
                emitted = policy(segments(screen))
                text = "".join(part for _, part in emitted)
                if previous is not None:
                    hit = common_prefix(previous, text)
                    shares[name].append(hit / max(1, len(text)))
                    # which segment the prefix died in
                    at = 0
                    for seg_name, part in emitted:
                        if at <= hit < at + len(part):
                            died_in[name][seg_name] += 1
                            break
                        at += len(part)
                    else:
                        died_in[name]["(identical)"] += 1
                previous = text

    print(f"\n{len(runs)} runs, {len(shares['as-is (today)'])} adjacent screen pairs\n")
    print("| paint order | median prefix share | mean | vs today |")
    print("|---|---|---|---|")
    base = statistics.median(shares["as-is (today)"])
    for name in POLICIES:
        med = statistics.median(shares[name])
        print(
            f"| {name} | {100 * med:.1f}% | {100 * statistics.mean(shares[name]):.1f}% | "
            f"{'—' if name.startswith('as-is') else f'{med / max(1e-9, base):.2f}×'} |"
        )

    print("\nWhere the prefix breaks:\n")
    print("| paint order | " + " | ".join(sorted({k for d in died_in.values() for k in d})) + " |")
    keys = sorted({k for d in died_in.values() for k in d})
    print("|---" * (len(keys) + 1) + "|")
    for name in POLICIES:
        total = sum(died_in[name].values()) or 1
        cells = " | ".join(f"{100 * died_in[name][k] / total:.0f}%" for k in keys)
        print(f"| {name} | {cells} |")


if __name__ == "__main__":
    main()
