"""One place that reads a trial, for every report that wants to know about one.

Five scripts grew their own copy of this: what the trial scored, how many steps
it took, what it spent, and — the part that matters most and was hardest won —
whether it was scored at all. They drifted, as copies do. The rule that a grader
which never ran is not a failing agent lived in the dashboard alone, so the
report that produces the actual comparison still counted thirteen environment
failures as capability failures, unevenly across harnesses.

So a trial is read here, once, and the readers all consume the same answer.

The three harnesses record entirely different things in different places, which
is the reason this is worth a module rather than a function:

  * bottega writes one line per step, with that step's usage and its calls
  * claude-code totals its own run in `final_metrics`; it keeps a `steps` array
    but puts no usage in it, so per-step figures are not available for it at all
  * pi records usage on every assistant message in its session log

Cost is computed here too, from those token counts against one price card,
because the harnesses do not agree about their own bills: pi prices with a card
that predates the model and reports about an eighth of the truth.

    python3 trials.py --stamp 0810-1834          # what was measured
    python3 trials.py --stamp 0810-1834 --ungraded   # and what was not
"""

from __future__ import annotations

import argparse
import json
import re
from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

import providers

HERE = Path(__file__).resolve().parent
JOBS = HERE / "jobs"

# The kinds a prompt is made of: everything the model reads, at three rates. The
# rates are the model's, from the registry (`providers.card`); the cache-write
# rate is what decides these comparisons on Anthropic models — 12.5× a cache
# read, so a harness that repaints its prompt pays an order of magnitude more
# for the same tokens than one that appends to it.
PROMPT = ("fresh", "cache_read", "cache_write")
KINDS = (*PROMPT, "output")

# A pytest run says how it ended, one way or the other. Nothing else in the
# verifier's output does, and a zero reward on its own cannot tell a task the
# agent got wrong from a grader that died installing itself.
PYTEST_SUMMARY = re.compile(r"\b\d+\s+(passed|failed|error)", re.I)
PYTEST_LINE = re.compile(r"::test_\w+\s+(PASSED|FAILED)")


def cost_of(tokens: Counter, card: dict[str, float] | None, kinds: Iterable[str] = KINDS) -> float:
    """Dollars for these tokens on a model's card (`providers.card`); `kinds` narrows the
    bill, as `PROMPT` does for the input side alone. Zero for a model with no card."""
    if not card:
        return 0.0
    return sum(tokens.get(k, 0) * card[k] for k in kinds) / 1e6


def prompt_of(tokens: Counter) -> int:
    return sum(tokens[k] for k in PROMPT)


def cache_hit_of(tokens: Counter) -> float:
    return tokens["cache_read"] / max(1, prompt_of(tokens))


@dataclass
class Step:
    """One model call. Empty for claude-code, which records no per-step usage."""

    index: int
    fresh: int = 0
    cache_read: int = 0
    cache_write: int = 0
    output: int = 0
    calls: list[str] = field(default_factory=list)

    @property
    def prompt(self) -> int:
        return self.fresh + self.cache_read + self.cache_write


@dataclass
class Trial:
    agent: str
    task: str
    trial: str
    #: pass | fail | ungraded — and `ungraded` is not a result, it is a hole.
    verdict: str = "ungraded"
    #: Whether the agent's own run reached its end. A trial killed while it was
    #: running still leaves a result.json with the tokens it had spent so far, and
    #: those look exactly like a run that finished early — cheap, few steps, no
    #: verdict. Averaging them in reports a harness that got faster and cheaper by
    #: being interrupted, which is how a benchmark lies about the thing it exists
    #: to measure.
    completed: bool = True
    timed_out: bool = False
    why_ungraded: str = ""
    tokens: Counter = field(default_factory=Counter)
    steps: list[Step] = field(default_factory=list)
    wall_s: float = 0.0
    reported_cost: float = 0.0
    #: The model as the harness recorded it; what the trial is priced by.
    model: str = ""
    path: Path | None = None

    @property
    def passed(self) -> bool:
        return self.verdict == "pass"

    @property
    def graded(self) -> bool:
        return self.verdict in ("pass", "fail")

    @property
    def n_steps(self) -> int:
        return len(self.steps) or int(self.tokens.get("steps", 0))

    @property
    def prompt_tokens(self) -> int:
        return prompt_of(self.tokens)

    @property
    def cache_hit(self) -> float:
        return cache_hit_of(self.tokens)

    @property
    def cost(self) -> float:
        return cost_of(self.tokens, providers.card(self.model))

    @property
    def peak_prompt(self) -> int:
        """The largest prompt this run sent. Zero where steps are not recorded."""
        return max((s.prompt for s in self.steps), default=0)

    @property
    def n_calls(self) -> int:
        return sum(len(s.calls) for s in self.steps)

    @property
    def tools(self) -> Counter:
        """How often each tool was called. Empty for a harness without steps."""
        out: Counter = Counter()
        for step in self.steps:
            out.update(step.calls)
        return out


