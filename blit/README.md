# blit

An agent whose context is not a message list but a **set of app windows**.

## Idea

Every mainstream harness keeps a growing transcript: user turn, assistant turn,
tool call, tool result, forever. Everything that ever happened is still in the
prompt, in the order it happened, and the only tools for shaping it are
truncation and compaction.

`blit` replaces that transcript with a workspace, borrowed from a scrollable
tiling window manager (PaperWM / niri): an unbounded **sequence** of windows,
each owned by an app, with a screen that shows as many of them as fit.

```text
    ↑ earlier         ┌──── in the context ────┐          later ↓
      w1  w2          │  w3    w4    w5        │       w6  w7
                      └ packed until the screen┘
                        token budget is spent
                                                         [journal]  ← always last
```

Each turn is a **single-shot completion**: render the visible windows to text,
infer once, apply the resulting actions to the workspace, throw the messages
away. There is no history at all. What survives a step is what is *in a window*:
the tabs an editor holds open, the directory a file manager is sitting in, the
conversation in the chat window.

Three things follow:

- **The prompt cannot grow with time**, only with what the windows are allowed
  to spend. Context length is a budget, not a consequence.
- **Forgetting is a first-class, reversible action.** A window that falls off the
  screen leaves the context while keeping its state; scrolling back restores it.
  Compare with compaction, which is lossy and permanent.
- **The agent owns its own budget.** `resize` and `screen_budget` are the dials.

### The unit is tokens, not rows and columns

The first version modelled a window as `rows × cols` and clipped lines at the
right edge. That was wrong, and wrong in an instructive way: **a context is
one-dimensional**. There is no screen, so there is no width to clip against and
no physical edge to justify losing text — and "20 rows" is a meaningless budget
when one row of prose and one row of code differ by an order of magnitude.

So a window declares a **token budget**, its content is filled from its anchor
until that budget is spent, and nothing is ever clipped or wrapped. The same
rule applies to structure *inside* a window: an editor's peek at a background
tab is a token allowance, not a line count. The window-manager *logic* is
borrowed; the geometry is not.

The side-by-side `columns` layout that came with the 2-D model is gone. It cost
3× the tokens of the sequential rendering for identical content, and it was
pretending to a dimension that does not exist.

## Install

```sh
cd blit
npm install
npm link          # optional: puts `blit` on your PATH
cd ..
```

Sources run on Node's built-in TypeScript stripping — no build step. Requires
Node ≥ 24. `npm run check` typechecks. Without `npm link`, write
`node blit/src/cli.ts` wherever this README says `blit`.

Sessions live under `~/.blit/projects/<project path>/`, one directory each —
nothing to add to `.gitignore`, nothing to leak in a commit, and it still works
in a directory you cannot write to. `BLIT_HOME` moves the lot.

