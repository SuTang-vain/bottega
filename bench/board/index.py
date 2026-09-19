"""Read Harbor job directories into the board's model: benchmarks, runs, trials.

A *benchmark* is a dataset and its tasks. A *run* is one job directory: one harness
configuration on one model over one task set, launched once. A *trial* is one run × one task.
Runs that share a benchmark, model and exact task set form a *group* (the arms of one
comparison); runs that share a benchmark and model form a *series* (a comparison over
every chunk run so far). Nothing here is Harbor-specific beyond the file layout it leaves.
"""

from __future__ import annotations

import collections
import hashlib
import json
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import tomllib

# List prices per million tokens (input, output), and the cached-input discount, so every harness's
# cost is computed the same way from the same tokens. Claude Code prices whatever model it is given
# as if it were Claude, and pi and bottega price by their own catalogs; the numbers were not comparable.
PRICES = {
    "anthropic/claude-opus-5": (5.0, 25.0, 0.1),
    "anthropic/claude-haiku-4.5": (1.0, 5.0, 0.1),
    "anthropic/claude-sonnet-5": (3.0, 15.0, 0.1),
    "deepseek/deepseek-v4.1-flash": (0.15, 0.60, 0.1),
}


def list_cost(
    model: str,
    input_tokens: int | None,
    output_tokens: int | None,
    cache_tokens: int | None,
) -> float | None:
    price = PRICES.get(model)
    if not price or input_tokens is None:
        return None
    p_in, p_out, cached = price
    cache = min(cache_tokens or 0, input_tokens)
    return (
        (input_tokens - cache) * p_in
        + cache * p_in * cached
        + (output_tokens or 0) * p_out
    ) / 1e6


# What a grader prints when it, not the solution, could not reach the network.
GRADER_OFFLINE = re.compile(
    r"No matching distribution|Could not find a version|NewConnectionError|Temporary failure in name resolution"
    r"|Network is unreachable|Unable to connect to |Could not connect to |java\.net\.ConnectException|UnknownHostException"
    r"|Could not resolve host|Could not download |Could not GET |failed to download|Failed to connect to |Couldn.t connect to server"
)

# What a grader prints once its tests actually run.
TESTS_RAN = re.compile(
    r"platform linux --|\d+ passed|\d+ failed|PASSED |FAILED |=== SCRIPT FINISHED|tests completed"
)

# Exceptions Harbor records that are the agent's own failure, not the harness's.
AGENT_FAULT = {"AgentTimeoutError": "the agent ran out of time"}
# Verifier could not produce a reward: the solution did not build against the tests. A fail.
NO_REWARD = {"RewardFileNotFoundError"}


def _iso(s: str | None) -> float | None:
    if not s:
        return None
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def _load(path: Path) -> dict | None:
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return None


@dataclass
class Task:
    id: str  # "aider/polyglot_cpp_allergies"
    benchmark: str
    category: str = ""
    difficulty: str = ""
    language: str = ""
    expert_hours: float | None = None
    memory_mb: int | None = None
    cpus: int | None = None
    agent_timeout_s: float | None = None
    tags: list[str] = field(default_factory=list)


@dataclass
class Trial:
    id: str  # "<run>/<trial dir>"
    run: str
    task: str
    dir: str
    status: str  # pass | fail | error | running
    reward: float | None = None
    detail: str = ""  # why it failed or errored, in one line
    started: float | None = None
    finished: float | None = None
    setup_s: float | None = None
    agent_s: float | None = None
    verifier_s: float | None = None
    wall_s: float | None = None
    input_tokens: int | None = None
    output_tokens: int | None = None
    cache_tokens: int | None = None
    cost_usd: float | None = None  # what the harness reported
    est_cost_usd: float | None = None  # tokens at list price, the comparable number
    steps: int | None = None
    outcome: str = ""


@dataclass
class Run:
    id: str
    agent: str  # harness label, e.g. "bottega-brief" — the job dir's suffix
    agent_class: str  # "bottega_agent:BottegaAgent"
    agent_kwargs: dict = field(default_factory=dict)
    model: str = ""
    benchmark: str = ""
    tasks: list[str] = field(default_factory=list)
    concurrency: int | None = None
    timeout_multiplier: float | None = None
    started: float | None = None
    finished: float | None = None
    status: str = "running"  # running | finished | stopped
    kept: bool = True
    note: str = ""
    group: str = ""
    series: str = ""


@dataclass
class Board:
    runs: dict[str, Run]
    trials: dict[str, Trial]
    tasks: dict[str, Task]
    groups: dict[str, dict]
    series: dict[str, dict]
    notes: dict