# ───────────────────── each harness's own bookkeeping ────────────────────


def _bottega(trial_dir: Path) -> tuple[Counter, list[Step]]:
    trace = trial_dir / "agent" / "trajectory" / "trace.jsonl"
    tokens, steps = Counter(), []
    if not trace.exists():
        return tokens, steps
    for line in trace.read_text().splitlines():
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            continue
        step = Step(
            index=row.get("step", len(steps) + 1),
            fresh=row.get("in", 0),
            cache_read=row.get("cache_read", 0),
            cache_write=row.get("cache_write", 0),
            output=row.get("out", 0),
            calls=[c.get("name", "?") for c in (row.get("calls") or [])],
        )
        steps.append(step)
        for key in ("fresh", "cache_read", "cache_write", "output"):
            tokens[key] += getattr(step, key)
    return tokens, steps


def _claude_code(trial_dir: Path) -> tuple[Counter, list[Step]]:
    """Totals only. Its `steps` array carries messages, never usage."""
    path = trial_dir / "agent" / "trajectory.json"
    if not path.exists():
        return Counter(), []
    try:
        metrics = json.loads(path.read_text()).get("final_metrics") or {}
    except (json.JSONDecodeError, OSError):
        return Counter(), []
    extra = metrics.get("extra") or {}
    read = extra.get("total_cache_read_input_tokens", 0)
    written = extra.get("total_cache_creation_input_tokens", 0)
    return Counter(
        {
            # `total_prompt_tokens` already includes both cache figures, so fresh
            # input is what is left of it rather than the whole of it.
            "fresh": max(0, metrics.get("total_prompt_tokens", 0) - read - written),
            "cache_read": read,
            "cache_write": written,
            "output": metrics.get("total_completion_tokens", 0),
            "steps": metrics.get("total_steps", 0),
        }
    ), []


def _pi(trial_dir: Path) -> tuple[Counter, list[Step]]:
    sessions = sorted((trial_dir / "agent" / "pi" / "sessions").glob("*.jsonl"))
    tokens, steps = Counter(), []
    if not sessions:
        return tokens, steps
    for line in sessions[0].read_text().splitlines():
        try:
            message = json.loads(line).get("message") or {}
        except json.JSONDecodeError:
            continue
        usage = message.get("usage")
        if not usage:
            continue
        step = Step(
            index=len(steps) + 1,
            fresh=usage.get("input", 0),
            cache_read=usage.get("cacheRead", 0),
            cache_write=usage.get("cacheWrite", 0),
            output=usage.get("output", 0),
            calls=[
                c.get("name", "?")
                for c in (message.get("content") or [])
                if isinstance(c, dict) and c.get("type") == "toolCall"
            ],
        )
        steps.append(step)
        for key in ("fresh", "cache_read", "cache_write", "output"):
            tokens[key] += getattr(step, key)
    return tokens, steps


@dataclass(frozen=True)
class Harness:
    """One agent the bench runs and reads: its name, what `harbor run --agent` is
    given for it, how its trial is read, and what its log's last line says when the
    agent decided to stop. Absent, that line means something else stopped it.
    """

    name: str
    harbor: str
    read: Callable[[Path], tuple[Counter, list[Step]]]
    finished: tuple[str, ...]


