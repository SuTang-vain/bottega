#!/usr/bin/env python3
"""Run one task set through every harness, and put the numbers side by side.

This replaces the earlier bash pilot. Shell made three avoidable mistakes in one
night — task ids that did not exist crashed every agent at startup, output
directories collided when two runs began the same second, and metric collection
depended on scraping a terminal scrollback that truncates. Each is a class of bug
Python removes: ids are validated before anything launches, every harness gets its
own output tree, and results come from files (preferring the durable one viewport
now writes) rather than parsed console text.

    # list what the pinned dataset actually contains, heaviest last
    python bench.py --list

    # let it choose: the six lightest tasks that grade cleanly on this box
    python bench.py --pick 6 --trials 1

    # three harnesses, two named tasks, one trial each, all at once
    python bench.py -t chess-best-move -t fix-git --trials 1

Concurrency is bounded on purpose: every trial runs a full coding agent in its own
container, so the limit is RAM, not cores. On a 16 GB machine ~6 containers is the
ceiling (15 drove every trial to unknown_agent_error); the default keeps the
agents-in-parallel times per-agent-concurrency product at or under it.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
DATASET = "terminal-bench-core==0.1.1"

# Each harness, in the order the report lists them, mapped to its adapter class.
AGENTS: dict[str, str] = {
    "viewport": "viewport_agent:ViewportAgent",
    "claude-code": "openrouter_agents:ClaudeCodeOpenRouter",
    "pi": "openrouter_agents:PiAgent",
}

# Total containers in flight = (agents run in parallel) x (per-agent concurrency).
# Above this, trials starve — the test phase that grades a solution cannot get CPU
# and times out, or the box runs out of memory. Override with --max-containers.
DEFAULT_MAX_CONTAINERS = 6


def dataset_cache() -> Path:
    """Where the pinned dataset unpacks its tasks, e.g. .../terminal-bench-core/0.1.1."""
    name, _, version = DATASET.partition("==")
    return Path.home() / ".cache" / "terminal-bench" / name / version


def available_tasks() -> list[str]:
    """Task ids the pinned dataset actually contains — the truth for validation."""
    cache = dataset_cache()
    if not cache.is_dir():
        return []
    return sorted(p.name for p in cache.iterdir() if p.is_dir())


# ──────────────────────────── screening tasks ───────────────────────────
#
# Not every task in the set is worth spending a container on. Two kinds are not:
# the ones whose *setup* exhausts this box (a model download, a kernel build) and
# so fail for every agent regardless of harness, and the handful whose grading is
# broken, which cost the same and tell you nothing. Both were learned the
# expensive way; encode them so task choice stops being folklore.

# Tasks that produce no signal about the harness, and why.
KNOWN_BAD: dict[str, str] = {
    "nginx-request-logging": "grader greps a config file for a directive nginx only accepts elsewhere — unpassable",
    "password-recovery": "trips the model provider's content filter",
    "configure-git-webserver": "no discrimination — 0/2 for every harness measured so far",
}

# Libraries and downloads whose weight lands on this machine. Found in three
# places, because the cost arrives from three directions: the image build
# (Dockerfile), and what the task asks the *agent* to fetch at run time — which
# shows up in the instruction and in the reference solution, never in the image.
HEAVY = re.compile(
    r"\b(torch|tensorflow|transformers|huggingface|hugging face|hf_hub|qemu|cuda|nvidia"
    r"|scikit-learn|sklearn|datasets|fasttext|mteb|gym|opencv|numpy|pandas)\b",
    re.I,
)
FETCH = re.compile(r"\b(wget|curl)\b", re.I)

# Above this, expect the task to fail setup rather than measure a harness.
HEAVY_THRESHOLD = 2.0


@dataclass
class TaskInfo:
    id: str
    difficulty: str = "?"
    category: str = "?"
    agent_timeout: float = 360.0
    weight: float = 0.0
    signals: str = ""
    bad: str = ""

    @property
    def light(self) -> bool:
        return not self.bad and self.weight < HEAVY_THRESHOLD

    @property
    def family(self) -> str:
        """`crack-7z-hash.easy` and `crack-7z-hash` are one task at two settings —
        running both spends two containers to learn one thing."""
        return self.id.split(".", 1)[0]


def _field(text: str, name: str, default: str) -> str:
    m = re.search(rf"^{name}:\s*(\S+)", text, re.M)
    return m.group(1) if m else default


def survey_tasks() -> list[TaskInfo]:
    """Every task in the pinned dataset, with what its metadata and files imply."""
    out: list[TaskInfo] = []
    for path in sorted(p for p in dataset_cache().glob("*") if p.is_dir()):
        yaml = (path / "task.yaml").read_text() if (path / "task.yaml").exists() else ""
        info = TaskInfo(
            id=path.name,
            difficulty=_field(yaml, "difficulty", "?"),
            category=_field(yaml, "category", "?"),
            agent_timeout=float(_field(yaml, "max_agent_timeout_sec", "360")),
            bad=KNOWN_BAD.get(path.name, ""),
        )
        docker = (path / "Dockerfile").read_text() if (path / "Dockerfile").exists() else ""
        solution = (path / "solution.sh").read_text() if (path / "solution.sh").exists() else ""
        setup_hits = {h.lower() for h in HEAVY.findall(docker)}
        # The instruction and the reference solution stand in for the work the
        # agent itself has to do: `oom` and `hf-model-inference` ship a two-line
        # Dockerfile and then ask for a model download.
        run_hits = {h.lower() for h in HEAVY.findall(yaml + solution)}
        info.weight = (
            (2.0 if info.category == "model-training" else 0.0)
            + 2.0 * len(setup_hits)
            + 2.0 * len(run_hits - setup_hits)
            + (1.0 if FETCH.search(docker) else 0.0)
            # The set's median allowance is 360s; anything longer is the authors
            # saying the task takes real work.
            + (info.agent_timeout - 360.0) / 360.0
        )
        info.signals = ",".join(sorted(setup_hits | run_hits))
        out.append(info)
    return out


def print_task_table(tasks: list[TaskInfo]) -> None:
    print(f"{len(tasks)} tasks in {DATASET}, lightest first\n")
    print(f"  {'task':<42}{'diff':<8}{'category':<24}{'wt':>5}  notes")
    for t in sorted(tasks, key=lambda t: (bool(t.bad), t.weight, t.id)):
        note = f"SKIP: {t.bad}" if t.bad else t.signals
        print(f"  {t.id:<42}{t.difficulty:<8}{t.category:<24}{t.weight:>5.1f}  {note}")


def openrouter_key() -> str:
    key = os.environ.get("OPENROUTER_API_KEY")
    if key:
        return key
    env = REPO / ".env"
    if env.exists():
        for line in env.read_text().splitlines():
            if line.startswith("OPENROUTER_API_KEY="):
                return line.split("=", 1)[1].strip()
    sys.exit("OPENROUTER_API_KEY is not set and not in .env")


@dataclass
class Trial:
    agent: str
    task: str
    trial: str
    resolved: bool
    failure_mode: str
    # Self-reported by the agent when it can; blank otherwise.
    steps: object = ""
    outcome: str = ""
    in_tok: object = ""
    out_tok: object = ""
    cost: object = ""
    peak: object = ""


@dataclass
class AgentRun:
    label: str
    run_dir: Path | None = None
    error: str = ""
    wall_s: int = 0
    trials: list[Trial] = field(default_factory=list)


# ─────────────────────────────── running ────────────────────────────────


def run_agent(label: str, tasks: list[str], trials: int, context: int | None,
              concurrency: int, tb_dir: Path, model: str, key: str) -> AgentRun:
    """One harness end to end, into its own output tree. Never raises — a failure
    is recorded on the AgentRun so the other harnesses still report."""
    out = AgentRun(label)
    outdir = f"runs-{label}"
    cmd = [
        "uv", "run", "tb", "run",
        "--dataset", DATASET,
        "--output-path", outdir,
        "--agent-import-path", AGENTS[label],
        "--agent-kwarg", f"model_name={model}",
        "--n-attempts", str(trials),
        "--n-concurrent", str(concurrency),
    ]
    if context:
        cmd += ["--agent-kwarg", f"context_window={context}"]
    for t in tasks:
        cmd += ["--task-id", t]

    env = {**os.environ, "PYTHONPATH": str(HERE), "OPENROUTER_API_KEY": key}
    started = datetime.now()
    proc = subprocess.run(cmd, cwd=tb_dir, env=env, capture_output=True, text=True)
    out.wall_s = int((datetime.now() - started).total_seconds())

    # tb prints "Results written to <output>/<timestamp>/". Trust the filesystem
    # over the parse: take the newest results.json under this agent's own tree.
    runs = sorted((tb_dir / outdir).glob("*/results.json"),
                  key=lambda p: p.stat().st_mtime, reverse=True)
    if runs:
        out.run_dir = runs[0].parent
        out.trials = collect(out.run_dir, label)
    else:
        tail = (proc.stderr or proc.stdout or "").strip().splitlines()
        out.error = next((ln for ln in reversed(tail)
                          if "Error" in ln or "error" in ln or "Exception" in ln), tail[-1] if tail else "no output")
    return out


# ────────────────────────────── collecting ──────────────────────────────


def _strip_ansi(text: str) -> str:
    return re.sub(r"\x1b\[[0-9;?]*[a-zA-Z]", "", text).replace("\r", "")


def _cast_text(cast: Path) -> str:
    """The plain text that scrolled past in an asciinema recording."""
    if not cast.exists():
        return ""
    out = []
    for line in cast.read_text(errors="replace").splitlines()[1:]:
        try:
            ev = json.loads(line)
            if ev[1] == "o":
                out.append(ev[2])
        except Exception:
            pass
    return _strip_ansi("".join(out))


def _viewport_metrics(trial_dir: Path) -> dict | None:
    """Prefer the file viewport persists — it survives a truncated/timed-out pane."""
    f = trial_dir / "sessions" / "viewport-result.json"
    if not f.exists():
        return None
    try:
        j = json.loads(f.read_text())
        return {"steps": j.get("steps", ""), "outcome": j.get("outcome", ""),
                "in": j.get("input_tokens", ""), "out": j.get("output_tokens", ""),
                "cost": j.get("cost_usd", ""), "peak": j.get("peak_prompt_tokens", "")}
    except Exception:
        return None


def _claude_metrics(trial_dir: Path) -> dict | None:
    """Claude Code's final stream-json result object, mined from its recording."""
    text = _cast_text(trial_dir / "sessions" / "agent.cast")
    if not text:
        return None
    cands = re.findall(r'\{"[^\n]*"type":"result"[^\n]*\}', text) or \
        re.findall(r'\{[^\n]*"total_cost_usd"[^\n]*\}', text)
    if not cands:
        return None
    try:
        j = json.loads(cands[-1])
        u = j.get("usage", {})
        return {"steps": j.get("num_turns", ""), "outcome": j.get("subtype", ""),
                "in": (u.get("input_tokens", 0) + u.get("cache_read_input_tokens", 0)
                       + u.get("cache_creation_input_tokens", 0)),
                "out": u.get("output_tokens", ""), "cost": j.get("total_cost_usd", ""), "peak": ""}
    except Exception:
        return None