def read_notes(jobs: Path) -> dict:
    """board-notes.json beside the jobs: {"runs": {id: {"kept": false, "note": "..."}}, "campaign": {...}}."""
    return _load(jobs / "board-notes.json") or {}


def read_tasks(datasets: Path) -> dict[str, Task]:
    out: dict[str, Task] = {}
    if not datasets.is_dir():
        return out
    for toml in datasets.glob("*/*/task.toml"):
        try:
            data = tomllib.loads(toml.read_text())
        except (OSError, ValueError, tomllib.TOMLDecodeError):
            continue
        name = (data.get("task") or {}).get(
            "name"
        ) or f"{toml.parent.parent.name}/{toml.parent.name}"
        meta = data.get("metadata") or {}
        env = data.get("environment") or {}
        out[name] = Task(
            id=name,
            benchmark=toml.parent.parent.name,
            category=str(meta.get("category", "")),
            difficulty=str(meta.get("difficulty", "")),
            language=str(meta.get("language", "")),
            expert_hours=meta.get("expert_time_estimate_hours"),
            memory_mb=env.get("memory_mb"),
            cpus=env.get("cpus"),
            agent_timeout_s=(data.get("agent") or {}).get("timeout_sec"),
            tags=list(meta.get("tags") or []),
        )
    return out


def read_trial(run_id: str, tdir: Path, now: float) -> Trial:
    cfg = _load(tdir / "config.json") or {}
    task = (cfg.get("task") or {}).get("name") or tdir.name.rsplit("__", 1)[0]
    started = (
        (tdir / "config.json").stat().st_mtime
        if (tdir / "config.json").exists()
        else tdir.stat().st_mtime
    )
    t = Trial(
        id=f"{run_id}/{tdir.name}",
        run=run_id,
        task=task,
        dir=str(tdir),
        status="running",
        started=started,
    )
    r = _load(tdir / "result.json")
    if r is None:
        ex = tdir / "exception.txt"
        if ex.exists():
            kind = ""
            for line in ex.read_text(errors="replace").splitlines():
                if "Error" in line:
                    kind = line.strip()[-80:]
            t.status, t.detail, t.finished = (
                "error",
                f"no result: {kind or 'exception'}",
                ex.stat().st_mtime,
            )
            t.wall_s = t.finished - started
        else:
            t.wall_s = now - started
        return t
    t.started = _iso(r.get("started_at")) or started
    t.finished = _iso(r.get("finished_at"))
    if t.finished:
        t.wall_s = t.finished - t.started
    for key, attr in (
        ("environment_setup", None),
        ("agent_setup", "setup_s"),
        ("agent_execution", "agent_s"),
        ("verifier", "verifier_s"),
    ):
        span = r.get(key) or {}
        a, b = _iso(span.get("started_at")), _iso(span.get("finished_at"))
        if attr and a and b:
            setattr(t, attr, b - a)
    env = r.get("environment_setup") or {}
    a, b = _iso(env.get("started_at")), _iso(env.get("finished_at"))
    if a and b:
        t.setup_s = (t.setup_s or 0) + (b - a)
    ar = r.get("agent_result") or {}
    t.input_tokens, t.output_tokens, t.cache_tokens = (
        ar.get("n_input_tokens"),
        ar.get("n_output_tokens"),
        ar.get("n_cache_tokens"),
    )
    t.cost_usd = ar.get("cost_usd")
    meta = ar.get("metadata") or {}
    t.steps, t.outcome = meta.get("steps"), str(meta.get("outcome") or "")
    v = r.get("verifier_result") or {}
    reward = (v.get("rewards") or {}).get("reward")
    e = r.get("exception_info") or {}
    kind = e.get("exception_type", "")
    if reward is not None:
        t.reward = float(reward)
        t.status = "pass" if t.reward >= 1.0 else "fail"
        if t.status == "fail":
            t.detail = f"reward {t.reward:g}"
            # A zero handed out because the grader itself could not fetch what it
            # needed (an apt mirror, a Maven repository) is the harness's failure.
            vlog = tdir / "verifier" / "test-stdout.txt"
            text = vlog.read_text(errors="replace")[-8000:] if vlog.exists() else ""
            # Only when the tests never ran: a grader that fails to fetch an
            # installer and then runs its tests from the mounted tools has graded.
            if GRADER_OFFLINE.search(text) and not TESTS_RAN.search(text):
                t.status, t.detail = (
                    "error",
                    "the grader could not reach the network for its own setup",
                )
    elif kind in AGENT_FAULT:
        t.status, t.detail = "fail", AGENT_FAULT[kind]
    elif kind in NO_REWARD:
        # No reward file: usually the solution did not build against the tests — a
        # fail. But a grader that could not fetch its own test runner never looked
        # at the solution, and that is the harness's failure, not the agent's.
        # (2026-09-16: the Aider polyglot graders pip-install pytest at grading time;
        # with the containers cut off from the internet every Python task failed
        # that way, for every harness alike.)
        vlog = tdir / "verifier" / "test-stdout.txt"
        text = vlog.read_text(errors="replace")[-6000:] if vlog.exists() else ""
        if GRADER_OFFLINE.search(text) and not TESTS_RAN.search(text):
            t.status, t.detail = (
                "error",
                "the grader could not reach the network to install its test runner",
            )
        else:
            t.status, t.detail = (
                "fail",
                "no reward: the verifier could not build the solution against its tests",
            )
    elif kind:
        t.status, t.detail = (
            "error",
            f"{kind}: {str(e.get('exception_message', ''))[:160]}",
        )
    else:
        t.status, t.detail = "error", "finished without a reward or an exception"
    return t