# The harnesses, in the order every report lists them, and the one table the
# runner and the reports both read, so they cannot disagree about which exist.
# bottega is ours, by import path; the rest are Harbor's own, subclassed in
# `offline_agents` to install from a cached artifact instead of over the network,
# and otherwise untouched. Every bottega runtime leaves the same trajectory, so
# one reader serves bottega and bottega-inside-pi alike.
# A recording keeps the names it was made under, and this harness has had
# three: `viewport` until 2026-08-12, `blit` (with `pi-umwelt` beside it, and
# `UMWELT_RESULT` as core's marker) until 2026-09-20, `bottega` since. `FORMER`
# is the one place the old spellings live, so that a job directory, a log and
# a marker from any of those days read the same as one from today.
FORMER = {"viewport": "bottega", "blit": "bottega", "pi-umwelt": "pi-bottega"}
FORMER_MARKERS = ("UMWELT_RESULT", "BLIT_RESULT", "VIEWPORT_RESULT")
HARNESSES = (
    Harness("bottega", "bottega_agent:BottegaAgent", _bottega, ("BOTTEGA_RESULT", *FORMER_MARKERS)),
    # Before pi-bottega left core's marker, the only sign of a settled run was pi's own event in the JSON stream.
    Harness(
        "pi-bottega",
        "bottega_agent:PiBottegaAgent",
        _bottega,
        ("BOTTEGA_RESULT", "UMWELT_RESULT", '"type":"agent_settled"'),
    ),
    Harness("claude-code", "offline_agents:ClaudeCodeOffline", _claude_code, ("total_cost_usd",)),
    Harness("pi", "offline_agents:PiOffline", _pi, ("usage",)),
)
AGENTS = tuple(h.name for h in HARNESSES)
HARBOR_AGENT = {h.name: h.harbor for h in HARNESSES}
READERS = {h.name: h.read for h in HARNESSES}
FINISHED = {h.name: h.finished for h in HARNESSES}
for _was, _now in FORMER.items():
    READERS[_was] = READERS[_now]
    FINISHED[_was] = FINISHED[_now]


def canonical(agent: str) -> str:
    """The name a job's harness goes by now, whatever its directory says."""
    return FORMER.get(agent, agent)


# ──────────────────────────────── reading ───────────────────────────────


def agent_finished(trial_dir: Path, agent: str) -> bool:
    """Whether the agent ran to its own end rather than being cut off.

    Read from the agent's log rather than from Harbor, which records a killed
    trial and a finished one the same way. Unknown harnesses are assumed to have
    finished: guessing "interrupted" would silently drop real measurements.
    """
    markers = FINISHED.get(agent)
    if not markers:
        return True
    logs = list(trial_dir.glob("agent/*.log")) + list(trial_dir.glob("agent/**/*.log"))
    if not logs:
        return True
    return any(m in log.read_text(errors="ignore") for log in logs for m in markers)


def read_trial(trial_dir: Path, agent: str) -> Trial | None:
    """One trial, or None if it has not finished."""
    result = trial_dir / "result.json"
    if not result.exists():
        return None
    try:
        data = json.loads(result.read_text())
    except (json.JSONDecodeError, OSError):
        return None

    out = Trial(
        agent=canonical(agent),
        task=data.get("task_name", trial_dir.name.split("__")[0]),
        trial=trial_dir.name.split("__")[-1],
        path=trial_dir,
        reported_cost=(data.get("agent_result") or {}).get("cost_usd") or 0.0,
        model=providers.of_record((data.get("agent_info") or {}).get("model_info")),
    )
    tokens, steps = READERS.get(agent, lambda _: (Counter(), []))(trial_dir)
    out.tokens, out.steps = tokens, steps
    out.completed = agent_finished(trial_dir, agent)

    if data.get("started_at") and data.get("finished_at"):
        at = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
        out.wall_s = (at(data["finished_at"]) - at(data["started_at"])).total_seconds()

    error = (data.get("exception_info") or {}).get("exception_type") or ""
    out.timed_out = "Timeout" in error

    rewards = (data.get("verifier_result") or {}).get("rewards") or {}
    if not rewards:
        out.why_ungraded = error or "no rewards recorded"
        return out
    stdout = trial_dir / "verifier" / "test-stdout.txt"
    text = stdout.read_text(errors="ignore") if stdout.exists() else ""
    if text and not (PYTEST_SUMMARY.search(text) or PYTEST_LINE.search(text)):
        # The verifier produced output and none of it is a verdict, so the tests
        # never ran. Every task installs its environment from the network when it
        # scores; when that fails Harbor still writes `reward: 0.0`.
        out.why_ungraded = (
            "grader could not install uv"
            if "uvx: command not found" in text
            else "grader's dependencies timed out"
            if "network timeout" in text
            else "grader produced no verdict"
        )
        return out
    if not out.steps and not out.tokens and out.agent in READERS:
        # Zero tokens with a finished trial means the agent never ran — an
        # instruction that read as a command-line flag, an install that failed.
        # Scoring that as a failed attempt measures the plumbing.
        out.why_ungraded = f"agent never ran ({error or 'no tokens spent'})"
        return out
    out.verdict = "pass" if all(float(v) >= 1.0 for v in rewards.values()) else "fail"
    return out