def collect(run_dir: Path, label: str) -> list[Trial]:
    results = json.loads((run_dir / "results.json").read_text())["results"]
    rows: list[Trial] = []
    for r in results:
        task = r["task_id"]
        trial_name = r.get("trial_name", "")
        m = re.search(r"(\d+-of-\d+)", trial_name)
        trial = m.group(1) if m else "1-of-1"
        # The trial directory tb wrote for this attempt.
        matches = list(run_dir.glob(f"{task}/*{trial}*/")) or list(run_dir.glob(f"{task}/*/"))
        metrics = None
        if matches:
            metrics = (_viewport_metrics(matches[0]) if label == "viewport"
                       else _claude_metrics(matches[0]) if label == "claude-code" else None)
        metrics = metrics or {}
        rows.append(Trial(
            agent=label, task=task, trial=trial,
            resolved=bool(r.get("is_resolved")), failure_mode=r.get("failure_mode", ""),
            steps=metrics.get("steps", ""), outcome=metrics.get("outcome", ""),
            in_tok=metrics.get("in", ""), out_tok=metrics.get("out", ""),
            cost=metrics.get("cost", ""), peak=metrics.get("peak", ""),
        ))
    return rows


# ─────────────────────────────── reporting ──────────────────────────────


def report(runs: list[AgentRun]) -> None:
    for run in runs:
        head = f"════ {run.label} ════"
        if run.error:
            print(f"{head}\n  ERROR: {run.error}  (wall {run.wall_s}s)")
            continue
        by_task: dict[str, list[Trial]] = {}
        for t in run.trials:
            by_task.setdefault(t.task, []).append(t)
        print(head)
        print(f"  {'task':<30}{'pass':<7}{'in_tok':>10}{'cost':>8}  outcome/failure")
        total_pass = total = 0
        for task, ts in by_task.items():
            p = sum(1 for t in ts if t.resolved)
            total_pass += p
            total += len(ts)
            avg_in = _avg(t.in_tok for t in ts)
            avg_cost = _avg(t.cost for t in ts)
            note = _note(ts)
            print(f"  {task:<30}{f'{p}/{len(ts)}':<7}{avg_in:>10}{avg_cost:>8}  {note}")
        print(f"  {'─' * 55}")
        print(f"  TOTAL {total_pass}/{total} resolved · wall {run.wall_s}s")
        print()