def read_run(jdir: Path, notes: dict, now: float) -> tuple[Run, list[Trial]]:
    run_id = jdir.name
    cfg = _load(jdir / "config.json") or {}
    agents = cfg.get("agents") or [{}]
    datasets = cfg.get("datasets") or [{}]
    # The arm's label: what bench.py named the job. "<stamp>-<label>" with the stamp MMDD-HHMMSS.
    m = re.match(r"^\d{4}-\d{6}-(.+)$", run_id)
    label = m.group(1) if m else run_id
    # bench.py names an arm `bottega@r2` — the harness, then its configuration — and
    # spells it `bottega-r2` in the job directory, where `@` is not welcome. Until the
    # run's own manifest says the label, read it back the same way.
    # A job recorded under a former name (`trials.FORMER`) is listed under today's.
    for was, base in (
        ("blit", "bottega"),
        ("bottega", "bottega"),
        ("pi", "pi"),
        ("claude-code", "claude-code"),
    ):
        if label == was:
            label = base
        elif label.startswith(was + "-"):
            label = f"{base}@{label[len(was) + 1 :]}"
        else:
            continue
        break
    trials = [read_trial(run_id, d, now) for d in sorted(jdir.iterdir()) if d.is_dir()]
    model = re.sub(r"^openrouter/", "", agents[0].get("model_name", ""))
    for t in trials:
        t.est_cost_usd = list_cost(
            model, t.input_tokens, t.output_tokens, t.cache_tokens
        )
    kwargs = {}
    if trials:
        tcfg = _load(Path(trials[0].dir) / "config.json") or {}
        kwargs = (tcfg.get("agent") or {}).get("kwargs") or {}
    result = _load(jdir / "result.json") or {}
    manifest = (
        _load(jdir / "run.json") or {}
    )  # written by bench.py from here on; older jobs have none
    run = Run(
        id=run_id,
        agent=manifest.get("label", label),
        agent_class=agents[0].get("name", ""),
        agent_kwargs=manifest.get("kwargs", kwargs),
        model=model,
        benchmark=datasets[0].get("name", manifest.get("dataset", "")),
        tasks=list(datasets[0].get("task_names") or [t.task for t in trials]),
        concurrency=cfg.get("n_concurrent_trials"),
        timeout_multiplier=cfg.get("timeout_multiplier"),
        started=_iso(result.get("started_at"))
        or (min((t.started for t in trials if t.started), default=None)),
        finished=_iso(result.get("finished_at")),
    )
    running = any(t.status == "running" for t in trials)
    run.status = (
        "running"
        if running
        else (
            "finished" if run.finished or len(trials) >= len(run.tasks) else "stopped"
        )
    )
    note = (notes.get("runs") or {}).get(run_id) or {}
    run.kept = bool(note.get("kept", True))
    run.note = str(note.get("note", ""))
    taskset = hashlib.sha1("\n".join(sorted(run.tasks)).encode()).hexdigest()[:6]
    run.group = f"{run.benchmark}|{run.model}|{taskset}"
    run.series = f"{run.benchmark}|{run.model}"
    return run, trials