Providers, models and auth come from [pi](https://github.com/earendil-works/pi)
(`@earendil-works/pi-ai`); see [what comes from pi](#what-comes-from-pi).
API keys are read from the environment, the nearest `.env`, or `~/.blit/.env`.

## Usage

From the outside it is a conversation. Nothing about windows, steps or tokens is
exposed, because a person testing the agent should not have to care:

```sh
cd ./project
blit
```

Every invocation starts a **new session**; `-c` carries on the last one here and
`--resume [id]` picks. The provider is whichever has a key and the model is its
best, so there is nothing to pass.

```text
0812-0533-af35 · anthropic/claude-opus-5 · /…/project

▌ rename fmt_row to format_row everywhere, docs included
⠹ grep pattern=fmt_row

  Done — fmt_row is now format_row in store.py, report.py, and README.md.

› which files did you touch?

  Three files: store.py (the def), report.py (import + call), and README.md.
```

One typed line is a message posted into the agent's `chat` window plus a run of
steps until it yields; `chat_send` comes back as the reply, rendered as markdown.
`--verbose` shows the actions underneath, and `/screen` prints the raw context.

Two bugs in this front end were invisible to every piped test and obvious the
moment it ran in a real terminal (via `tmux`, driving an actual PTY):

- **nothing the user typed appeared.** Switching the input to line events had
  dropped readline's `output` stream, so it stopped echoing. The prompt was
  still drawn by hand, so scripted runs looked perfect and a person would have
  been typing blind.
- **every double-width character wrapped short**, because the hand-rolled
  wrapper measured lines with `String.length`. Anyone testing in Chinese would
  have seen ragged output on every reply.

Neither is subtle; both needed a terminal rather than a pipe to see at all.

The workspace is still there when you want it:

```sh
blit render mytask       # the exact prompt body, and its token count
blit windows mytask      # the sequence: budgets, what is on screen
blit budget mytask       # what every window costs, on screen and off
blit trace mytask --open # the trajectory, as an animated window manager
blit wm mytask resize '{"window":"w3","tokens":1200}'
```

For offline work there is the `faux` provider: apps run for real, the model's
turns come from a queue (`blit script`).

## What the model sees

```text
WORKSPACE · workdir /…/basket

─── w1 chat · #1 · user · ln 1-3/3 · ~34/350 tok · pinned ───
[chat opened]
user: main.py does not follow SPEC.md. Find every way the code disagrees with it and fix them.

─── w2 files · #2 · basket · 3 entries · ln 1-4/4 · ~41/300 tok ───
basket/ · 0 dir, 3 file(s)
  ../
▸ data.py                      906 B
  main.py                      374 B
  SPEC.md                      479 B

─── w4 editor · #3 · data.py · 2 tabs · ln 1-35/35 · ~263/900 tok · FOCUS ───
SPEC.md(16) [data.py]
┄ SPEC.md ln 1-14/16 (+2 more) ┄
┄ - a line's total is its quantity multiplied by its unit price
┄ - the report lists the lines from the most expensive line total to the least
 17│def line_total(quantity, unit_price):
 19│    return quantity + unit_price

─── screen · step 4 · 4 window(s) · ~1950/3000 tok budgeted · showing #1-#3 of 3 ───
(windows above are ordered least-recently-changed first; `#N` is their place in the sequence)

─── w3 journal · what I have done · 6 ops · ~96/450 tok · docked ───
── 6 operations · all in view (s1.0…s2.4) ──
s1.0    think Reading the spec first.
s1.1    files_select(name=SPEC.md) → selected SPEC.md
s1.2    files_open() → opened SPEC.md (16 lines) in a new tab (w4)
s2.1    files_select(name=data.py) → selected data.py
s2.3    editor_replace(old=quantity + unit_price new=quantity * unit_price) → replaced 1 occurrence(s)
s2.4    chat_send(text=Fixed the multiplication bug …) → sent to the user (40 chars)
```

Every marker names the action that reaches it — `⋮ N line(s) above` means
`scroll_window`, a small `~x/y tok` means `resize` — so nothing is silently
lost.

## Apps

An app decides three things, and the window manager decides none of them: what
its window looks like inside, what tools it contributes, and what they do.

| app | what it is |
| --- | --- |
| `files` | a file manager with a selection cursor (`▸`); opening a file sends it to the editor |
| `editor` | a multi-tab editor; background tabs peek under the tab bar |
| `chat` | the conversation with the user; pinned, so the task is always on screen |
| `journal` | every action it has taken, one elided line each, searchable; docked, unclosable |
| `shell` | bash with its own cwd and scrollback |
| `notes`, `web` | a scratchpad; a text-only browser |

`--apps` picks which of them a workspace may open; the default is
`chat,files,editor,journal`. This is an experimental control, not a
convenience — leave `shell` in and a capable model will `cat` and patch its way
around the window system without ever opening an editor, which makes "does the
window get used" unanswerable.

### App tools carry no object

There is no `path` on `editor_replace` and no `name` on `files_delete`. They act
on whatever the interface says is current — the tab in `[brackets]`, the entry
marked `▸`. The addressing that a normal `edit_file(path, old, new)` states out
loud has been moved into the UI.

That is the experiment. A conventional tool call cannot be aimed wrongly without
the model saying the wrong path out loud; this one can. In practice the aiming
works: across every run, `files_select` → `files_open` hit the right file first
try, and `editor_replace` landed on the right tab.

### In-window layout is the app's problem

The WM hands a window a token budget. How an app spends it is its own design
question, and **it should not be answered by copying a human GUI**. An agent has
no eyes to focus, so the human habit of hiding whatever you are not looking at
is a bad default.

Apps get a `chrome` hook: fixed lines under the title bar that never scroll and
spend the budget like any other line. The editor's tab bar lives there, and so
does a peek at every *background* tab, showing wherever that tab was last left
(aim it with `editor_goto`, then switch away).

Rendering only the current tab was tried first and failed inside a single run:
asked to check an implementation against a spec, the agent could see only one of
them and spent eighteen steps flipping between two tabs.

## Paint order

Windows are written into the prompt **least-recently-changed first**, not in
sequence order — each carries a digest of its last rendered block and the step it
last changed (damage tracking, as a compositor does). The stable part of the
screen then sits in a prefix that does not move, and the window just touched
lands at the tail. Every title bar carries `#N` so the sequence position
survives the reordering.

Everything volatile is pushed to where it does the least damage: the header is
only `workdir`, and the step counter, window count and off-screen lists live in
a status block *after* the windows. `blit step` reports what this buys
(`prefix reused from last turn: ~91 tok (18%)`), and `--order spatial` turns it
off for comparison.

One lesson is worth stating on its own: **a global counter inside a per-window
line couples every window**. Title bars first read `col N/M`; that `M` meant one
`open` repainted the entire screen and reuse sat at 6%.

## Tests

The screen is deterministic text, so the apps can be tested the way a browser UI
is tested through the DOM — dispatch a real tool call, then assert on what
`renderWorkspace` produced.

```sh
cd blit && npm test        # node --test, no framework
```

Every assertion is about **rendered output**, never internal state. An action
that mutates a window without changing what the model sees has not happened, as
far as the agent is concerned, and nearly every bug this harness has produced
was that shape: an interface quietly doing something other than what it was
asked, with the screen never saying so. So the suite checks that an edit reaches
both the window and the disk, that a wrongly aimed edit leaves an `[error]` in
the window and the file untouched, that `editor_peek` rejects the parameter it
used to silently default, that a docked window refuses to close, and that the
journal reports its total rather than only what fits.

## Tasks

[`tasks/`](tasks/) holds five typical agentic tasks with machine checks — the
verdict comes from running the program, running the acceptance test, grepping
the files, or checking that the answer actually reached the user, never from
what the agent claims. Every check was validated against both a hand-solved and
an untouched copy before use.

```sh
bash tasks/run.sh openrouter anthropic/claude-opus-5
```

claude-opus-5, no `shell`, 24-step cap:

| task | result | steps | navigate | change | $ |
| --- | --- | --- | --- | --- | --- |
| `build` — write a new file until a given test passes | PASS | 13 | 11 | 4 | 0.14 |
| `consistency` — align a version across four files | PASS | 9 | 11 | 5 | 0.08 |
| `lookup` — read-only; the answer must be said out loud | PASS | 4 | 3 | 2 | 0.03 |
| `rename` — rename a function across code and prose | PASS | 5 | 5 | 7 | 0.05 |
| `spec-fix` — two defects, two files, checked against a spec | PASS | 24 | **45** | 2 | 0.32 |

Four of them are brisk. `spec-fix` is pathological — 45 navigation actions to 2
real ones, and it exhausted its steps without calling `done`, though it did fix
both defects. That is a correction to an earlier conclusion drawn from
`spec-fix` alone: the navigation spiral is **specific to tasks that require
cross-referencing two documents**, not a general property of this design.

## Against a plain message list

[`bench/`](bench/) runs ten exercises from the [Aider polyglot
benchmark](https://github.com/Aider-AI/polyglot-benchmark) through this harness
and through a deliberately ordinary message-list agent — same model, same tasks,
so the only variable is the harness.

| | first try | after retry | steps | cost | peak prompt |
| --- | --- | --- | --- | --- | --- |
| baseline (message list) | 10/10 | 10/10 | 44 | $0.79 | 19.0k |
| blit | 9/10 | **10/10** | 76 | $1.44 | **6.9k** |

Correctness is equal, the prompt is a third smaller, and on the simplest
exercises blit is the faster one — three steps against four, because after
an edit the baseline reads the file back to see what it did while blit is
already being shown the region that changed.

It is still behind on steps and cost, and both numbers carry a caveat. Much of
the step gap is blit running the tests itself, which the baseline has no
shell to do. The cost gap is not prompt length but cache behaviour: blit
writes 2.4x as much cache, because its screen is small but changes every turn,
while a message list grows around a stable prefix. See
[bench/README.md](bench/README.md).

## Findings

Most of what this experiment produced is one design principle and its
corollaries. They emerged from watching the same failure four times.

> **Any step whose payoff is deferred, an agent will skip.**

Not because it is careless. It re-derives its intent from scratch every turn and
has no continuous self to feel "I will regret this later", so an action whose
benefit arrives next turn always loses to one that visibly advances the task now.

- **`editor_save` was skipped.** A model made the correct edit and never
  committed it; the file on disk was unchanged. Fixed by deleting the concept:
  **editing is saving**, and the dirty flag went with it. That single change
  turned the first fully correct run.
- **A `scratch` window with an append tool went unused** — once in 24 steps,
  then zero in 24 steps — even docked at the end of the context where it could
  not be closed. Note-taking is a deferred-payoff action; making the surface
  available is not enough. It was replaced by a `journal` the loop writes.
- **The agent closed its own memory.** In an earlier run it closed the `notes`
  and `journal` windows on step 2 to free up screen. It had been told windows
  cost tokens, and it judged correctly. Anything whose only job is retention
  must not compete for space: hence `dock`.

A second principle, from the other half of the failures:

> **An interface that quietly does something other than what it was asked will
> be asked again, identically, forever.**

- `refresh()` restored a tab's remembered scroll, so every editor tool silently
  undid the agent's last `scroll_window`. The window read as one that refuses to
  move, and the agent kept re-scrolling it.
- `editor_peek` capped a request without saying so: asked for 20, got 13, saw no
  acknowledgement, asked again.
- A renamed parameter defaulted instead of erroring, so `{"lines": 0}` — meaning
  *turn the peek off* — turned it on.

Each of these produced a livelock that looked like a reasoning failure and was
an interface failure. All now report the effective outcome or refuse outright.

And on the original question — does a context made of app windows get the model
to reach for the tools we want:

- **Discovery and implicit addressing work.** Five runs out of five opened the
  file manager, selected, and opened the right file with no prompting about how
  a file manager works. Edits landed on the correct tab without naming it.
- **Termination is the hard part.** In a message list, *reading is remembering*:
  a file you read is appended and stays. In a window, reading is a view change
  and nothing accumulates, so "have I seen enough to act?" never resolves on its
  own. The journal (what changed, and how many steps ago) plus an explicit
  `! nothing has changed in N steps` line are the current answer; only one task
  still triggers the spiral.

## Open questions

- **Does the idle warning actually help?** It only fires on `spec-fix`, so one
  sample. It is the first change aimed *directly* at the spiral rather than at
  making information easier to reach.
- **Prefix reuse is real but unclaimed.** Paint order does what it claims —
  measured reuse is 20-26% — but *reusable* is not *cached*: that needs a cache
  breakpoint at the prefix boundary, which is not implemented.
- **The journal is the main thing spoiling the prefix**, since it changes on
  every step that does anything.
- **Nobody has tuned the budgets.** Defaults were picked by eye.
- **Only one model has been measured properly.** kimi-k3 was tested on the older
  design, where it spent eleven of sixteen steps scrolling one window.

## What comes from pi

Two of pi's packages are used, for the parts that are not this experiment.

**`pi-tui`** renders the conversation: the markdown component for replies, and
`wrapTextWithAnsi`/`visibleWidth` for terminal width — which is the part that
actually mattered, since measuring a line with `String.length` mis-wraps every
double-width character. The rest of its component set (`TuiMainScreen`,
`Editor`, `Loader`, `ScrollView`) is a full component tree; the chat front end
is a plain readline loop and does not need one yet.

**`pi-ai`** does the model layer: provider catalogs
and auth (`builtinModels`, `checkAuth`), the wire protocols (`completeSimple`),
tool schemas (`Type`, `StringEnum`) and their validation (`validateToolCall`),
content flattening (`contentText`), JSON repair (`parseJsonWithRepair`), the
offline `faux` provider, and — added after a review of what was being
hand-rolled — **retry** (`retryAssistantCall`, which classifies which failures
are worth repeating and owns the backoff; there was none before) and **context
overflow detection** (`isContextOverflow`, so the one failure this design exists
to prevent is reported as itself rather than as a generic provider error).

Deliberately not used: `pi-agent-core`, which is an agent loop with state
management — the one thing this experiment exists to replace. Also not used:
`findEnvKeys`, which would replace a small local table of legacy env
var names, but is neither re-exported from the package root nor in the exports
map. pi's streaming (`streamSimple`, `EventStream`) is unused — the loop is one
inference per step, so streaming would only improve the chat display.

## Layout

```text
src/
  cli.ts        # commands; `chat` is the front door, the rest is instrumentation
  chat.ts       # the human side: a plain terminal conversation
  loop.ts       # the step: render -> one inference -> apply actions
  workspace.ts  # the sequence, the screen budget, window state, persistence
  render.ts     # workspace -> prompt text, paint order, damage, token accounting
  actions.ts    # window-manager tools, app-tool dispatch, UI-implicit addressing
  prompt.ts     # the system prompt (app catalog generated from the registry)
  trajectory.ts # per-step frames: geometry + content + damage + cost
  trace.ts      # frames -> a self-contained animated HTML window manager
  models.ts     # pi model resolution + the offline `faux` provider
  apps/         # files, editor, chat, journal, shell, notes, web
tasks/          # five agentic tasks with machine checks, and a runner
```

State lives in `~/.blit/projects/<project>/<session>/`: `workspace.json` (the whole workspace,
diffable and hand-editable), `frames.jsonl` (the trajectory `trace` replays),
`usage.jsonl`, and `last-prompt.txt`.