def _avg(values) -> str:
    nums = [v for v in values if isinstance(v, (int, float))]
    if not nums:
        return "—"
    a = sum(nums) / len(nums)
    return f"${a:.2f}" if a < 100 else str(round(a))


def _note(ts: list[Trial]) -> str:
    # Show what actually happened when a trial did not resolve — the difference
    # between "the agent failed" and "the grader timed out" is the whole point.
    if all(t.resolved for t in ts):
        return "✓"
    modes = {t.failure_mode or t.outcome for t in ts if not t.resolved}
    return ", ".join(sorted(m for m in modes if m))


def write_csv(runs: list[AgentRun], path: Path) -> None:
    cols = ["agent", "task", "trial", "resolved", "failure_mode", "outcome",
            "steps", "in_tok", "out_tok", "cost", "peak"]
    lines = [",".join(cols)]
    for run in runs:
        for t in run.trials:
            lines.append(",".join(str(getattr(t, c if c != "in_tok" else "in_tok", "")) if c != "resolved"
                                  else ("pass" if t.resolved else "fail")
                                  for c in _csv_attrs(cols)))
    path.write_text("\n".join(lines) + "\n")


def _csv_attrs(cols):
    remap = {"in_tok": "in_tok", "out_tok": "out_tok"}
    return [remap.get(c, c) for c in cols]