def scan(
    jobs: Path | list[Path], datasets: Path | None = None, only: str | None = None
) -> Board:
    """Everything under `jobs` — one directory or several (a second checkout's runs beside the
    first's). `only` is a job-name prefix (a campaign's stamp prefix, say "0916-")."""
    now = datetime.now(timezone.utc).timestamp()
    dirs = jobs if isinstance(jobs, list) else [jobs]
    notes: dict = {}
    for d in dirs:
        for key, value in read_notes(d).items():
            if isinstance(value, dict):
                notes.setdefault(key, {}).update(value)
            else:
                notes[key] = value
    runs: dict[str, Run] = {}
    trials: dict[str, Trial] = {}
    for jobs_dir in dirs:
        for jdir in sorted(jobs_dir.iterdir()) if jobs_dir.is_dir() else []:
            if not jdir.is_dir() or not (jdir / "config.json").exists():
                continue
            if only and not jdir.name.startswith(only):
                continue
            run, ts = read_run(jdir, notes, now)
            runs[run.id] = run
            for t in ts:
                trials[t.id] = t
    tasks = read_tasks(datasets) if datasets else {}
    groups: dict[str, dict] = collections.OrderedDict()
    series: dict[str, dict] = collections.OrderedDict()
    for run in runs.values():
        if not run.kept:
            continue
        g = groups.setdefault(
            run.group,
            {
                "id": run.group,
                "benchmark": run.benchmark,
                "model": run.model,
                "tasks": run.tasks,
                "runs": [],
                "name": "",
            },
        )
        g["runs"].append(run.id)
        s = series.setdefault(
            run.series,
            {
                "id": run.series,
                "benchmark": run.benchmark,
                "model": run.model,
                "runs": [],
                "groups": [],
            },
        )
        s["runs"].append(run.id)
        if run.group not in s["groups"]:
            s["groups"].append(run.group)
    names = notes.get("groups") or {}
    for g in groups.values():
        g["name"] = (
            names.get(g["id"])
            or f"{g['benchmark'].split('/')[-1]} · {g['model'].split('/')[-1]} · {len(g['tasks'])} tasks"
        )
    return Board(
        runs=runs, trials=trials, tasks=tasks, groups=groups, series=series, notes=notes
    )


# ── transcripts ──────────────────────────────────────────────────────────────────
# One shape for every harness: a list of events, each {"kind": text|call|result|note, ...}.


def _bottega_step_calls(tdir: Path) -> dict[int, list[str]]:
    """The calls of each step as the model wrote them — `- read({"path": …})` lines in the
    recorded response — since the trace keeps the result of an action but not its arguments."""
    out: dict[int, list[str]] = {}
    steps = tdir / "agent" / "trajectory" / "steps"
    if not steps.is_dir():
        return out
    for f in sorted(steps.glob("*.response.md")):
        try:
            n = int(f.name.split(".")[0])
        except ValueError:
            continue
        out[n] = [
            line[2:].strip()
            for line in f.read_text(errors="replace").splitlines()
            if line.startswith("- ") and "(" in line
        ]
    return out


def _bottega_transcript(tdir: Path, limit: int) -> list[dict]:
    trace = tdir / "agent" / "trajectory" / "trace.jsonl"
    out: list[dict] = []
    if trace.exists():
        calls = _bottega_step_calls(tdir)
        for line in trace.read_text(errors="replace").splitlines():
            try:
                e = json.loads(line)
            except (OSError, ValueError):
                continue
            step = e.get("step")
            if e.get("thinking"):
                out.append(
                    {"kind": "think", "step": step, "text": str(e["thinking"])[:limit]}
                )
            if e.get("text"):
                out.append(
                    {"kind": "text", "step": step, "text": str(e["text"])[:limit]}
                )
            written = calls.get(step) or []
            for i, a in enumerate(e.get("actions") or []):
                name = a.get("tool") or a.get("name")
                args = a.get("arguments") or a.get("args")
                if args is None and i < len(written):
                    w = written[i]
                    args = (
                        w[w.index("(") + 1 : w.rfind(")")]
                        if w.startswith(str(name))
                        else w
                    )
                out.append(
                    {
                        "kind": "call",
                        "step": step,
                        "name": name,
                        "args": args,
                        "result": str(a.get("note", ""))[:limit],
                    }
                )
        return out
    # The log is named after the harness, and a recording keeps the name it was made under.
    log = next(
        (
            f
            for f in (tdir / "agent" / n for n in ("bottega.log", "blit.log"))
            if f.exists()
        ),
        None,
    )
    if log:
        for line in log.read_text(errors="replace").splitlines():
            if line.startswith("· "):
                name, _, note = line[2:].partition(" → ")
                out.append({"kind": "call", "name": name, "result": note[:limit]})
            elif line.strip() and "_RESULT {" not in line[:24]:
                out.append({"kind": "text", "text": line[:limit]})
    return out


