"""One price card, applied to everyone's raw token counts.

Each harness bills itself, and they do not agree. Measured on the same task with
the same model:

  * viewport  reports input as fresh + cache-read + cache-write, priced correctly
  * claude-code  the same definition, priced correctly
  * pi  omits cache-write from its input count, and prices with the wrong card
        entirely — `@mariozechner/pi-coding-agent` 0.73.1 was published before
        Claude Opus 5 existed, so its catalog has no entry for the model and it
        falls back to gpt-5.4-mini's numbers ($0.75/$3.50/$0.15, cache-write
        free). On chess-best-move that reported $0.023 for $0.164 of tokens.

There is no newer pi to install: 0.73.1 is the latest published version. Patching
the catalog inside the container would mean changing the agent under test in the
middle of an experiment, and would not repair a single trajectory already
recorded.

So cost is recomputed here instead, from token counts that every harness records
correctly, against one card. It is exact rather than approximate — cost is tokens
times price and both are known — it applies retroactively to every run ever
recorded, and it protects the comparison from any of the three drifting later.

    python3 pricing.py --stamp 0810-1834
"""

from __future__ import annotations

import argparse
import glob
import json
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
JOBS = HERE / "jobs"

# Claude Opus 5 on OpenRouter, dollars per million tokens. The cache-write rate
# is the one that decides these comparisons: it is 12.5× a cache read, so a
# harness that repaints its prompt pays an order of magnitude more for the same
# tokens than one that appends to it.
PRICE = {"fresh": 5.0, "cache_read": 0.5, "cache_write": 6.25, "output": 25.0}

FIELDS = ("fresh", "cache_read", "cache_write", "output")


def cost(tokens: dict[str, float]) -> float:
    return sum(tokens.get(field, 0) * PRICE[field] for field in FIELDS) / 1e6


# ─────────────────────── reading each harness's own books ───────────────


def viewport_tokens(trial: Path) -> Counter | None:
    """viewport writes one line per step, with the usage that step was billed."""
    trace = trial / "agent" / "trajectory" / "trace.jsonl"
    if not trace.exists():
        return None
    tokens = Counter()
    for line in trace.read_text().splitlines():
        if not line.strip():
            continue
        try:
            step = json.loads(line)
        except json.JSONDecodeError:
            continue
        tokens["fresh"] += step.get("in", 0)
        tokens["cache_read"] += step.get("cache_read", 0)
        tokens["cache_write"] += step.get("cache_write", 0)
        tokens["output"] += step.get("out", 0)
        tokens["steps"] += 1
    return tokens or None


def claude_code_tokens(trial: Path) -> Counter | None:
    """Claude Code totals its own run; the cache split is under `extra`."""
    path = trial / "agent" / "trajectory.json"
    if not path.exists():
        return None
    try:
        metrics = (json.loads(path.read_text()).get("final_metrics") or {})
    except (json.JSONDecodeError, OSError):
        return None
    if not metrics:
        return None
    extra = metrics.get("extra") or {}
    read = extra.get("total_cache_read_input_tokens", 0)
    written = extra.get("total_cache_creation_input_tokens", 0)
    return Counter({
        # `total_prompt_tokens` already includes both cache figures, so fresh
        # input is what is left of it — not the whole of it.
        "fresh": max(0, metrics.get("total_prompt_tokens", 0) - read - written),
        "cache_read": read,
        "cache_write": written,
        "output": metrics.get("total_completion_tokens", 0),
        "steps": metrics.get("total_steps", 0),
    })


def pi_tokens(trial: Path) -> Counter | None:
    """pi records usage on every assistant message; the counts are sound."""
    sessions = sorted((trial / "agent" / "pi" / "sessions").glob("*.jsonl"))
    if not sessions:
        return None
    tokens = Counter()
    for line in sessions[0].read_text().splitlines():
        try:
            usage = ((json.loads(line).get("message") or {}).get("usage"))
        except json.JSONDecodeError:
            continue
        if not usage:
            continue
        tokens["fresh"] += usage.get("input", 0)
        tokens["cache_read"] += usage.get("cacheRead", 0)
        tokens["cache_write"] += usage.get("cacheWrite", 0)
        tokens["output"] += usage.get("output", 0)
        tokens["steps"] += 1
    return tokens or None


READERS = {"viewport": viewport_tokens, "claude-code": claude_code_tokens, "pi": pi_tokens}


def read_trial(trial: Path, agent: str) -> dict | None:
    reader = READERS.get(agent)
    tokens = reader(trial) if reader else None
    if tokens is None:
        return None
    try:
        result = json.loads((trial / "result.json").read_text())
    except (json.JSONDecodeError, OSError):
        result = {}
    reported = (result.get("agent_result") or {}).get("cost_usd") or 0.0
    rewards = (result.get("verifier_result") or {}).get("rewards") or {}
    return {
        "agent": agent,
        "task": result.get("task_name", trial.name.split("__")[0]),
        "passed": bool(rewards) and all(float(v) >= 1.0 for v in rewards.values()),
        "tokens": tokens,
        "reported": reported,
        "actual": cost(tokens),
    }


def collect(stamp: str) -> list[dict]:
    rows = []
    for job in sorted(JOBS.glob(f"{stamp}*")):
        agent = job.name.split("-", 2)[-1]
        for trial in sorted(job.glob("*__*")):
            row = read_trial(trial, agent)
            if row:
                rows.append(row)
    return rows


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--stamp", required=True, help="job timestamp prefix, e.g. 0810-1834")
    ap.add_argument("--per-task", action="store_true")
    args = ap.parse_args()

    rows = collect(args.stamp)
    if not rows:
        raise SystemExit(f"no trials under jobs/{args.stamp}*")

    by_agent: dict[str, list[dict]] = {}
    for row in rows:
        by_agent.setdefault(row["agent"], []).append(row)

    print(f"\nprice card: " + ", ".join(f"{k} ${v}/M" for k, v in PRICE.items()) + "\n")
    print("| harness | runs | steps/run | fresh | cache read | cache write | output | "
          "input total | cache hit | as billed | as reported | error |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|")
    for agent, group in sorted(by_agent.items()):
        n = len(group)
        total = Counter()
        for row in group:
            total.update(row["tokens"])
        billed = sum(r["actual"] for r in group) / n
        reported = sum(r["reported"] for r in group) / n
        supplied = total["fresh"] + total["cache_read"] + total["cache_write"]
        skew = f"{billed / reported:.1f}×" if reported else "—"
        print(
            f"| {agent} | {n} | {total['steps'] / n:.1f} | {total['fresh'] / n:,.0f} | "
            f"{total['cache_read'] / n:,.0f} | {total['cache_write'] / n:,.0f} | "
            f"{total['output'] / n:,.0f} | {supplied / n:,.0f} | "
            f"{100 * total['cache_read'] / max(1, supplied):.0f}% | "
            f"${billed:.2f} | ${reported:.2f} | {skew} |"
        )

    if args.per_task:
        print("\n| task | harness | steps | input total | cache hit | as billed | as reported |")
        print("|---|---|---|---|---|---|---|")
        for row in sorted(rows, key=lambda r: (r["task"], r["agent"])):
            t = row["tokens"]
            supplied = t["fresh"] + t["cache_read"] + t["cache_write"]
            print(
                f"| {row['task']} | {row['agent']} | {t['steps']} | {supplied:,} | "
                f"{100 * t['cache_read'] / max(1, supplied):.0f}% | "
                f"${row['actual']:.2f} | ${row['reported']:.2f} |"
            )


if __name__ == "__main__":
    main()