# ──────────────────────────────── main ──────────────────────────────────


def main() -> None:
    ap = argparse.ArgumentParser(description="Compare harnesses on Terminal-Bench.")
    ap.add_argument("-t", "--task", action="append", default=[], dest="tasks",
                    help="task id (repeatable); must exist in the pinned dataset")
    ap.add_argument("--agents", default="viewport,claude-code,pi",
                    help="comma-separated subset of: " + ", ".join(AGENTS))
    ap.add_argument("--trials", type=int, default=1, help="attempts per task")
    ap.add_argument("--context", type=int, default=256000, help="context-window ceiling for every agent")
    ap.add_argument("--concurrency", type=int, default=0,
                    help="trials in flight per agent (0 = derive from --max-containers)")
    ap.add_argument("--max-containers", type=int, default=DEFAULT_MAX_CONTAINERS,
                    help="hard ceiling on total containers in flight")
    ap.add_argument("--sequential", action="store_true", help="run agents one at a time")
    ap.add_argument("--model", default="anthropic/claude-opus-5")
    ap.add_argument("--tb", default="/tmp/tb", help="terminal-bench checkout")
    ap.add_argument("--csv", default=str(HERE / "bench-metrics.csv"))
    ap.add_argument("--list", action="store_true",
                    help="print the dataset's tasks with difficulty, category and weight, and exit")
    ap.add_argument("--pick", type=int, default=0, metavar="N",
                    help="choose the N lightest cleanly-grading tasks instead of naming them")
    ap.add_argument("--difficulty", default="", help="restrict --pick to these, e.g. easy,medium")
    ap.add_argument("--category", default="", help="restrict --pick to these, e.g. debugging,security")
    ap.add_argument("--include-heavy", action="store_true",
                    help="do not refuse tasks whose setup exhausts this machine")
    ap.add_argument("--dry-run", action="store_true",
                    help="resolve the task list and print the plan without starting any container")
    args = ap.parse_args()

    if not dataset_cache().is_dir():
        if args.list or args.pick:
            sys.exit(f"dataset not cached at {dataset_cache()} — run one task once to fetch it")
        catalog: list[TaskInfo] = []
    else:
        catalog = survey_tasks()

    if args.list:
        print_task_table(catalog)
        return

    labels = [a.strip() for a in args.agents.split(",") if a.strip()]
    bad_agents = [a for a in labels if a not in AGENTS]
    if bad_agents:
        sys.exit(f"unknown agent(s): {', '.join(bad_agents)}. Known: {', '.join(AGENTS)}")
    if args.pick:
        wanted_diff = {d.strip() for d in args.difficulty.split(",") if d.strip()}
        wanted_cat = {c.strip() for c in args.category.split(",") if c.strip()}
        pool = [t for t in catalog
                if (args.include_heavy or t.light)
                and (not wanted_diff or t.difficulty in wanted_diff)
                and (not wanted_cat or t.category in wanted_cat)]
        pool.sort(key=lambda t: (t.weight, t.id))
        # One per family, so a pick of six is six different questions.
        chosen: list[TaskInfo] = []
        seen: set[str] = set()
        for t in pool:
            if t.family in seen:
                continue
            seen.add(t.family)
            chosen.append(t)
            if len(chosen) == args.pick:
                break
        if not chosen:
            sys.exit("--pick matched no tasks; loosen --difficulty/--category or pass --include-heavy")
        if len(chosen) < args.pick:
            print(f"  ! only {len(chosen)} task(s) matched, not {args.pick}")
        args.tasks = [t.id for t in chosen]
        print("picked: " + ", ".join(f"{t.id}({t.difficulty},wt {t.weight:.1f})" for t in chosen))

    if not args.tasks:
        sys.exit("no tasks given. Use -t <id>, or --pick N (see --list for what exists).")

    # Validate ids up front: an id absent from the dataset crashes tb at startup
    # for every agent, which is what happened when tasks were taken from the wrong
    # list. Fail here instead, with the near-misses spelled out.
    known = [t.id for t in catalog]
    if known:
        missing = [t for t in args.tasks if t not in known]
        if missing:
            hint = ""
            for m in missing:
                near = [k for k in known if m in k or k in m]
                if near:
                    hint += f"\n  {m}? did you mean: {', '.join(near[:4])}"
            sys.exit(f"not in {DATASET}: {', '.join(missing)}{hint}\nRun with --list to see all.")

    # A named task is the user's call, so this warns rather than refuses — but it
    # warns *before* the containers start, not after an hour of unknown_agent_error.
    by_id = {t.id: t for t in catalog}
    for name in args.tasks:
        info = by_id.get(name)
        if not info:
            continue
        if info.bad and not args.include_heavy:
            print(f"  ! {name}: {info.bad}")
        elif not info.light and not args.include_heavy:
            print(f"  ! {name}: heavy setup (weight {info.weight:.1f}: {info.signals}) — "
                  f"this has failed setup for every agent on this box")

    n_parallel = 1 if args.sequential else len(labels)
    concurrency = args.concurrency or max(1, args.max_containers // n_parallel)
    total = concurrency * n_parallel
    print(f"agents={len(labels)} tasks={len(args.tasks)} trials={args.trials} "
          f"context={args.context} concurrency={concurrency}/agent "
          f"parallel={'no' if args.sequential else 'yes'} → ~{total} containers")
    if total > args.max_containers:
        print(f"  ! {total} containers exceeds the {args.max_containers} ceiling; "
              f"expect grader timeouts. Lower --concurrency or pass --sequential.")

    # Every trial is a container and real money, so make it possible to check the
    # plan first. This exists because verifying a *selection* should never be the
    # thing that starts an hour-long run.
    if args.dry_run:
        print("\ndry run — nothing launched. Would run:")
        for label in labels:
            print(f"  {label}: {args.trials} trial(s) x {len(args.tasks)} task(s) at {args.model}")
        print("  tasks: " + ", ".join(args.tasks))
        return

    key = openrouter_key()
    tb_dir = Path(args.tb)

    def go(label: str) -> AgentRun:
        return run_agent(label, args.tasks, args.trials, args.context,
                         concurrency, tb_dir, args.model, key)

    if args.sequential:
        runs = [go(l) for l in labels]
    else:
        with ThreadPoolExecutor(max_workers=len(labels)) as pool:
            runs = list(pool.map(go, labels))

    # Report in a stable order regardless of who finished first.
    runs.sort(key=lambda r: labels.index(r.label))
    print()
    report(runs)
    write_csv(runs, Path(args.csv))
    print(f"metrics → {args.csv}")


if __name__ == "__main__":
    main()
