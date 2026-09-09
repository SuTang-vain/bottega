# Terminal-Bench 2.0 — blit next to Claude Code and Codex

[Terminal-Bench](https://www.tbench.ai) exists to compare *harnesses*. The agent
is pluggable, the tasks and the grading are not, and Claude Code, Codex, pi and
a few dozen others ship as first-class agents. That makes it the only place this
experiment can stand next to them on equal terms: identical tasks, identical
containers, identical scoring.

Its tasks are also broader than coding — sysadmin, forensics, data wrangling,
dependency hell, long-horizon exploration — which is where a context that does
not grow with time should matter more than it does on single-file exercises.

## Harbor, not `tb`

2.0 is a different framework, not a bigger dataset. The runner is **Harbor**, and
moving to it deleted three of this directory's jobs:

- **No comparison adapters.** claude-code, codex and pi are built in. Only
  `umwelt_agent.py` remains, loaded by import path exactly as before
  (`--agent module:Class`), so nothing about how we plug in had to change.
- **No scraping.** Harbor records tokens and cost per trial itself. The old
  driver mined them out of an asciinema recording, which silently returned zeros
  whenever the console truncated.
- **No guessing at concurrency.** Every task declares its memory, CPUs and
  timeouts in `task.toml`, so how many trials fit is computed rather than
  learned by exhausting the machine.

It also ships an **oracle** agent that verifies each task is solvable, which is
the thing that made 0.1.1's broken graders so expensive to discover.

## Requirements

Python ≥ 3.12 — the adapter uses `typing.override` — and one third-party
package, Harbor (`uv tool install harbor`); `pyproject.toml` says the same.
Docker, with enough memory given to its VM to run several task containers at
once (see [what actually limits concurrency](#what-actually-limits-concurrency)
below). Two fetch scripts fill the offline bundles the adapters upload:
`fetch-node.sh` for the node runtimes and `fetch-agents.sh` for the comparison
agents and pi. If this host reaches the model through a proxy, run with
`NODE_USE_ENV_PROXY=1`, because Node's `fetch` ignores `http_proxy` otherwise;
a SOCKS `all_proxy` is dropped for the run, because Harbor's HTTP client cannot
speak it and fails before the first trial if it tries.
The CSVs a run produces live in `results/` and are the record; the HTML reports
are generated from `jobs/` by `report.py` and `final_report.py` and are not
tracked.

## Running it

```sh
uv tool install harbor

# once: the tasks, read locally for screening
mkdir -p ~/.cache/harbor-datasets && (cd ~/.cache/harbor-datasets && harbor datasets download terminal-bench@2.0)

# once, from the repository root: the node runtimes the offline install needs
# (both architectures), and the comparison agents (claude-code, and pi for the
# pi-umwelt runtime)
bench/terminal_bench/fetch-node.sh
bench/terminal_bench/fetch-agents.sh
```

Then drive it through `bench.py`, which screens tasks, sizes concurrency and puts
the harnesses side by side. The scripts import `harbor`, so run them with
Harbor's own Python — `~/.local/share/uv/tools/harbor/bin/python`, or
`uv tool run --from harbor python` — where this README says `python`:

```sh
python bench.py --list                    # 89 tasks, cheapest first
python bench.py --pick 4 --dry-run        # the plan, no containers
python bench.py -t fix-git --agents blit,pi-umwelt,claude-code
```

There are two runtimes of this experiment to put beside the others: `blit`
(`umwelt_agent:BlitAgent`) is the blit app's own loop, driven by `blit solve`;
`pi-umwelt` (`umwelt_agent:PiUmweltAgent`) is the same world inside pi, driven
by `pi --print -e pi/umwelt.ts`. Both are installed offline the same way and leave
the same result behind.

Or call Harbor directly for one task:

```sh
export PYTHONPATH=/path/to/bench/terminal_bench OPENROUTER_API_KEY=...
harbor run -d terminal-bench@2.0 -i fix-git \
  --agent umwelt_agent:BlitAgent -m openrouter/anthropic/claude-opus-5
```

## The container is amd64, this machine is not

The 2.0 task images are `linux/amd64`. On Apple Silicon they run **emulated**,
which costs wall-clock time and makes agent timeouts tighter than they look. It
also means the offline install cannot assume the host's architecture: the agent
asks the container `uname -m` and uploads the matching node build. Getting this
wrong fails as `exit 127: /opt/node/bin/node: cannot execute: required file not
found`, which reads as a missing binary and is really a missing ELF interpreter.

## What actually limits concurrency

Not the machine. Containers live in Docker Desktop's VM, which here is given
**15.7 GB of a 32 GB host** — so a note that this was "a 16 GB machine" described
the VM, not the box. `bench.py` reads `docker info` and bounds concurrency two
ways: by memory, and by CPU with two cores held back. The second is the one that
bit before — a trial starved of CPU still finishes, but its *grader* times out,
so a task the agent solved is recorded as a failure.

## The adapter

`umwelt_agent.py` installs node and this experiment into the task container
**offline**: the runtime and the whole app (source and `node_modules`) are
uploaded as tarballs and only unpacked, because the base images ship no node and
some tasks cut network egress before the agent runs. `BlitAgent` then runs one
command:

```sh
blit solve --provider openrouter --model <model> --steps 1000 --workdir . -- '<instruction>'
```

`solve` creates a workspace, posts the instruction into the chat window, and
steps until the agent yields. The step cap is a backstop against a runaway
process, not a budget; an arm's `steps=` lowers it. The `--` is there because
an instruction is markdown and one of them opens with a bullet, which the
argument parser would otherwise read as an unknown option. The session lives
under the agent user's home, keyed by `--workdir` as every blit session is, so
a task never sees the harness's own state among its files.

The bench's half of the runtime contract — the variables it sets and the
files it reads — is the table in the root README's
[Runtimes](../../README.md#runtimes) section. Here `UMWELT_RESULT_FILE` and
`UMWELT_TRACE_DIR` point under `/logs/agent`, and `UMWELT_APPS` is
`BENCH_APPS`: the local apps, without the board, since nobody is there to
share it; an arm's `apps=` overrides the set. `PiUmweltAgent` satisfies the
same contract with a different command line and the same reader. Everything
written to `/logs/agent` is synced back to the host after the run, so
`umwelt-result.json` (the token/cost/outcome summary) and `trajectory/` (every
step's screen, response, actions and cost — replayable with `blit replay`)
survive the container, including when the trial times out. The `UMWELT_RESULT`
line both runtimes print at the end is how `trials.py` tells a run that
stopped from one that was stopped.

## First pilot (2026-08-09)

Three harnesses, one model (claude-opus-5 via OpenRouter), three tasks, three
trials each — 27 runs. Raw per-trial data in `results/pilot-2026-08-09.csv`.

### Outcome (trials passed / 3)

| task | blit | claude-code | pi |
| --- | --- | --- | --- |
| fix-permissions | **3/3** | 2/3 | **3/3** |
| nginx-request-logging | 0/3 | 0/3 | 0/3 |
| password-recovery | 1/3 | 2/3 | 0/3 |

Success rate is roughly level. nginx is 0/3 for everyone — blit passed 7 of
its 8 grading checks, missing one config-settings detail, so it is task
difficulty, not a harness gap. password-recovery is poisoned: the task (recover
a deleted file's password, then brute-force guesses) trips the upstream content
filter, which is why pi went 0/3 and blit 1/3 — nothing a harness controls.
It is replaced in later pilots.

### Context cost (blit vs claude-code, same task, same model)

| task | metric | blit | claude-code | ratio |
| --- | --- | --- | --- | --- |
| fix-permissions | input tokens | **12.6k** | 94.7k | 7.5× |
| | peak prompt | **483** | 9,500 | 20× |
| | cache-write | **1.8k** | 31.8k | 18× |
| | cost | **$0.034** | $0.059 | — |
| nginx | input tokens | **45.5k** | 199k | 4.4× |
| | peak prompt | **1,884** | 80,223 | 43× |
| | cache-write | **16.6k** | 35k | 2× |
| password | peak prompt | (poisoned) | 160,197 | — |

pi emits no token data (its CLI does not print usage), so it is compared on
outcome and wall time only; on those it tracks blit.

### What the pilot established

- **The efficiency claim holds, and is large.** Same model, same work, same step
  count — blit uses 4–7× fewer input tokens and a 20–43× smaller peak prompt.
  On password-recovery claude-code's prompt reached 160k, nearing opus-5's 200k
  ceiling; blit structurally cannot get there.
- **Re-rendering every turn does not wreck the cache.** The earlier worry (a
  screen that changes each step pays to re-cache it) does not show up: blit's
  hit rate is competitive (86% on fix-permissions vs claude's 66%), and its
  cache-*write* — the part that actually costs — is 2–18× smaller in absolute
  terms because the screen it re-caches is one to two orders of magnitude smaller.
  This, not output savings, is why it is cheaper.
- **Success rate is level, not ahead.** blit's win is efficiency, not
  correctness. Its one clear loss (password) was the content filter plus a crash
  bug in `solve` that let one failed inference wedge the whole run (now fixed:
  an inference error is recorded and the run exits cleanly instead of hanging
  until the harness times out).

### Two measurement bugs found and fixed

- Terminal-Bench mis-labels Claude Code runs `agent_timeout` even when the agent
  finished in seconds (`terminal_reason: "completed"`, `duration_api_ms` ~10s):
  its stream-json output does not raise the done-signal tb waits for, so tb waits
  out its own timeout. Real completion time is in the result line, not the wall.
- The collector's regex looked for `^{"type":"result"`, but that field sits at
  the *end* of Claude Code's long result object, so every token count read as
  zero. Fixed to scan for the result object anywhere in the line.

## Task selection

`bench.py` now screens the dataset instead of leaving choice to memory:

    python bench.py --list                 # all 89, lightest first, with why
    python bench.py --pick 6 --dry-run     # what it would run, no containers
    python bench.py --pick 6 --trials 1    # actually run them

Each task gets a **weight** from three places, because setup cost arrives from
three directions: heavy libraries in the `Dockerfile` (the image build), and the
work the task hands the *agent* — visible in the instruction and the reference
solution, never in the image. `oom` and `hf-model-inference` ship two-line
Dockerfiles and then ask for a model download; that is why the instruction is
read too. Anything at weight ≥ 2 has, in the 15.7 GB Docker VM described above,
failed setup for every agent regardless of harness, so `--pick` skips it and naming it prints a warning
before the containers start. `--include-heavy` overrides.

`--pick` also takes one task per *family*: `crack-7z-hash`, `crack-7z-hash.easy`
and `crack-7z-hash.hard` are one question at three settings, and spending three
containers on them buys one answer.

`KNOWN_BAD` holds the tasks that produce no signal about the harness, each with
its reason — the two broken graders below, plus `configure-git-webserver`, which
nothing has passed and so discriminates between nothing.

### Prefer behavioural grading

Two of the first three pilot tasks could not be passed by a correct agent, which
cost real time to discover:

- **nginx-request-logging** grades by `re.search`-ing `benchmark-site.conf` for
  `limit_req_zone ... rate=10r/s`. But nginx only accepts `limit_req_zone` in the
  `http` block (the main `nginx.conf`); placing it in a `server` conf fails
  `nginx -t`. So a correctly configured server puts it where the grader does not
  look, and every agent — blit and Claude Code alike — scores 7/8, failing
  the one literal check. The task is unpassable without misconfiguring nginx.
- **password-recovery** trips the upstream content filter (recover a deleted
  password, then brute-force it), so runs fail on `content_filter`, not ability.

Both are *literal* graders: they grep a specific file for exact strings, and
collide with real-world constraints or safety filters. Prefer **behavioural**
graders — run the program, hit the service, compare the output — which pass any
agent that actually does the job. `scripts`-style heuristic: a test that uses
`subprocess`/`os.popen`/`requests`/`import <subject>` and does *not* `re.search`
a config file is usually clean. A vetted clean set (fix-permissions,
fix-pandas-version, fix-git, configure-git-webserver, organization-json-generator,
conda-env-conflict-resolution, …) is where comparison numbers should come from.

## First clean three-way run (256K ctx, 5 tasks × 2 trials, opus-5)

Pass: blit 6/10, claude-code 7/10, pi 7/10. blit's one lost trial was an
infra crash (a concurrently-written dist tarball, since fixed) — capability is
7/10, a tie. Both blit and claude-code go 0/2 on configure-git-webserver: a
genuinely hard task, not a grading defect.

Token efficiency, per task where both agents' usage was captured (cumulative
input tokens / cost):

| task           | blit        | claude-code     |
|----------------|-----------------|-----------------|
| fix-git        | 176k / $0.33    | 362k / $0.32    |
| fix-pandas     | 248k / $0.50    | 454k / $0.64    |
| fix-permissions| 66k  / $0.07    | 95k  / $0.065   |
| organization   | 176k / $0.44    | 360k / $0.42    |

On normal tasks blit processes ~half the cumulative prompt volume at parity
cost — the rendered-window context is genuinely leaner per turn.

**The failure mode is termination, not context bloat.** Both configure-git
trials ended `steps_exhausted` at the 60-step cap that run used, with peak
prompt still ~8K: the per-turn context never grew — the agent simply spun
without progress and never yielded. Cost ballooned ($3.60/$4.21) because a
task where every window changes each step shatters the cacheable prefix, so
usage went to expensive cache-*writes* (521K) over cheap cache-reads (273K).
The lever is a loop guard that ends such a run early instead of letting it
melt — which lifts aggregate token efficiency without touching pass rate (the
task is unwinnable for both). Core has one now: a run repeating one call with
one result past the stall guard ends `looping: …` under both runtimes.
