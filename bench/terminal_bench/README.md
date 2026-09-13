# Terminal-Bench 2.0 — blit next to Claude Code and pi

[Terminal-Bench](https://www.tbench.ai) compares *harnesses*: the agent is
pluggable, the tasks and the grading are not, and Claude Code, Codex, pi and
a few dozen others ship as first-class agents. It is the one place this
design stands next to them on equal terms — identical tasks, containers,
scoring and model — and its tasks are broader than coding: sysadmin,
forensics, data wrangling, dependency hell, long-horizon exploration.

Two runtimes of this experiment plug in: `blit`, driven by `blit solve`, and
`pi-umwelt`, the same world inside pi, driven by `pi --print -e pi/umwelt.ts`.
Both are installed into the task container offline and leave the same
result behind.

## Requirements

Python 3.12 or later and Harbor, Terminal-Bench 2.0's runner
(`uv tool install harbor`). Docker, with enough memory given to its VM to
run several task containers at once. Two fetch scripts fill the offline
bundles the adapter uploads: `fetch-node.sh` for the node runtimes, both
architectures, and `fetch-agents.sh` for the comparison agents and pi. If
this host reaches the model through a proxy, run with `NODE_USE_ENV_PROXY=1`.

The task images are `linux/amd64`; on Apple Silicon they run emulated, which
makes agent timeouts tighter than they look. Concurrency is bounded by the
Docker VM's memory and CPU, read from `docker info`, with two cores held
back: a trial starved of CPU still finishes, but its grader times out.

## Running it

```sh
uv tool install harbor
mkdir -p ~/.cache/harbor-datasets && (cd ~/.cache/harbor-datasets && harbor datasets download terminal-bench@2.0)
bench/terminal_bench/fetch-node.sh        # once, from the repository root
bench/terminal_bench/fetch-agents.sh
```

Then `bench.py`, which screens tasks, sizes concurrency and puts the
harnesses side by side. Run it with Harbor's own Python
(`uv tool run --from harbor python`):

```sh
python bench.py --list                    # 89 tasks, cheapest first, with why
python bench.py --pick 6 --dry-run        # the plan, no containers
python bench.py -t fix-git --agents blit,pi-umwelt,claude-code --trials 1
```

Or Harbor directly, for one task:

```sh
export PYTHONPATH=/path/to/bench/terminal_bench OPENROUTER_API_KEY=...
harbor run -d terminal-bench@2.0 -i fix-git --agent umwelt_agent:BlitAgent -m openrouter/anthropic/claude-opus-5
```

The CSVs a run produces live in `results/` and are the record; the HTML
reports are generated from `jobs/` by `report.py` and are not tracked.

## The adapter

`umwelt_agent.py` uploads node and this repository as tarballs and unpacks
them in the container, because the base images ship no node and some tasks
cut network egress before the agent runs. It then runs one command — `blit
solve --steps 1000 --workdir . -- '<instruction>'` — with the runtime
contract from [`../README.md`](../README.md) pointed under `/logs/agent`, so
the summary and the trajectory of every step survive the container,
including when the trial times out; `blit replay` runs a trajectory again
offline. The step cap is a backstop against a runaway process, not a budget.
`UMWELT_APPS` is the local apps without the board, since nobody is there to
share it.

## Picking tasks

`bench.py --list` weighs every task by its setup cost — the image build, and
the work the instruction hands the agent, which never shows in the image —
and `--pick` skips the ones that fail setup for every agent in a 16 GB Docker
VM, and takes one task per family (`crack-7z-hash`, `.easy`, `.hard` are one
question at three settings). `KNOWN_BAD` names the tasks that say nothing
about a harness: two whose graders no correct agent can pass —
`nginx-request-logging` greps a config for a directive nginx only accepts in
another file, `password-recovery` trips the provider's content filter — and
one nothing has ever passed.

Prefer tasks graded by behaviour — run the program, hit the service, compare
the output — over ones that grep a file for exact strings. A vetted clean
set (`fix-permissions`, `fix-pandas-version`, `fix-git`,
`organization-json-generator`, `conda-env-conflict-resolution`, …) is where
comparison numbers should come from.

## Results

claude-opus-5 through OpenRouter, 23 tasks, three trials each, 2026-08:

| | solved | cost | cache reuse |
| --- | --- | --- | --- |
| claude-code | 51/69 | $87.17 | 96% |
| pi | 48/69 | **$4.79** | 59% |
| blit | 46/69 | $104.99 | 38% |

Correctness is within a few trials of both. Cost was not: the screen is a
third of the size of a transcript and still cost more, because a small
prompt that changes everywhere buys nothing from a prefix cache. The paint
order and the cache breakpoints were built against this table, and measured
on the same tasks took per-step input cost from $0.0728 to $0.0321 — below
claude-code's $0.0366 — and cache reuse from 38% to 73%. The single largest
cause was one misplaced breakpoint on the volatile tail of the prompt, an
entry written every request and read zero times, which was 71% of the bill.
[`docs/cache.md`](../../docs/cache.md) walks through it.

Earlier, on a clean five-task set with two trials, blit and Claude Code and
pi passed 7, 7 and 7 of 10 with blit processing about half the cumulative
prompt volume at parity cost. Its failures were termination, not context:
both trials of the one task nobody passes ran to the step cap with the
prompt still at 8k, spinning without progress — which is what the stall
guard now ends early under either runtime.

Where a harness fails on this suite, and what the three guards that do not
catch it look like, is [`docs/stall-signals.md`](../../docs/stall-signals.md).
