# blit

An agent whose context is not a message list but a **set of app windows**.

## What this is

blit is the runtime that owns every part of a turn: its own loop, its own
desktop, its own settings. The idea it runs on — the context as a projection
of app state rather than a transcript — is in the root
[`README.md`](../README.md). This file is the design record: what was tried,
what was measured, and why things are the way they are.

```text
  ┌ w6 editor · solver.py ─────────┐   one file, one window
  ┌ w7 terminal · $ pytest -q ─────┐   one command, one window
  ┌ w8 files · grep "connect" ─────┐   one search, one window
  ┌ w3 notes ─┐ ┌ w4 tasks ─┐ ┌ w5 journal ─┐   locked: the agent's memory
  ─── screen · step 14 · ~9k/219k tok ───
```

Each turn is a **single-shot completion**: render the visible windows to text,
infer once, apply the resulting actions to the workspace, throw the messages
away. There is no history at all. What survives a step is what is *in a window*:
the files it has open, the output of the command it ran, the conversation, the
notes it took.

### What a context setting buys

`--context 32000` asks the request to cost about 32,000 tokens, and that is all
it means. What is left for windows is that minus the fixed parts — the system
prompt and every tool schema, 7,282 tokens between them for the default apps
(3,051 prompt and 4,231 schemas, measured 2026-09-09; held under an 8,000
ceiling by `src/overhead.test.ts`, which prints who is spending when it is
breached) — so a 32k session gets a screen of 24,718.

It used to get about 18k. A quarter of the context was held back for the model's
reply, and in a design with no transcript that is space kept against an
accumulation that cannot happen: the reply is thrown away at the end of the turn
and never enters another prompt. What the answer really costs is room inside the
*model's* window, which is subtracted from the model's window, where it belongs —
the screen is the smaller of the two bounds, and the second one binds when the
policy approaches what the model can actually hold.

The old rule also fell hardest exactly where this experiment lives. It took
`min(32k, 25%)`, which is a quarter of a small context and an eighth of a large
one, so the setting most worth studying — a deliberately tight screen — paid the
most for a bound that was not binding. The reserve survives in one case: an
unknown model, where there is no window to clamp against.

### The unit is tokens, not rows and columns

The first version modelled a window as `rows × cols` and clipped lines at the
right edge. That was wrong, and wrong in an instructive way: **a context is
one-dimensional**. There is no screen, so there is no width to clip against and
no physical edge to justify losing text — and "20 rows" is a meaningless budget
when one row of prose and one row of code differ by an order of magnitude.

So a window declares a **token budget**, its content is filled from its anchor
until that budget is spent, and nothing is ever clipped or wrapped. The screen
budget is shared out the way water fills a row of vessels: each window is
offered its weighted share, whatever it cannot use goes back, and the surplus
runs round again until nothing is left to give or nobody wants more. A window
asking for 200 tokens takes 200, not a fifth of the screen. The window-manager
*logic* is borrowed; the geometry is not.

The side-by-side `columns` layout that came with the 2-D model is gone. It cost
3× the tokens of the sequential rendering for identical content, and it was
pretending to a dimension that does not exist.

## Install

```sh
pnpm install      # at the workspace root: links @umwelt/core into blit/
pnpm -r test      # every package's suite; `npm test` inside one runs its own
pnpm -r check     # typecheck
pnpm lint         # biome
```

Sources run on Node's built-in TypeScript stripping — no build step, except
the desktop's page, which esbuild bundles before `start`. Requires
Node ≥ 24 and pnpm: `@umwelt/core` is a `workspace:*` dependency, which `npm
install` cannot resolve and `npm link` breaks. Nothing is put on your `PATH`;
write `node blit/src/cli.ts` (or `npm run blit --` inside `blit/`) wherever this
README says `blit`.

The person's front end is the desktop, under [`desktop/`](desktop/README.md):
`pnpm --filter blit start` from the root, or `npm start` inside `blit/`. One
card per window, drawn as the app that owns it, in the order they are painted
into the prompt. It and the headless command share `src/`; the command is what
the bench and scripts drive.

Sessions live under `~/.blit/projects/<project path>/`, one directory each —
nothing to add to `.gitignore`, nothing to leak in a commit, and it still works
in a directory you cannot write to. `BLIT_HOME` moves the lot.
`BLIT_IDLE_TIMEOUT_MS` is how long a provider may stay silent mid-answer before
the step is given up (90 s by default). Requests go through the proxy the
environment names (`HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`), and the desktop,
which has no shell environment when launched from the Dock, asks the system
for its proxy instead — so a model reachable by `curl` is reachable by blit.

