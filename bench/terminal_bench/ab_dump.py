"""Everything observable about an A/B run, as markdown tables on stdout.

`arm_report.py` prints the summary a decision needs. This prints the whole
observation set, because deciding what matters after seeing the numbers is how a
small run gets over-read: pick the metric that moved, and any run "shows" a
result. So all of it goes on the table at once — outcome, cost, timing, cache
behaviour, parallelism, tool mix — and the ones with no power get said so.

    python3 ab_dump.py --stamp 0810-1726
"""

from __future__ import annotations

import argparse
import glob
import json
import statistics
from collections import Counter
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
OPENS_FILE = ("read", "write", "edit")
TOOL_ORDER = [
    "sh",
    "read",
    "write",
    "edit",
    "grep",
    "glob",
    "ls",
    "close",
    "open",
    "focus",
    "scroll_window",
    "resize",
    "screen_budget",
    "note_add",
    "note_update",
    "note_remove",
    "task_add",
    "task_update",
    "journal_find",
    "journal_expand",
    ("app", "chat_send", "chat_say"),
    "done",
]


def seconds(trial: dict) -> float:
    start, end = trial.get("started_at"), trial.get("finished_at")
    if not (start and end):
        return 0.0
    at = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
    return (at(end) - at(start)).total_seconds()


def load(stamp: str, jobs_dir: Path) -> list[dict]:
    rows: list[dict] = []
    for result_file in sorted(glob.glob(str(jobs_dir / f"{stamp}*" / "*" / "result.json"))):
        path = Path(result_file)
        try:
            trial = json.loads(path.read_text())
        except (json.JSONDecodeError, OSError):
            continue
        job = path.parent.parent.name
        arm = job.split("-", 2)[-1].replace("viewport-", "")
        verifier = (trial.get("verifier_result") or {}).get("rewards") or {}
        agent = trial.get("agent_result") or {}
        meta = agent.get("metadata") or {}

        row = {
            "arm": arm,
            "task": trial.get("task_name", "?"),
            "trial": (trial.get("trial_name") or "?").split("__")[-1],
            "pass": bool(verifier) and all(float(v) >= 1.0 for v in verifier.values()),
            "reward": ", ".join(f"{k}={v}" for k, v in verifier.items()) or "—",
            "outcome": meta.get("outcome") or (trial.get("exception_info") or {}).get("exception_type") or "",
            "steps": meta.get("steps") or 0,
            "in": agent.get("n_input_tokens") or 0,
            "out": agent.get("n_output_tokens") or 0,
            "cache_read": agent.get("n_cache_tokens") or 0,
            "cache_write": meta.get("cache_write") or 0,
            "cost": agent.get("cost_usd") or 0.0,
            "peak_ctx": meta.get("peak_prompt_tokens") or 0,
            "wall": seconds(trial),
            # filled from the trajectory
            "infer": 0.0,
            "calls": Counter(),
            "n_calls": 0,
            "peak_files": 0,
            "close_note": 0,
            "prefix": [],
            "damaged": 0,
            "first_ctx": 0,
            "multi_call_steps": 0,
            "notes_text": [],
        }
        read_trace(row, path.parent / "agent" / "trajectory" / "trace.jsonl")
        rows.append(row)
    return rows


def read_trace(row: dict, trace: Path) -> None:
    if not trace.exists():
        return
    open_files: set[str] = set()
    for line in trace.read_text().splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            step = json.loads(line)
        except json.JSONDecodeError:
            continue
        row["infer"] += (step.get("ms") or 0) / 1000
        row["damaged"] += len(step.get("damaged") or [])
        if step.get("prefix_share"):
            row["prefix"].append(step["prefix_share"])
        if step.get("step") == 1:
            row["first_ctx"] = step.get("prompt_tokens") or 0
        calls = step.get("calls") or []
        row["n_calls"] += len(calls)
        if len(calls) > 1:
            row["multi_call_steps"] += 1
        for call in calls:
            name = call.get("name") or "?"
            args = call.get("arguments") or {}
            row["calls"][name] += 1
            if name in OPENS_FILE and args.get("path"):
                open_files.add(Path(str(args["path"])).name)
                row["peak_files"] = max(row["peak_files"], len(open_files))
            elif name == "close":
                open_files.discard(Path(str(args.get("target") or "")).name)
                if str(args.get("note") or "").strip():
                    row["close_note"] += 1
                    row["notes_text"].append(str(args["note"]))
            elif name == "note_add":
                row["notes_text"].append(str(args.get("text") or ""))


