# umwelt

**An agent harness where the context is a projection of app state, not a transcript.**

[![ci](https://github.com/botiverse/umwelt/actions/workflows/ci.yml/badge.svg)](https://github.com/botiverse/umwelt/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

In umwelt the agent's world is the state of its apps: the files it has open,
the commands it has run, the channel it is talking in, its notes, its plan,
its journal. What the model sees on any turn is a small set of **windows** onto
that state — one screen, rendered fresh from the apps against a token budget.
The screen is a projection of the whole world; the world is never the screen.

So there is no transcript. Nothing accumulates between turns and nothing is
compacted, because the context is redrawn from state rather than appended to.

> **This is an agent that runs shell commands and edits files on your
> machine, as you, without asking.** Run it in a container or a disposable
> checkout, give it a key with a spending limit, and read
> [`SECURITY.md`](SECURITY.md) before pointing it at anything you care about.

The repository holds the world as a package (`core/`); the apps, one package
each (`apps/`); **blit**, the app — a desktop with its own loop inside
(`blit/`); umwelt inside
[pi](https://github.com/earendil-works/pi-mono), the first of the existing
harnesses it runs in (`pi/`); and the benchmarks that put them next to Claude
Code, Codex and pi on Terminal-Bench 2.0 (`bench/`).

![the blit desktop: a conversation on the left, the agent's windows on the right, in the order they are painted into the prompt](docs/desktop.png)

## The idea

Every mainstream harness keeps a transcript: user turn, assistant turn, tool
call, tool result, forever. Everything that ever happened is still in the
prompt, in the order it happened, and the only tools for shaping it are
truncation and compaction. Context management becomes the problem.

umwelt separates the two things a transcript conflates. **State** lives in
apps and is the agent's world — a file is in the editor, a command's output is
in the terminal, a decision is in the notes. **Context** is a projection of
that state: each turn, the apps render their windows into one screen, sized in
tokens, and that screen is the entire prompt. Three things follow:

- **Context is a budget, not a consequence.** The prompt cannot grow with
  time, only with what the windows are allowed to spend. A run at step 400
  costs what a run at step 4 costs.
- **Nothing is compacted, because there is nothing to compact.** The screen
  is drawn from state each turn rather than appended to.
- **Pressure degrades a window; it does not delete state.** Under budget a
  window shows less of itself, then stands down to a line naming what is
  behind it. Only the agent closes things, and what it learned is written
  down at that moment, because afterwards it is no longer looking at it.

And one architectural consequence: the thing that projects the world is a
separate concern from the thing that thinks. `core/` defines what an app
is and owns the render, and knows nothing about models or about any particular
app; each app is a package of its own with its own state. A runtime plugs in
underneath — its own loop, or somebody else's — and decides how a turn is
taken.

## What is here

| package | what it is |
| --- | --- |
| [`core/`](core/) | The world. A workspace of windows; the contract an app meets to own one, and a registry a runtime fills; the tools it makes of every app's verbs, and the window controls; the render that turns the windows into one screen against a budget, painting the least recently changed first so the prompt's prefix stays the same bytes; and the two halves of a step around the model call that is *not* here. |
| [`ui/`](ui/) | The toolkit a window is drawn with for a person: the contract an app's view meets, the components, the palette. Loaded only where there is a page; a runtime without one never sees React. |
| [`apps/`](apps/) | The apps, one package each: files, editor, terminal, notes, tasks, journal, board, chat and Slack, and the channels library chat and Slack are built from. Each owns its window's state, declares its verbs, projects the window for the model and draws it for a person, and reaches core only through the contract. `tasks` and `board` are the `tracker` library over two backends — the session, and a file with the project — the way chat and Slack are `channels` over two services. `@umwelt/apps` is the standard set a runtime installs. |
| [`blit/`](blit/) | The app. An Electron desktop with its own loop inside — render, one single-shot completion, apply the actions — that draws the agent's screen for a person: one card per window, as the app that owns it, in the order the model reads them. Plus a headless command line for benchmarks and scripts. |
| [`pi/`](pi/) | umwelt inside pi. pi keeps its loop, its terminal UI and its session file; before every model call the extension replaces pi's transcript with one rendered screen. |
| [`bench/`](bench/) | How the runtimes are measured: Terminal-Bench 2.0 through Harbor against Claude Code, Codex and stock pi, with identical tasks, containers and model; an earlier in-process A/B; five hand-written tasks with machine checks. |

How the packages fit, and the rule at each boundary, is in
[`docs/architecture.md`](docs/architecture.md). The design decisions, with
the measurements that shaped them, are in [`blit/README.md`](blit/README.md).

## Quick start

You need Node 24 or later and pnpm 11 (`corepack enable` picks the pinned
version). The benchmarks additionally want Python 3.12+, Docker and
[uv](https://docs.astral.sh/uv/).

```sh
git clone https://github.com/botiverse/umwelt.git
cd umwelt
pnpm install        # links the packages, applies patches/, installs the git hooks
pnpm -r test        # 221 tests, all offline
```

API keys are read from the environment or from `~/.blit/.env`, never from a
`.env` in the working directory; the desktop has a panel for them. One of
these is enough:

```sh
OPENROUTER_API_KEY=…    # any model OpenRouter serves
ANTHROPIC_API_KEY=…
OPENAI_API_KEY=…
GEMINI_API_KEY=…
```

An app that needs a secret of its own — Slack's bot token — declares it, and
it lives in the same file as `UMWELT_KEY_<APP>_<FIELD>` (`UMWELT_KEY_SLACK_TOKEN`)
or in the desktop's Settings › Apps.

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
node src/cli.ts --help      # list, render, budget, trace, replay, …
```

**Inside pi** — the same world, pi's loop:

```sh
pi -e pi/umwelt.ts          # interactive
pi -p -e pi/umwelt.ts "the task" < /dev/null   # headless
```

**A benchmark** — a three-way comparison on one Terminal-Bench task, after
the one-time fetch of the offline bundles described in
[`bench/terminal_bench/README.md`](bench/terminal_bench/README.md):

```sh
cd bench/terminal_bench
python bench.py -t fix-git --agents blit,pi-umwelt,claude-code --trials 1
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
              read / write / edit / sh / chat_post / tasks_add  ──────────┘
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
3. **Apply.** Each call is one verb of an app, offered as a tool named for
   it — `read`, `sh`, `tasks_add` — or a window control. `read` is the
   editor's and puts the file in an editor window; `sh` is the terminal's
   and gives the command a window of its own; `grep` is the files app's and
   opens a window of matches; `chat_post` is the chat's and is how the agent
   speaks. An app installed into a session, Slack today, is driven through
   one more tool, `app(app, input)`, and listed on the screen rather than in
   the prompt. The screen is redrawn. A turn with no calls is the end of the
   turn, and the only end there is.

The agent's memory — notes, plan, journal — is locked into the screen. What it
learned is written down at the moment a window closes, because afterwards it
is no longer looking at it and has no other memory of it.

## Runtimes

Two kinds. **blit** is the app: a desktop with its own loop inside, owning
every part of a turn — the reference, and the ceiling the others are measured
against. Everything else is **umwelt inside an existing harness**: the same
world, the same screen, with the host's loop and the host's front end. One
exists so far:

| | loop | front end | what it owns |
| --- | --- | --- | --- |
| **blit** | its own | its desktop | everything |
| **pi-umwelt** | pi's | pi's | what the model sees; pi keeps the transcript, the retries and the session file |
| umwelt in dsh | dsh's | dsh's | planned |
| umwelt in Claude Code | Claude Code's | Claude Code's | planned |

They honour one contract, so one benchmark measures both. A bench sets a few
environment variables and reads two files:

```
UMWELT_RESULT_FILE   where to leave the run's summary — steps, tokens, cache, cost, outcome
UMWELT_TRACE_DIR     where to leave the trajectory — every screen, response and action
UMWELT_TRACE_GIT     `1` to also commit the trajectory once per step, for `git diff` between screens
UMWELT_APPS          which apps the run gets — the bench's own set: the local ones, no board
```

A runtime that takes its steps through core's `beginStep` and `finishStep`
leaves the trajectory without writing it itself. The summary is one call when
the run ends, `writeResult(summarize(ws, outcome, steps))`, which writes the
file and prints a `UMWELT_RESULT` line on stdout, so a log tells a run that
stopped from one that was stopped. Adding a runtime is a subclass of
`UmweltAgent` in `bench/terminal_bench/umwelt_agent.py` that says what to
install beside the workspace and what command line to type.

## Status

Experimental, and honest about it. The design has been measured on one
benchmark and a few models, the numbers are in [`blit/README.md`](blit/README.md)
with their caveats, and the interfaces will change. What is stable is the
claim; what is being worked out is how much of the world umwelt can construct
inside a harness it does not own. dsh and Claude Code are the next two
answers to that question.

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for setup, the commit convention and
where things go. Agents changing this code read [`AGENTS.md`](AGENTS.md).

## License

[Apache License 2.0](LICENSE).