def _pi_transcript(tdir: Path, limit: int) -> list[dict]:
    out: list[dict] = []
    for f in sorted((tdir / "agent").rglob("*.jsonl")):
        for line in f.read_text(errors="replace").splitlines():
            try:
                e = json.loads(line)
            except (OSError, ValueError):
                continue
            m = e.get("message") if isinstance(e.get("message"), dict) else None
            if not m:
                continue
            role = m.get("role")
            content = m.get("content")
            if role == "assistant":
                for b in content or []:
                    if not isinstance(b, dict):
                        continue
                    if b.get("type") == "text" and b.get("text"):
                        out.append({"kind": "text", "text": b["text"][:limit]})
                    elif b.get("type") == "thinking" and b.get("thinking"):
                        out.append(
                            {"kind": "think", "text": str(b["thinking"])[:limit]}
                        )
                    elif b.get("type") in ("toolCall", "tool_use"):
                        out.append(
                            {
                                "kind": "call",
                                "name": b.get("name"),
                                "args": b.get("arguments") or b.get("input"),
                            }
                        )
            elif role in ("toolResult", "tool"):
                text = (
                    content
                    if isinstance(content, str)
                    else " ".join(
                        x.get("text", "") for x in content or [] if isinstance(x, dict)
                    )
                )
                out.append({"kind": "result", "text": text[:limit]})
            elif role == "user" and isinstance(content, list):
                for b in content:
                    if (
                        isinstance(b, dict)
                        and b.get("type") == "text"
                        and b.get("text")
                    ):
                        out.append({"kind": "user", "text": b["text"][:limit]})
    return out


def _claude_transcript(tdir: Path, limit: int) -> list[dict]:
    out: list[dict] = []
    log = tdir / "agent" / "claude-code.txt"
    if not log.exists():
        return out
    for line in log.read_text(errors="replace").splitlines():
        try:
            e = json.loads(line)
        except (OSError, ValueError):
            if line.strip():
                out.append({"kind": "note", "text": line[:limit]})
            continue
        t = e.get("type")
        m = e.get("message") or {}
        if t == "assistant":
            for b in m.get("content") or []:
                if b.get("type") == "text" and b.get("text"):
                    out.append({"kind": "text", "text": b["text"][:limit]})
                elif b.get("type") == "thinking" and b.get("thinking"):
                    out.append({"kind": "think", "text": str(b["thinking"])[:limit]})
                elif b.get("type") == "tool_use":
                    out.append(
                        {"kind": "call", "name": b.get("name"), "args": b.get("input")}
                    )
        elif t == "user" and isinstance(m.get("content"), list):
            for b in m["content"]:
                if b.get("type") == "tool_result":
                    c = b.get("content")
                    text = (
                        c
                        if isinstance(c, str)
                        else " ".join(
                            x.get("text", "") for x in c or [] if isinstance(x, dict)
                        )
                    )
                    out.append({"kind": "result", "text": text[:limit]})
        elif t == "result":
            out.append(
                {
                    "kind": "note",
                    "text": f"result: {e.get('subtype')} · {e.get('num_turns')} turns · ${e.get('total_cost_usd', 0):.2f}",
                }
            )
    return out


def transcript(run: Run, trial: Trial, limit: int = 4000) -> list[dict]:
    tdir = Path(trial.dir)
    cls = run.agent_class
    if "Bottega" in cls or "Bottega" in cls:
        return _bottega_transcript(tdir, limit)
    if "Pi" in cls:
        return _pi_transcript(tdir, limit)
    if "Claude" in cls:
        return _claude_transcript(tdir, limit)
    return _bottega_transcript(tdir, limit)


def verifier_output(trial: Trial, limit: int = 20000) -> str:
    vdir = Path(trial.dir) / "verifier"
    parts = []
    for name in ("reward.txt", "test-stdout.txt", "test-stderr.txt"):
        p = vdir / name
        if p.exists():
            text = p.read_text(errors="replace")
            parts.append(f"── {name} ──\n{text[-limit:]}")
    return "\n\n".join(parts) or "(no verifier output)"


def as_dict(obj: Any) -> Any:
    if hasattr(obj, "__dataclass_fields__"):
        return {k: as_dict(getattr(obj, k)) for k in obj.__dataclass_fields__}
    if isinstance(obj, dict):
        return {k: as_dict(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [as_dict(v) for v in obj]
    return obj
