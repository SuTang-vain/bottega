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

    python3 prefix_sim.py --job jobs/0810-183426-viewport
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


POLICIES = {
    "as-is (今天)": as_is,
    "status 移到最后": status_last,
    "volatile 全部靠后 + status 最后": volatile_last,
    "…且 journal 排在 terminal 前": header_only_once,
    "pane 即 window（上限估计）": panes_as_windows,
}


def prompts_of(steps_dir: str) -> list[str]:
    files = sorted(
        glob.glob(os.path.join(steps_dir, "*.prompt.txt")),
        key=lambda p: int(re.sub(r"\D", "", os.path.basename(p)) or 0),
    )
    return [Path(f).read_text(errors="ignore") for f in files]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--job", default="jobs/0810-183426-viewport")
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
        for name, policy in POLICIES.items():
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
                        died_in[name]["(全同)"] += 1
                previous = text

    print(f"\n{len(runs)} 个运行，{len(shares['as-is (今天)'])} 对相邻屏幕\n")
    print("| 绘制顺序 | 前缀占比中位数 | 均值 | 相对今天 |")
    print("|---|---|---|---|")
    base = statistics.median(shares["as-is (今天)"])
    for name in POLICIES:
        med = statistics.median(shares[name])
        print(f"| {name} | {100 * med:.1f}% | {100 * statistics.mean(shares[name]):.1f}% | "
              f"{'—' if name.startswith('as-is') else f'{med / max(1e-9, base):.2f}×'} |")

    print("\n前缀断在哪一段:\n")
    print("| 绘制顺序 | " + " | ".join(sorted({k for d in died_in.values() for k in d})) + " |")
    keys = sorted({k for d in died_in.values() for k in d})
    print("|---" * (len(keys) + 1) + "|")
    for name in POLICIES:
        total = sum(died_in[name].values()) or 1
        cells = " | ".join(f"{100 * died_in[name][k] / total:.0f}%" for k in keys)
        print(f"| {name} | {cells} |")


if __name__ == "__main__":
    main()
