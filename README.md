# Bottega

**An agent harness where the context is a screen of app windows, not a transcript.**

A *bottega* was a Renaissance master's workshop, where master and apprentices
worked on the same piece. This is that, for you and your agents: a workshop of
apps that both of you can see and both of you can use.

[![ci](https://github.com/botiverse/umwelt/actions/workflows/ci.yml/badge.svg)](https://github.com/botiverse/umwelt/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

The agent's world is the state of its apps: the files it has open, the
commands it has run, the conversation, its notes, its plan, its journal. On
every turn the model is shown one screen — a window onto each of those,
rendered fresh against a token budget — and nothing else. There is no
transcript to grow, truncate or compact. The screen is a projection of the
world; the world is never the screen.

![the bottega desktop: a conversation on the left, the agent's windows on the right, in the order they are painted into the prompt](docs/desktop.png)

> **This is an agent that runs shell commands and edits files on your
> machine, as you, without asking.** Run it in a container or a disposable
> checkout, give it a key with a spending limit, and read
> [`SECURITY.md`](SECURITY.md) before pointing it at anything you care about.

## Why

Every mainstream harness keeps a message list: user, assistant, tool call,
tool result, forever. The prompt grows with time, and the only tools for
shaping it are truncation and summaries. bottega separates what the list
conflates. **State** lives in apps. **Context** is drawn from that state each
turn, sized in tokens. So:

- **Context is a budget, not a consequence.** Step 400 costs what step 4
  costs. A file read ten times is one window, showing the file as it is now.
- **Nothing is summarized.** Under pressure a window shows less of itself,
  then stands down to one line naming what is behind it; the state is intact.
- **Speaking is an action.** Text the model writes outside a tool call goes
  nowhere. It talks by posting into the chat window, and a turn ends when it
  calls nothing, or calls `wait`.
- **The person sees the same screen.** The desktop draws the agent's windows
  as cards, in the order the model reads them, with the cost of each.

## Try it

Node 24 or later and pnpm 11 (`corepack enable` picks the pinned version).

```sh
git clone https://github.com/botiverse/umwelt.git && cd umwelt
pnpm install                 # links the packages, applies patches/, installs the hooks
pnpm --filter bottega start     # the desktop: open a folder, talk to an agent about it
```

A key goes in `~/.bottega/.env` or the environment; the desktop's Settings
writes it for you. Any one of `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`,
`OPENAI_API_KEY`, `GEMINI_API_KEY` is enough, and an endpoint of your own
can be added in Settings.

Headless, one task in one working directory, until the agent stops:

```sh
node bottega/src/cli.ts solve --provider openrouter --model anthropic/claude-sonnet-4.5 \
  --workdir ~/some/project -- "make the failing test pass, then tell me what was wrong"
```

The same world inside [pi](https://github.com/earendil-works/pi-mono)'s
loop and terminal: `pi -e hosts/pi/bottega.ts`.

## How a turn works

```
     ┌───────────────────────── the screen, one user message ─────────────────────────┐
     │ files  project/  3 entries       editor  SPEC.md  ln 1-7/7     terminal  $ pytest │
     │ notes  (what you learned)        tasks  (the plan)             journal  s1.1 …   │
     │ chat   user: make the tests pass                               turn   user: …    │
     └────────────────────────────────────────────────────────────────────────────────┘
                     │                                                    ▲
                     ▼  one completion                                    │  windows change
              read / write / edit / sh / chat_post / tasks_add  ──────────┘
```

1. **Render.** Every window is painted into one text screen, least recently
   changed first, so the part that did not change is the same bytes as last
   turn and the provider's cache reuses it.
2. **Infer.** The model gets the system prompt, the screen and the tools.
3. **Apply.** Each call is a verb of an app — `read` is the editor's, `sh`
   the terminal's, `chat_post` the chat's — and its result lands in the
   window it belongs in. The screen is redrawn.

The agent's memory (notes, plan, journal) is locked into the screen: it
cannot close them, so it writes down what it learned before it closes the
window it learned it from.

## What is here

| | |
| --- | --- |
| [`core/`](core/) | The world: windows, the render, the app contract, the two halves of a step. Knows no model and no app. |
| [`framework/`](framework/) | What turns a declaration into an app and a package into an installed one: a program or an MCP server from a manifest, `install`, and `host` — the home, the settings and the set of apps every host shares. |
| [`apps/`](apps/) | The apps that ship: files, editor, terminal, chat, notes, tasks, journal, board, Slack as code; git, GitHub, Linear, Notion and more as one `agent-app.json` each. |
| [`examples/`](examples/) | An app somebody else might have written: [`handoff`](examples/handoff). |
| [`spec/`](spec/) | The [Agent App specification](spec/agent-app.md): what a package is, what `agent-app.json` holds, how one is published and installed. |
| [`bottega/`](bottega/) | The reference runtime: an Electron desktop with its own loop, and a headless command line. |
| [`hosts/`](hosts/) | Hosts that borrow another program's loop: [`pi`](hosts/pi/), the same world as an extension. |
| [`ui/`](ui/) | The components a window is drawn with for a person. |
| [`bench/`](bench/) | Terminal-Bench 2.0 next to Claude Code and pi, and the smaller benchmarks the design was tuned on. |
| [`docs/`](docs/) | [How the code is divided](docs/architecture.md), and the [design notes](docs/design.md) with the measurements behind each decision. |

## Status

Experimental. On Terminal-Bench 2.0 with claude-opus-5, bottega solves within a
few trials of Claude Code and pi on the same tasks, with a screen a third the
size of a transcript; the cost story is in [`bench/`](bench/) with its
caveats. Interfaces will change before 1.0. What is stable is the claim.

Contributions: [`CONTRIBUTING.md`](CONTRIBUTING.md). Agents changing this
code read [`AGENTS.md`](AGENTS.md). Licensed under
[Apache 2.0](LICENSE).
