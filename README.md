# umwelt

**An agent's world is small, constructed, and someone's responsibility.**

[![ci](https://github.com/botiverse/umwelt/actions/workflows/ci.yml/badge.svg)](https://github.com/botiverse/umwelt/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

umwelt is an agent harness built on one claim: what a model should see is not
the transcript of everything that has happened, but a **screen** — a set of
windows, each owned by an app, each showing the current state of something,
rendered fresh every turn against a token budget. There is no history to
compact because nothing accumulates. What survives a step is what is in a
window.

The repository holds the world as a package (`core/`), a reference runtime
that owns the whole loop and draws the same screen for a person as a desktop
(`blit/`), the same world as a guest inside [pi](https://github.com/earendil-works/pi-mono)
(`pi/`), and the benchmarks that put them next to Claude Code, Codex and pi on
Terminal-Bench 2.0 (`bench/`).

![the blit desktop: a conversation on the left, the agent's windows on the right, in the order they are painted into the prompt](docs/desktop.png)

## The idea

The name is Jakob von Uexküll's. An organism does not live in the environment
as it objectively is — the *Umgebung* — but in the part of it that its senses
and its effectors reach: its *Umwelt*. A tick's world has three things in it,
and a person walking through the same meadow lives in a different one. The
gap between the two is not a defect; it is what makes a world livable.

Every mainstream harness gives the model the Umgebung: a transcript in which
everything that ever happened is still present, in the order it happened, and
the only tools for shaping it are truncation and compaction. umwelt gives it
an Umwelt, and Uexküll's terms map onto the architecture one for one:

| Uexküll | here |
| --- | --- |
| **Umgebung** — the surroundings, all of them | the machine, the filesystem, the chat service's servers |
| **Umwelt** — the world as it exists for the subject | the windows on the screen; what is not in a window does not exist for the agent |
| **Merkwelt** — what can be perceived | what the apps project into their windows |
| **Wirkwelt** — what can be acted on | the verbs and syscalls |
| **Funktionskreis** — the functional circle | render, infer, act, state changes, render: one step |

Three things follow, and they are the whole thesis:

- **Context is a budget, not a consequence.** The prompt cannot grow with
  time, only with what the windows are allowed to spend. A run at step 400
  costs what a run at step 4 costs.
- **Nothing is compacted, because there is nothing to compact.** The screen
  is drawn from state each turn rather than appended to. In chess terms the
  usual harness ships the PGN; this one ships the FEN.
- **Pressure degrades a window; it does not delete one.** Under budget a
  window shows less of itself, then stands down to a line naming what is
  behind it. Only the agent closes things.

And one architectural consequence: the thing that constructs the world is a
separate concern from the thing that thinks. `core/` builds the screen and
knows nothing about models. A runtime plugs in underneath — its own loop, or
somebody else's — and decides how a turn is taken.

## What is here

| package | what it is |
| --- | --- |
| [`core/`](core/) | The world. A workspace of windows; the apps that own them (files, editor, terminal, notes, tasks, journal, chat); the render that turns them into one screen against a budget, painting the least recently changed first so the prompt's prefix stays the same bytes; the syscalls and window controls; and the two halves of a step around the model call that is *not* here. |
| [`blit/`](blit/) | The reference runtime. Owns the loop — render, one single-shot completion, apply the actions — a headless command line for benchmarks and scripts, and an Electron desktop that draws the agent's screen for a person: one card per window, as the app that owns it, in the order the model reads them. |
| [`pi/`](pi/) | The same world inside pi. pi keeps its loop, its terminal UI and its session file; before every model call the extension replaces pi's transcript with one rendered screen. |
| [`bench/`](bench/) | How the runtimes are measured: Terminal-Bench 2.0 through Harbor against Claude Code, Codex and stock pi, with identical tasks, containers and model; an earlier in-process A/B; five hand-written tasks with machine checks. |

The argument for all of this, with the measurements that shaped it, is in
[`blit/README.md`](blit/README.md).

## Quick start

You need Node 24 or later and pnpm 11 (`corepack enable` picks the pinned
version). The benchmarks additionally want Python 3.12+, Docker and
[uv](https://docs.astral.sh/uv/).

```sh
git clone https://github.com/botiverse/umwelt.git
cd umwelt
pnpm install        # links the packages, applies patches/, installs the git hooks
pnpm -r test        # 144 tests plus the desktop's, all offline
```

API keys are read from the environment, from the nearest `.env`, or from
`~/.blit/.env`; the desktop has a panel for them. One of these is enough:

```sh
OPENROUTER_API_KEY=…    # any model OpenRouter serves
ANTHROPIC_API_KEY=…
OPENAI_API_KEY=…
GEMINI_API_KEY=…
```

**The desktop** — open a project folder, talk to an agent about it, and watch
what it sees:

```sh
pnpm --filter blit start
```

**Headless** — what the benchmarks drive. One task, one workspace, run until
the agent stops calling things:

```sh
cd blit
node src/cli.ts solve --provider openrouter --model anthropic/claude-sonnet-4.5 \
  --workdir ~/some/project -- "make the failing test pass, then tell me what was wrong"
node src/cli.ts --help      # list, render, trace, replay, watch, …
```

**Inside pi** — the same world, pi's loop:

```sh
pi -e pi/blit.ts            # interactive
pi -p -e pi/blit.ts "the task" < /dev/null   # headless
```

**A benchmark** — a three-way comparison on one Terminal-Bench task, after
the one-time fetch of the offline bundles described in
[`bench/terminal_bench/README.md`](bench/terminal_bench/README.md):

```sh
cd bench/terminal_bench
python bench.py -t fix-git --agents blit,pi-blit,claude-code --trials 1
```

## How a turn works

```
     ┌────────────────────────── the screen (one user message) ──────────────────────────┐
     │ files  project/  3 entries        editor  SPEC.md  ln 1-7/7      terminal  $ pytest │
     │ notes  (what you learned)         tasks  (the plan)              journal  s1.1 …   │
     │ chat   user: make the tests pass                                                    │
     └────────────────────────────────────────────────────────────────────────────────────┘
                     │                                                    ▲
                     ▼  one completion, no history                        │  windows change
              read / write / edit / sh / grep / app(chat, "post …")  ─────┘
```

1. **Render.** Every open window is painted into one text screen, sized in
   tokens. Windows are ordered least-recently-changed first, so the part of
   the prompt that did not change is the same bytes as last turn and the
   provider's cache can reuse it; a cache breakpoint is placed where the
   settled part ends.
2. **Infer.** The model gets the system prompt, that one screen, and the
   tools. Nothing else. Text it writes outside a tool call is dropped: the
   only way to speak is to post into the chat window, because saying
   something is an action in an app like everything else.
3. **Apply.** Each call is a syscall or a window control. `read` puts the file
   in the editor, `sh` gives the command a window of its own, `grep` a window
   of matches. The screen is redrawn. A turn with no calls is the end of the
   turn, and the only end there is.

The agent's memory — notes, plan, journal — is locked into the screen. What it
learned is written down at the moment a window closes, because afterwards it
is no longer looking at it and has no other memory of it.

## Runtimes

A runtime is `core/` plus whose loop and whose front end. Two exist:

| | loop | front end | what it owns |
| --- | --- | --- | --- |
| **blit** | its own | its desktop | everything: the reference, and the ceiling the others are measured against |
| **pi-blit** | pi's | pi's | what the model sees; pi keeps the transcript, the retries and the session file |

They honour one contract, so one benchmark measures both. A bench sets two
environment variables and reads two files:

```
UMWELT_RESULT_FILE   where to leave the run's summary — steps, tokens, cache, cost, outcome
UMWELT_TRACE_DIR     where to leave the trajectory — every screen, response and action
```

A runtime that takes its steps through core's `beginStep` and `finishStep`
leaves both without writing either itself. Adding a runtime is a subclass of
`UmweltAgent` in `bench/terminal_bench/umwelt_agent.py` that says what to
install beside the workspace and what command line to type.

## Status

Experimental, and honest about it. The design has been measured on one
benchmark and a few models, the numbers are in [`blit/README.md`](blit/README.md)
with their caveats, and the interfaces will change. What is stable is the
claim; what is being worked out is how much of the world a guest runtime can
construct inside a harness it does not own. A dsh plugin and a Claude Code
plugin are the next two answers to that question.

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for setup, the commit convention and
where things go. Agents changing this code read [`AGENTS.md`](AGENTS.md).

## License

[Apache License 2.0](LICENSE).