def table(header: list[str], lines: list[list]) -> None:
    print("| " + " | ".join(header) + " |")
    print("|" + "---|" * len(header))
    for line in lines:
        print("| " + " | ".join(str(c) for c in line) + " |")
    print()


def avg(values) -> float:
    nums = [v for v in values if isinstance(v, (int, float))]
    return sum(nums) / len(nums) if nums else 0.0


def rng(values, fmt="{:.0f}") -> str:
    nums = sorted(v for v in values if isinstance(v, (int, float)))
    if not nums:
        return "—"
    if len(nums) == 1:
        return fmt.format(nums[0])
    return f"{fmt.format(statistics.mean(nums))} [{fmt.format(nums[0])}–{fmt.format(nums[-1])}]"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--stamp", required=True)
    ap.add_argument("--jobs-dir", default=str(HERE / "jobs"))
    ap.add_argument("--notes", action="store_true", help="also print every note written")
    args = ap.parse_args()

    rows = load(args.stamp, Path(args.jobs_dir))
    if not rows:
        raise SystemExit("no completed trials yet")
    arms = sorted({r["arm"] for r in rows})
    tasks = sorted({r["task"] for r in rows})

    print(f"\n## 1 · Every metric per trial ({len(rows)} completed)\n")
    table(
        [
            "arm",
            "task",
            "trial",
            "pass",
            "outcome",
            "steps",
            "calls",
            "calls/step",
            "multi_call_steps",
            "in_tok",
            "out_tok",
            "cache_rd",
            "cache_wr",
            "cache_hit%",
            "cost",
            "wall_s",
            "infer_s",
            "non_infer_s",
            "s/step",
            "first_ctx_tok",
            "peak_ctx",
            "peak_files",
            "notes",
        ],
        [
            [
                r["arm"],
                r["task"],
                r["trial"],
                "✅" if r["pass"] else "❌",
                r["outcome"] or "—",
                r["steps"],
                r["n_calls"],
                f"{r['n_calls'] / max(1, r['steps']):.2f}",
                f"{r['multi_call_steps']}/{r['steps']}",
                f"{r['in']:,}",
                f"{r['out']:,}",
                f"{r['cache_read']:,}",
                f"{r['cache_write']:,}",
                f"{100 * r['cache_read'] / max(1, r['cache_read'] + r['cache_write']):.0f}%",
                f"${r['cost']:.2f}",
                f"{r['wall']:.0f}",
                f"{r['infer']:.0f}",
                f"{r['wall'] - r['infer']:.0f}",
                f"{r['wall'] / max(1, r['steps']):.1f}",
                f"{r['first_ctx']:,}",
                f"{r['peak_ctx']:,}",
                r["peak_files"],
                r["calls"].get("note_add", 0) + r["close_note"],
            ]
            for r in sorted(rows, key=lambda r: (r["task"], r["arm"], r["trial"]))
        ],
    )

    print("## 2 · Tool calls in detail\n")
    used = [t for t in TOOL_ORDER if any(r["calls"].get(t) for r in rows)]
    used += sorted({t for r in rows for t in r["calls"]} - set(TOOL_ORDER))
    table(
        ["arm", "task/trial"] + used + ["close+note"],
        [
            [r["arm"], f"{r['task'][:14]}/{r['trial'][:5]}"]
            + [r["calls"].get(t, 0) or "·" for t in used]
            + [r["close_note"] or "·"]
            for r in sorted(rows, key=lambda r: (r["arm"], r["task"]))
        ],
    )

    print("## 3 · Aggregated by arm × task (mean [min–max])\n")
    table(
        ["task", "arm", "n", "pass", "steps", "in_tok", "out_tok", "cost", "wall_s", "peak_ctx"],
        [
            [
                task,
                arm,
                len(rs),
                f"{sum(r['pass'] for r in rs)}/{len(rs)}",
                rng([r["steps"] for r in rs]),
                rng([r["in"] for r in rs], "{:,.0f}"),
                rng([r["out"] for r in rs], "{:,.0f}"),
                rng([r["cost"] for r in rs], "${:.2f}"),
                rng([r["wall"] for r in rs]),
                rng([r["peak_ctx"] for r in rs], "{:,.0f}"),
            ]
            for task in tasks
            for arm in arms
            if (rs := [r for r in rows if r["task"] == task and r["arm"] == arm])
        ],
    )

    print("## 4 · Arm totals\n")
    table(
        [
            "arm",
            "n",
            "pass",
            "steps/run",
            "in_tok/run",
            "out_tok/run",
            "cache_hit%",
            "cost/run",
            "wall/run",
            "infer/run",
            "calls/step",
            "peak_ctx",
            "notes/run",
            "close",
        ],
        [
            [
                arm,
                len(rs),
                f"{sum(r['pass'] for r in rs)}/{len(rs)}",
                f"{avg([r['steps'] for r in rs]):.1f}",
                f"{avg([r['in'] for r in rs]):,.0f}",
                f"{avg([r['out'] for r in rs]):,.0f}",
                f"{100 * sum(r['cache_read'] for r in rs) / max(1, sum(r['cache_read'] + r['cache_write'] for r in rs)):.0f}%",
                f"${avg([r['cost'] for r in rs]):.2f}",
                f"{avg([r['wall'] for r in rs]):.0f}",
                f"{avg([r['infer'] for r in rs]):.0f}",
                f"{sum(r['n_calls'] for r in rs) / max(1, sum(r['steps'] for r in rs)):.2f}",
                f"{avg([r['peak_ctx'] for r in rs]):,.0f}",
                f"{avg([r['calls'].get('note_add', 0) + r['close_note'] for r in rs]):.1f}",
                sum(r["calls"].get("close", 0) for r in rs),
            ]
            for arm in arms
            if (rs := [r for r in rows if r["arm"] == arm])
        ],
    )

    if len(arms) == 2:
        a, b = arms
        print(f"## 5 · Paired differences ({b} − {a})\n")
        table(
            ["task", "Δ steps", "Δ steps %", "Δ in_tok", "Δ in_tok %", "Δ cost", "Δ wall_s", "Δ pass"],
            [
                [
                    task,
                    f"{avg([r['steps'] for r in rb]) - avg([r['steps'] for r in ra]):+.1f}",
                    f"{100 * (avg([r['steps'] for r in rb]) / max(1e-9, avg([r['steps'] for r in ra])) - 1):+.0f}%",
                    f"{avg([r['in'] for r in rb]) - avg([r['in'] for r in ra]):+,.0f}",
                    f"{100 * (avg([r['in'] for r in rb]) / max(1e-9, avg([r['in'] for r in ra])) - 1):+.0f}%",
                    f"{avg([r['cost'] for r in rb]) - avg([r['cost'] for r in ra]):+.2f}",
                    f"{avg([r['wall'] for r in rb]) - avg([r['wall'] for r in ra]):+.0f}",
                    f"{sum(r['pass'] for r in rb) - sum(r['pass'] for r in ra):+d}",
                ]
                for task in tasks
                if (ra := [r for r in rows if r["task"] == task and r["arm"] == a])
                and (rb := [r for r in rows if r["task"] == task and r["arm"] == b])
            ],
        )

    if args.notes:
        print("## 6 · Every note written\n")
        for r in sorted(rows, key=lambda r: (r["task"], r["trial"])):
            for text in r["notes_text"]:
                print(f"- `{r['task']}/{r['trial'][:5]}` {text}")
        print()


if __name__ == "__main__":
    main()