Providers, models and auth come from [pi](https://github.com/earendil-works/pi)
(`@earendil-works/pi-ai`); see [what comes from pi](#what-comes-from-pi). The
model list is asked of the services themselves rather than read out of a build —
see [the catalog is not a build artifact](#the-catalog-is-not-a-build-artifact).
API keys are read from the environment or from `~/.blit/.env`.

An endpoint pi has no entry for — your own proxy, a gateway, a box on the
network — goes in `~/.blit/settings.json` under `endpoints`, and is then a provider like any
other: `blit models` lists it, `--provider` takes it, and its key is read from
`UMWELT_KEY_<NAME>`:

```json
[{ "id": "my-proxy", "name": "My proxy",
   "api": "openai-completions",              // or anthropic-messages, openai-responses
   "baseUrl": "https://gateway.internal/v1", // Anthropic-compatible: no /v1
   "models": [{ "id": "gpt-4o", "context": 128000, "reasoning": false }] }]
```

The context window is yours to state because the screen is sized from it, and
nothing on the wire will tell blit what it is. The desktop writes this file from
a form, which is the easier way in; [desktop/README.md](desktop/README.md)
documents the form.

## Usage

From the outside it is a conversation. Nothing about windows, steps or tokens is
exposed, because a person testing the agent should not have to care. The
desktop opens a project and carries on its last session; sessions do not end
when a context fills — there is no compaction — so a project usually has one.

The command line is the headless half. It has no conversation in it: the
terminal front end that used to answer to a bare `blit` is gone, because three
front ends bought nothing over one, and the desktop is the one. What is left is
what the bench and scripts drive. `solve` is the command the bench runs — a
fresh workspace, the task posted into its chat window, and steps until the
agent yields:

```sh
blit solve --provider openrouter --model anthropic/claude-opus-5 --workdir . "make the tests pass"
```

The rest look at a workspace, or at what a run left behind. `blit --help`:

```text
blit — an agent whose context is a screen of windows, not a message list

  pnpm --filter blit start   the desktop: talk to an agent about a project
  blit <command>             the headless half, for the bench and for scripts

sessions and models
  list     sessions here, newest first
  delete   delete sessions here
  models   list the providers and models pi offers

running it in batch
  solve    one-shot: create a workspace, give it a task, run until it yields

looking inside
  render   print the exact prompt the model would see this turn
  windows  list the windows, in the order they are painted
  budget   what each window costs this turn, and what a message list would have cost
  wm       run any window-manager action by hand (focus, close, resize, ...)
  set      change a workspace's rendering knobs
  script   queue one scripted turn for the offline `faux` provider

what a run left behind
  trace    render the trajectory as an animated window manager (HTML)
  replay   re-run a recorded trajectory offline and diff it against the recording

run `blit <command> --help` for usage
```

For offline work there is the `faux` provider: apps run for real, the model's
turns come from a queue (`blit script`). A `solve` session is keyed by
`--workdir`, as every session is: one directory per project under the home,
so a task never finds the harness's state among its own files. The provider
and model come from the flags, then from `defaults` in `~/.blit/settings.json`,
then from whichever key the machine has. `--feature <name>` turns on one of the
switches in `core/src/features.ts` (`defaults.features` in the settings file
does the same for every new session; the desktop keeps them under *Advanced*).

## What the model sees

One turn of "basket.py does not follow SPEC.md", rendered in full with a
3,000-token screen — this is the entire prompt body, and there is nothing else
from earlier steps:

```text
WORKSPACE · workdir /tmp/rd

─── w1 chat · ln 1-2/2 · locked ───
── 2026-09-08 ──
[1] 13:30 user: basket.py does not follow SPEC.md — find every disagreement and fix it.

─── w2 files · rd/ · 2 entries · ln 1-2/2 ───
basket.py                      76 B
SPEC.md                        46 B

─── w7 editor · SPEC.md · ln 1-4/4 · 47 B ───
1│# spec
2│
3│A line total is quantity times price.
4│

─── w8 editor · basket.py · ln 1-7/7 · 77 B ───
1│ITEMS = [
2│    ("apple", 3, 1.25),
3│]
4│
5│def line_total(q, p):
6│    return q * p
7│

─── w9 terminal · $ python3 -c 'import basket; print(basket.line_total(3,1.25))' · exit 0 · ln 1-1/1 ───
3.75

─── w3 notes · what you have learned · empty · ln 1-1/1 · locked ───
(nothing noted yet — notes_add to keep one)

─── w4 tasks · plan · empty · ln 1-1/1 · locked ───
(nothing planned — tasks_add to start)

─── w5 journal · what you have done · 5 ops · ln 1-5/5 · locked ───
── 5 operations · s1.0…s2.2 ──
s1.0    think Reading the spec first.
s1.1    [agent (you)] read(path=SPEC.md) → read SPEC.md, 4/4 line(s) shown
s1.2    [agent (you)] read(path=basket.py) → read basket.py, 7/7 line(s) shown
s2.1    [agent (you)] edit(path=basket.py old=q + p new=q * p) → edited basket.py at line 6
s2.2    [agent (you)] sh(command=python3 -c 'import basket; pr…+31 chars) → exit 0, 1 line(s) of output

─── w6 board · Board · empty · ln 1-1/1 · locked ───
(nothing planned — board_add to start)

─── screen · step 2 · 9 window(s) · ~2700/3000 tok budgeted ───
(windows above are ordered least-recently-changed first, not by when they opened)
```

Every marker names the action that reaches it — `⋮ N line(s) above` means
`scroll_window`, a `~x/y tok` readout means `resize` — so nothing is silently
lost. The readouts only appear when a window is under pressure; on a screen with
budget to spare there is nothing to say about them.

## Apps

The agent's tools are the ordinary ones — `read`, `write`, `edit`, `ls`, `glob`,
`grep`, `sh`. What differs is where the result goes: **every action opens the
window its output belongs in**, and the window stays. Each of those actions
is a verb of an app — `read` of the editor, `grep` of files, `sh` of the
terminal — offered under the bare name the prompt teaches; every other verb
is a tool named `<app>_<verb>`, `tasks_add`, `chat_post`. So the agent's
picture of the machine is a set of apps, not a list of tools. Two files read are two
editor windows; the same file read twice is the same window, refreshed. The
agent never opens a window on purpose and never names an app.

| app | what it is |
| --- | --- |
| `editor` | one window per file read or changed, showing the file as it is now |
| `terminal` | one window per command: the line, its exit code, its output |
| `files` | one window per listing or search — `ls`, `glob` and `grep` each get their own |
| `chat` | the conversation with the user — the same app as `slack`, over a service with one conversation in it and no network under it; locked, painted last when a person is attached |
| `notes` | what it has learned, in its own words; locked, painted last |
| `tasks` | its plan for the session — the same app as `board`, over a list kept in its window; each item with an `acceptance` for how it is known done; locked, painted last |
| `journal` | every action taken, one elided line each, searchable; locked, painted last |
| `board` | a list of work the person and the agent both act on, kept with the project so every session in a directory shares it; locked |
| `slack` | a chat service — one window listing the channels, one per channel open, each a live view rather than a copy of a fetch; installable, driven through `app`; off by default, `--apps ...,slack` |

Notes, tasks, the journal, the board and the chat are the only copy of what
they hold, so they are **locked**: `close` refuses them and there is only ever
one of each. That is the whole of the claim. They are
painted like everything else, which matters more than it sounds — notes and a
plan are usually the *stillest* windows on a screen, and a rule that nailed them
to the end put them behind every window that moved, so they could never sit in
the prefix the cache keeps. Being painted last is a separate property,
`volatile`, and only the journal claims it: it grows every step whatever the
agent does.

Everything else is a view of something outside — the file, the output, the
directory — so closing it costs nothing but the tokens to look again.

`--apps` picks which of them a workspace may open, which is an experimental
control rather than a convenience: it is how "does this window get used" is
asked.

### A verb, and the two doors to it

An app declares `verbs` — a name, a description, a typed parameter schema —
and does all of them in one `act`. No app registers a tool; core decides how
each verb is reached, and there are two ways.

A **standard** app's verbs are tools of their own, `<app>_<verb>` with the
schema the verb declared, so a small model is never asked to compose a line
of text: `tasks_set(id="t1", status="done", note="ran in 40s")`. They are
listed under the app in the system prompt, and the prompt teaches seven by
the bare names every agent already knows — `read write edit ls glob grep sh`.

An **installable** app — `slack` — is reached through one tool that never
changes shape:

```text
app(app="slack", input="post #eng the deploy is green")
```

`sh` is the one door to every program on the machine and this is the one door to
an installed app, for the same reason: a fixed schema is what makes the thing
behind it *installable*. A tool set that grows when an app is added rewrites
the tool schemas and the system prompt, and every cached prefix sits behind
those — so an app that shipped tools of its own could not be added to a running
session. The line is parsed against the verb's own schema — required
parameters positional in declared order, the last taking the rest of
the line verbatim, optional ones `key=value` before it — and dispatched to
the same `act` a tool call reaches. Its catalog is a block at the top of the
screen, not the prompt:

```text
─── apps · 1 installed · `app(name, "verb …")` drives them ───
slack — the team's chat: public and private channels, and the threads under them. One window lists them, one per channel you open, each a live view rather than a copy of what you last fetched
  list — Fetch the channel list, or refresh it.
  open <channel> — Show a channel's recent messages in a window of its own.
  join <channel> — Become able to read and post in a channel the list marks `not joined`.
  post <channel> <text> — Say something in a channel.
  find <channel> <query> — Search a channel's history.
  thread <channel> <n> — Open the thread hanging off a message, in a window of its own.
  reply <channel> <n> <text> — Say something in the thread under a message.
  refresh — Re-read every channel and thread window that is open, and the list.
```

The `app` tool is only offered when an enabled app is installable, so a
workspace without one pays nothing for it. Enabling `slack` adds exactly one
tool schema and repaints one block of the screen.

The person's door is the same one. A panel on their screen calls the tool by
name — `board_add {text}` — and pi's `/act board add …` goes through the text
parser; either is applied as theirs and written into the journal as
`[user] board_add(…)` or `[user] app(app=board input=…)`.

### The conversation is a chat service with one conversation in it

`chat` is `channelsApp(localBackend)`. The same app as `slack`, over a backend
whose store is `conversation.jsonl` beside the session rather than somebody
else's API, so the two are one verb, `post`: `chat_post(text)` as a tool,
and `app(slack, "post #eng …")` as a line, because one app is standard and
the other installed. A real run used both in the same step, first try.

The point is not the code that saves, which is little. It is that **"somebody
said something to you" becomes one kind of event with one shape**, whether they
said it in the terminal, in the GUI, or in a channel — which is what an agent
living in more than one place has to have, and the thing step three needs.

A solo backend says `solo: true` and the app drops every place a channel would
have been named: `chat_post(text)`, no `list`, no channel window to open. Speaking
to the person is the most frequent thing the agent does all session, and a
channel name it has no choice about would be a tax on every turn plus a new way
to send a message nowhere. It also drops the catalog's second sentence, which
was describing a channel list to an app that has none.

Two things fell out of the move that are worth naming. The `Backend` contract
now returns **objects rather than argv** — a local store cannot produce a command
line without spawning a copy of the program it is inside — and nothing testable
was lost, because the seam the tests hold is `run`, one level down, so Slack's
argv and parsers are still covered. And `chat_send` is gone, so the four places
that asked "did it speak?" by comparing a tool name now ask one shared
predicate; four copies of a string comparison is how a rename silently stops a
benchmark counting anything.

### A window is a view of the service, not a log of a fetch

`slack` is the first app whose state is not the workspace's. Channels,
messages and names live in Slack; a window holds a *snapshot* and is re-derived
whenever a verb touches it. So opening `#eng` twice refreshes one window rather
than stacking two, and `post` reads the channel back instead of appending what
it sent — the service may have rewritten the text, and it certainly assigned the
id a reply will need.

`sh slack ...` would work and would be worse in a way worth naming: its output
lands in a terminal window that is a transcript of one fetch, stale the moment
it is written and duplicated by the next one. The projection costs one window
per channel, however many times it is read.

The service is reached through a **backend**: an adapter that turns each of four
questions into an argv and turns the answer back into `Channel` and `Message`.
Nothing above that line knows what Slack is, and nothing below it knows what a
window is, so a second service is a file of argv builders and JSON readers.

**One app per service, not one app with a switch.** `channelsApp(backend)` builds
an app and `slack` is what you get from handing it the Slack adapter; a future
`discord` is the same call with a different one, sharing every verb, every window
kind and every rendering rule. The adapter writes its own catalog clause, because
that is the one thing the two do not share — Slack has public and private
channels in a flat workspace, Discord has text channels inside categories inside
a server, and a "channel" there is not quite the same object. It was briefly one app called `channels` with
`BLIT_CHANNELS_BACKEND` choosing the service, which was wrong twice: it made a
second mechanism for something `--apps` already decides, and because the switch
was global it made "Slack and Discord at once" impossible to express. Two apps
say it by existing. It also put an indirection in front of the agent for nothing
— the window was titled `slack` while the app answering to it was `channels`.

The service is not the agent's choice either way. Which workspace, which account,
which service is a deployment fact, the way the working directory is, and an
agent able to re-point itself at another company's Slack mid-session has a
capability nobody meant to give it. `use <service>` existed for an afternoon, and
a real run spent a step on `use slack` before its first `list` — anything in the
catalog reads as something that has to be done.

Two things about the adapter are deliberate. It returns **argv and never a shell
string**, so a message containing a backtick or a quote is an argument and
cannot become syntax. And Slack's transport is `curl` against the Web API rather
than a wrapper CLI: "the Slack CLI" is not one program — the official `slack`
builds and deploys Slack *apps* and cannot read a channel, and the community
wrappers disagree about argv, flags and output. What none of them disagree about
is `conversations.list`, `conversations.history`, `chat.postMessage` and
`conversations.replies` underneath. The parsers are written against the stable
half; retargeting at a wrapper you already have is four argv builders in
`apps/slack/api.ts`. The bot token is the app's one setting, declared in its
`config` schema and read as `ctx.config.token` at call time — never written
into the workspace, never read from the environment by the app itself. The
runtime keeps it: the desktop's Settings › Apps, or `UMWELT_KEY_SLACK_TOKEN`
in `~/.blit/.env`. One Slack per machine; a chat that enables the app before
the token is set is refused with what it needs.

Scopes: `channels:read` `channels:history` `chat:write` `users:read`
`channels:join`, and — for private channels — `groups:read` `groups:history`.

It also answers a question that has no good answer otherwise. Once something
polls for incoming messages, *which session receives one?* "Whichever is in
front" is a GUI notion the CLI does not have, and "whichever has the channel
open" delivers to both when two do. Routing by identity is a choice somebody
made on purpose, written down where the session's other choices are.

### The token is the permission model, and the list says so

A bot reads only the channels it has been invited to, and `conversations.list`
answers *both* questions at once: here are the channels, and here is whether you
may read them. So the directory marks the ones it cannot (`#design · not
joined`) rather than letting the agent discover it one refused call at a time,
and `join` lifts it where Slack allows an identity to lift it itself — a public
channel, yes; a private one has to invite you.

That friction is the feature. A bot's reach is exactly the set of channels
somebody put it in, which is visible to everyone in them and revocable by
anyone. A user token has no such granularity: it sees whatever the person sees,
and nothing in Slack distinguishes what the agent read from what the person did.

### One identity per app, not one app wearing names

`chat.postMessage` takes a `username` and an `icon_url`, and this adapter passed
them for an afternoon. It worked — with `chat:write.customize`, and silently
without it, which is its own story below — and it was the wrong shape. A name
put on a message is only a label: click it and Slack shows the *app*, because
there is one app and it has one profile. Two identities that differ only in a
label are a worse version of two apps, and two apps is a thing Slack will give
you. So the identity is the app's, one app per agent, and the override is gone
along with the scope it needed.

What the episode left behind is the rule it exposed. Slack accepted the custom
name from a token without the scope for it, **dropped it, and still answered
`ok`** — so the adapter had to read the answer rather than trust it. Reading the
answer turned out to be hiding something much worse: `chat.postMessage` reports
a *refusal* the same way, `{"ok": false}` with a 200 beside it, and the response
used to be discarded, so a post to a channel the token could not write to was
reported to the agent as sent. It believed it had spoken and waited for a reply.
That check stays; the costume it was checking is gone.

The same fact decides where a window may come from: **a window is a consequence
of a successful read**. `open` fetches before it opens anything, because the
first version opened the window and then filled it, and a channel the token
could not read left an empty window titled with it saying "(not read yet)"
forever — paid for every turn, standing for something that would never arrive.

### A turn ends when the agent stops calling things

There is one ending: **a step that calls nothing.** It is how the agent says it
is waiting, and there is no other way to say it.

Speaking used to be a second ending. Saying something handed the floor back, on the
argument that saying something to someone is waiting for their answer — true of
a conversation, and false here: the chat is an app the agent works in, like the
editor and the terminal, and using an app is not leaving. The cost was silence.
An agent that has to save everything it has to say for the end works for two
minutes and then reports; one that can say what it is doing while it does it is
the same agent with the talking unblocked, and it can say several things in one
turn.

Input was already asynchronous — a line typed mid-work is posted into the `chat`
window and read at the next step. Only the output was blocking. Removing that
also removed a code path: an app can no longer end a turn, and the loop no longer
asks whether one did.

### The window is the state, the tool call is not

A conventional harness answers "what is in solver.py?" with the transcript of
the `read` that returned it — a snapshot of a file that has since been edited
four times, kept forever alongside the four edits. Here the same question is
answered by the window, which shows the file *now*. Editing a file changes its
window; the edit is not also a separate thing in the context.

That is what makes re-reading cheap and repetition harmless. The failure mode of
a message list — the model re-reads a file because it no longer trusts the
version 40K tokens up — cannot arise, because there is only ever one version.

### In-window layout is the app's problem

The WM hands a window a token budget. How an app spends it is its own design
question, and **it should not be answered by copying a human GUI**. An agent has
no eyes to focus, so the human habit of hiding whatever you are not looking at
is a bad default.

Apps get a `chrome` hook: fixed lines under the title bar that never scroll and
spend the budget like any other line. Under pressure a window shows less of
itself, and past a floor it stands down to a single line naming what is behind
it and how to get it back — `min-content` and `visibility: collapse`, which
flexbox has and this layout did not. Shrinking alone is the wrong move: six
files at a sixth of a budget each is six slivers, none readable, at full price.

## Paint order

Windows are written into the prompt **least-recently-changed first**, not in
creation order — each carries a digest of its last rendered block and the step it
last changed (damage tracking, as a compositor does). The stable part of the
screen then sits in a prefix that does not move, and the window just touched
lands at the tail.

Everything volatile is pushed to where it does the least damage: the header is
only `workdir`, and the step counter and window count live in a status line
*after* the windows. `--order spatial` turns the reordering off for comparison.

Least-recently-changed is a *guess*: that what has been still will stay still.
It is right about a file — one read ten steps ago and untouched is probably
finished with — and wrong about anything the agent writes when it feels like it,
because the guess promotes such a window to the front exactly as it comes due to
change. `volatile` is the override, and which windows deserve it is a question
with a measurable answer rather than an obvious one.

The measurement is free: re-ordering is a permutation of screens that are
already recorded, so `../bench/terminal_bench/order_sim.py` replays 1,134 turns of
real runs under each candidate and reports the prefix each would have kept.

| painted last | mean prefix kept |
| --- | --- |
| nothing — pure least-recently-changed | 20.9% |
| the journal | 48.8% |
| **the journal, notes and the plan** | **53.9%** |
| ...and the conversation | 46.4% |
| ...and the terminal | 22.5% |
| no flag: each window ranked by its own measured change rate | 50.1% |

**The last place is not free real estate.** A window at the end is re-written
whenever anything ahead of it changes, so it belongs there only if it was going
to be re-written anyway — the terminal is 55% of a typical screen and written
once per command, and putting it last costs 26 points. Measuring per-window
change rates and sorting by *that* — no flag at all — lands in between, because
re-ranking a window breaks the prefix exactly as changing it does.

The conversation is the interesting one, and the first version of that table got
it wrong: those runs are benchmark runs, where a task is handed over once and
nobody speaks again, so the chat window is nearly static *by construction*. Put
the person's half back — the same recorded screens, with a message injected
every K steps — and the answer inverts:

| a person speaks | leaving chat in the order | painting chat last |
| --- | --- | --- |
| never (a benchmark run) | **54.9%** | 47.4% |
| every 8 steps | **47.8%** | 46.9% |
| every 4 steps | 42.9% | **46.3%** |
| every 2 steps | 34.9% | **44.5%** |

The crossover is around one message every six steps, and a real conversation is
well inside that. So `volatile` on the chat is not a flag but a fact about the
session — `"interactive"`, set when a front end attaches a person to it — and
both answers are right for the session they describe.

This only pays if the cache breakpoints follow: reuse is worth nothing unless a
`cache_control` mark sits at the boundary between the part that held still and
the part that moved. The loop computes two per turn — one at the longest prefix
shared with the previous render, one just behind the tail — which is what took
reuse from 38% to 73%.

One lesson is worth stating on its own: **a global counter inside a per-window
line couples every window**. Title bars first read `col N/M`; that `M` meant one
`open` repainted the entire screen and reuse sat at 6%.

## Tests

The screen is deterministic text, so the apps can be tested the way a browser UI
is tested through the DOM — dispatch a real tool call, then assert on what
`renderWorkspace` produced.

```sh
pnpm -r test               # node --test, no framework: 221 across the packages, 60 of them here
```

Every assertion is about **rendered output**, never internal state. An action
that mutates a window without changing what the model sees has not happened, as
far as the agent is concerned, and nearly every bug this harness has produced
was that shape: an interface quietly doing something other than what it was
asked, with the screen never saying so. So the suite checks that an edit reaches
both the window and the disk, that a wrongly aimed edit leaves an `[error]` in
the window and the file untouched, that a locked window refuses to close, that a
search opens its own window instead of overwriting the live one, and that the
journal reports its total rather than only what fits.

## Tasks

[`../bench/tasks/`](../bench/tasks/) holds five typical agentic tasks with machine checks — the
verdict comes from running the program, running the acceptance test, grepping
the files, or checking that the answer actually reached the user, never from
what the agent claims. Every check was validated against both a hand-solved and
an untouched copy before use.

```sh
bash ../bench/tasks/run.sh openrouter anthropic/claude-opus-5
```

claude-opus-5 with a 24-step cap, measured on the earlier design where the agent
drove the apps by navigation (`files_select`, `editor_peek`) rather than by
naming what it wanted:

| task | result | steps | navigate | change | $ |
| --- | --- | --- | --- | --- | --- |
| `build` — write a new file until a given test passes | PASS | 13 | 11 | 4 | 0.14 |
| `consistency` — align a version across four files | PASS | 9 | 11 | 5 | 0.08 |
| `lookup` — read-only; the answer must be said out loud | PASS | 4 | 3 | 2 | 0.03 |
| `rename` — rename a function across code and prose | PASS | 5 | 5 | 7 | 0.05 |
| `spec-fix` — two defects, two files, checked against a spec | PASS | 24 | **45** | 2 | 0.32 |

Four of them are brisk. `spec-fix` is pathological — 45 navigation actions to 2
real ones, and it exhausted its steps rather than stopping, though it did fix
both defects. That is a correction to an earlier conclusion drawn from
`spec-fix` alone: the navigation spiral is **specific to tasks that require
cross-referencing two documents**, not a general property of this design.

## Against other harnesses

[Terminal-Bench 2.0](https://www.tbench.ai) exists to compare *harnesses*: the
tasks, containers and grading are fixed and the agent is pluggable, so Claude
Code and pi can be run beside this one on the same model
(`anthropic/claude-opus-5`) and the same 23 tasks, three trials each.

| | solved | cost | cache reuse |
| --- | --- | --- | --- |
| claude-code | 51/69 | $87.17 | 96% |
| pi | 48/69 | **$4.79** | 59% |
| blit | 46/69 | $104.99 | 38% |

Correctness is within a few trials of both. Cost was not: the screen is a third
of the size of a transcript and still cost more, because a small prompt that
changes everywhere buys nothing from a KV cache, which is prefix-only.

Fixing that is what paint order and cache breakpoints are for, and it is
measurable on its own. Across the same tasks, per-step input cost fell from
**$0.0728 to $0.0321** — below claude-code's $0.0366 — and cache reuse from 38%
to 73%, with cache *writes* per step down from 11,078 to 2,118 tokens. The
single largest cause was one misplaced breakpoint: the client library's
automatic one landed on the volatile tail, an entry written every request and
read zero times, which was 71% of the bill.

Details and the run-by-run table: [bench/terminal_bench](../bench/terminal_bench/).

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
  then zero in 24 steps — even locked into the context where it could not be
  closed. Note-taking is a deferred-payoff action; making the surface
  available is not enough. It was replaced by a `journal` the loop writes.
- **The agent closed its own memory.** In an earlier run it closed the `notes`
  and `journal` windows on step 2 to free up screen. It had been told windows
  cost tokens, and it judged correctly. Anything whose only job is retention
  must not compete for space: hence `locked`.

A second principle, from the other half of the failures:

> **An interface that quietly does something other than what it was asked will
> be asked again, identically, forever.**

These are from the design where the agent drove the apps directly; those tools
are gone and the rule is not.

- `refresh()` restored a tab's remembered scroll, so every editor tool silently
  undid the agent's last `scroll_window`. The window read as one that refuses to
  move, and the agent kept re-scrolling it.
- `editor_peek` capped a request without saying so: asked for 20, got 13, saw no
  acknowledgement, asked again.
- A renamed parameter defaulted instead of erroring, so `{"lines": 0}` — meaning
  *turn the peek off* — turned it on.

Each of these produced a livelock that looked like a reasoning failure and was
an interface failure. The rule that came out of them: report the effective
outcome, or refuse outright.

A third, from re-reading trajectories after the design settled:

> **A limit set for pressure that does not occur is a bug with no symptom.**

The screen budget is 219K and a typical screen spends 10K, so every cap written
for a crowded screen fires only against the agent. A slot count of five hid up
to eight windows on 59 screens while collapse never once triggered; a 1,200-token
ceiling on the journal cut the agent's own memory on 68 of 89 screens and
doubled the steps on two tasks. Both read as the model being forgetful. The caps
that survive are the ones that answer a pressure that exists — `maxContent` on
the journal, because a log grows whether or not the agent wants it to.

A fourth, which is the deferred-payoff principle pointed at the end of the work
rather than the middle of it:

> **An agent stops at the first stopping condition it can prove — including one
> it wrote itself.**

The `tasks` app asks for an `acceptance` when a task is planned: the check that
will decide it, written down before the work starts, so "have I finished?" is a
question the screen keeps asking. On `query-optimize` — make this SQL query as
fast as possible — the agent wrote:

    acceptance: output identical (byte-for-byte) to the original; runs faster

and then met it, spectacularly: 9m08s down to 1.35s, byte-identical output. It
marked the task done, closed its terminals and reported success in fourteen
actions. The grader compares against a hidden reference query and allows 5%; the
answer came in 13% slower, and failed.

The two runs that passed this task did one thing more: after a working version,
they wrote a *second* formulation, timed both, and kept the faster one. Nothing
told them to. Where the bar is invisible, the only strategy that wins is to keep
going until the improvements stop, and an acceptance that can be met is a reason
to stop before that.

That is the cost of the mechanism, and it is worth stating beside the benefit.
Writing the check down is what makes stopping a decision instead of a mood — and
it also fixes a bar that the agent chose for its own convenience, then displays
it, ticked, as evidence. Whether the tool's wording can push the bar toward what
was *asked for* rather than what is easy to prove is an A/B, not an opinion, and
it has not been run.

And on the original question — does a context made of app windows get the model
to reach for the tools we want:

- **Discovery works, and the addressing question answered itself.** Given app
  tools with no object — `files_select` then `files_open`, aimed by what the UI
  said was current — five runs out of five hit the right file first try. What
  ended that experiment was not a miss but the realisation that the agent should
  not be operating the window manager at all: `read` opens a window, and there is
  nothing to aim.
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
- **Can `acceptance` be worded so the bar comes from the task rather than from
  the agent?** The finding above says the mechanism can end a run early; whether
  the tool's own description can fix that is an A/B nobody has run.
- **Cache reuse is at 73% and claude-code is at 96%.** The remaining gap is
  structural: a transcript's prefix is immutable, a screen's merely tends not to
  move. Whether the last quarter is reachable without pinning windows in place
  is open.
- **Nobody has tuned the budgets.** Defaults were picked by eye, and the section
  above is about what happens when a guess is wrong in the tight direction.
- **Only one model has been measured properly.** kimi-k3 was tested on the older
  design, where it spent eleven of sixteen steps scrolling one window.

## The catalog is not a build artifact

pi generates its model list into its own `dist/` and ships it, so what blit can
reach used to be whatever its pinned version was built against. Measured the day
this was written: OpenRouter listed 417 models and the freshest pi knew 351.

That is not a display problem, because the catalog is a **gate**.
`resolveTarget` looks a workspace's model up in it and throws when it is
missing, so a model the service would happily serve could not be chosen at all —
which is how `qwen/qwen3.8-27b` was unusable while OpenRouter was serving it.

pi already had the mechanism and its OpenRouter provider simply did not use one:
a `Provider` may implement `refreshModels`, and `Models.refresh()` drives it with
the stored entry, an abort signal and a transactional publish. So `catalog.ts`
**decorates** rather than replaces. A `Provider` does not expose the `api` it was
built with, which makes rebuilding it impossible and forking pi's definition the
obvious alternative — and a fork would then have to track pi's auth and base URL
forever. A decorator needs neither: it answers `getModels()` with the built-in
list plus whatever the service last said, implements the hook pi was always
willing to call, and delegates everything else to the provider it wrapped.

The built-in entry wins for an id both know. It is curated, and it carries the
aliases pi invents (`~anthropic/claude-opus-latest`) that no service lists, so a
fetch buys reach and never a regression.

`blit models` refreshes, because asking what there is is the one moment worth a
round trip; `--stale` reads what is on disk. What was fetched is cached under
`~/.blit/catalog/`, so a second process knows what the first learned without
asking, and an `ETag` makes the check cheap when nothing has moved. A service
that cannot be reached degrades to what it last said **and prints why** — a list
quietly falling back to what it had looks exactly like a list that is right.

## What comes from pi

One of pi's packages is used, for the part that is not this experiment. (A
second, `pi-tui`, drew the terminal front end until that front end was retired
in favour of the desktop.)

**`pi-ai`** does the model layer: provider catalogs and auth
(`builtinModels`, `checkAuth`), the wire protocols (`streamSimple`), tool
schemas (`Type`, `StringEnum`) and their validation (`validateToolCall`), JSON
repair for the `faux` provider's scripted turns (`parseJsonWithRepair`),
**retry** (`retryAssistantCall`, which classifies which failures are worth
repeating and owns the backoff) and **context overflow detection**
(`isContextOverflow`, so the one failure this design exists to prevent is
reported as itself rather than as a generic provider error).

The call is streamed even though only the finished message is used, because
two things need the events: a watchdog that tells a working call from a dead
one by the gaps between them (`BLIT_IDLE_TIMEOUT_MS`), and the desktop's busy
line, which names the tool as soon as the provider does. A call that
resolves once, at the end, would give neither.

Deliberately not used: `pi-agent-core`, which is an agent loop with state
management — the one thing this experiment exists to replace.

## Layout

The world — windows, apps and their actions, the render, a step's two halves — is
the sibling package [`../core/`](../core/), imported as `@umwelt/core/…`. What
is here is the part that asks a model and the part that shows a person:

```text
src/
  cli.ts        # the headless commands: solve, and what a run left behind
  loop.ts       # the step: core's beginStep -> one streamed inference -> apply -> core's finishStep
  session.ts    # one live conversation as an event stream, which the desktop presents
  config.ts     # what a new session starts with: the choice, then settings.json, then the front end's own defaults; `--feature` names go through here
  runtime.ts    # blit's knobs on a workspace — endpoint, reasoning, retries — carried opaquely by core
  models.ts     # pi model resolution + the offline `faux` provider
  keys.ts       # the providers offered, and the key panel's view of the key file
  providers.ts  # endpoints of your own: settings.json endpoints -> pi providers
  catalog.ts    # the model list, asked of the services rather than read from a build
  settings.ts   # ~/.blit/settings.json: endpoints, services, what a new session starts with
  store.ts      # ~/.blit: the sessions, and the key file loaded into the environment
  replay.ts     # run a recorded trajectory back through the loop
  trace.ts      # frames -> a self-contained animated HTML window manager
desktop/        # the Electron front end: main/, renderer/, test/, build/
```

The benchmarks are the sibling [`../bench/`](../bench/): `terminal_bench/` for
the harness comparison, `polyglot/` for the earlier A/B, `tasks/` for five
agentic tasks with machine checks.

`../core/src/`:

```text
  workspace.ts  # windows, the screen budget (`screenBudget`), sessions on disk
  render.ts     # workspace -> prompt text, paint order, damage, token accounting; `renderFrame` draws a recorded step the same way
  layout.ts     # how the screen budget is shared among the windows
  step.ts       # beginStep / finishStep / applyCall, `splitAssistant`, `runEnded`
  context.ts    # how the screen reaches the model: `fresh` (one screen, cache marks) or `incremental` (the screen once, then what changed, the transcript kept)
  actions.ts    # tools from verbs, the `app` text door, window controls, the person's actions, window placement
  app.ts        # the app contract — verbs, act, the hooks and their contexts — and the registry
  roles.ts      # the conversation and the memory, found by role rather than by name; `openingLine`
  turn.ts       # the built-in app: where things stand between the user and the agent, and `wait`
  features.ts   # the switches a person may turn on, each with what it measured
  store.ts      # the Store a runtime hands a workspace: sessions, secrets
  prompt.ts     # the system prompt, which names no app; `overheadTokens`
  trajectory.ts # `describeWindows`, the one description of a window, and per-step frames
  record.ts     # the trace a run writes (`traceMeta`, one file per step) and the result a bench reads (`writeResult`)
  faux.ts       # the one line a scripted turn is written as
```

The apps are the sibling [`../apps/`](../apps/), one package each.

A session is `~/.blit/projects/<project>/<id>/`: `workspace.json` (the whole
workspace, diffable and hand-editable), `conversation.jsonl` (the chat app's
log, appended to), `frames.jsonl` (the frames `trace` draws), `usage.jsonl`,
`last-prompt.txt` (the screen of the last step, which the next one is
compared against), and `faux.jsonl` while the offline provider has turns
queued. The board's `board.json` sits one level up, in the project directory
every session of that working directory shares.