def load(stamp: str, jobs_dir: Path | None = None) -> list[Trial]:
    """Every finished trial under job directories matching `stamp`."""
    root = jobs_dir or JOBS
    out: list[Trial] = []
    for job in sorted(root.glob(f"{stamp}*")):
        agent = job.name.split("-", 2)[-1]
        for trial_dir in sorted(job.glob("*__*")):
            trial = read_trial(trial_dir, agent)
            if trial:
                out.append(trial)
    return out


def usage(group: Iterable[Trial]) -> Counter:
    """Every token these trials spent, by kind, in one Counter.

    Each report used to add this up for itself and divide it its own way. Summed
    here, `prompt_of` and `cache_hit_of` read the total exactly as a trial's own
    properties read one trial, so a page and a table cannot disagree about a hit rate.
    """
    out: Counter = Counter()
    for t in group:
        out.update(t.tokens)
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--stamp", required=True)
    ap.add_argument("--ungraded", action="store_true", help="list what was not measured")
    args = ap.parse_args()

    trials = load(args.stamp)
    if not trials:
        raise SystemExit(f"no finished trials under jobs/{args.stamp}*")

    by_agent: dict[str, list[Trial]] = {}
    for t in trials:
        by_agent.setdefault(t.agent, []).append(t)

    # Two denominators, on purpose. A score can only be averaged over trials that
    # were *scored*; what a run cost was spent whether or not the grader worked,
    # and averaging that over the graded ones alone reports a cheaper harness than
    # anybody paid for. Both are named in the header so neither can be quoted as
    # the other.
    cut = sum(1 for t in trials if not t.completed)
    if cut:
        print(f"\n{cut} trial(s) were cut off mid-run and are left out of the per-run columns.")
    print(
        "\n| harness | graded | pass@1 (graded) | steps/run | prompt tok/run | cache hit | cost/run (ran) | reported |"
    )
    print("|---|---|---|---|---|---|---|---|")
    for agent, group in sorted(by_agent.items()):
        graded = [t for t in group if t.graded]
        # Only runs the agent itself ended. A trial killed mid-flight has real
        # tokens on the clock and no verdict, and averaging it in reports a
        # harness made cheaper by being interrupted.
        ran = [t for t in group if t.completed and (t.n_steps or t.prompt_tokens)] or graded
        g = len(graded) or 1
        r = len(ran) or 1
        hit = cache_hit_of(usage(ran))
        print(
            f"| {agent} | {len(graded)}/{len(group)} | "
            f"{sum(t.passed for t in graded)}/{len(graded)} = {100 * sum(t.passed for t in graded) / g:.1f}% | "
            f"{sum(t.n_steps for t in ran) / r:.1f} | {sum(t.prompt_tokens for t in ran) / r:,.0f} | "
            f"{100 * hit:.0f}% | ${sum(t.cost for t in ran) / r:.2f} | "
            f"${sum(t.reported_cost for t in ran) / r:.2f} |"
        )

    if args.ungraded:
        holes = [t for t in trials if not t.graded]
        print(f"\n{len(holes)} trial(s) were not measured:\n")
        for t in holes:
            print(f"  {t.agent:12} {t.task:26} {t.why_ungraded}")


if __name__ == "__main__":
    main()
