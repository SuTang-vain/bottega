# Umwelt

A handoff, written 2026-08-28, at the point where `blit` is working and the layer
above it does not exist yet. Two halves: what the current project actually is and
what it proved, then what Umwelt is meant to be and which of blit's decisions it
inherits.

Everything under "what is true" was verified against the code or against a
running service. Everything under a *Reading* heading is interpretation, and is
marked so you can disagree with it cheaply.

## The current project

`~/Projects/harness-experiments` — one git repo, several experiments, one folder
each.

Folder | What it is
--- | ---
`blit/` | An agent whose context is a set of app windows, not a message list
`blit-desktop/` | An Electron front end that draws blit's screen as a desktop
`metaloop/` | Taking the agent loop apart into CLI primitives
`vibe-coder/`, `sandboxes/` | Other experiments and runtime output

### What blit is

Every mainstream harness keeps a growing transcript. blit replaces it with a
workspace borrowed from a tiling window manager: a set of windows, each owned by
an app, rendered whole into one screen against a token budget.

A turn is a **single-shot completion**. Render the visible windows to text, infer
once, apply the resulting actions to the workspace, throw the messages away.
There is no history at all. What survives a step is what is *in a window*.

Three things follow, and they are the whole thesis:

- The prompt cannot grow with time, only with what the windows are allowed to
  spend. Context length is a budget, not a consequence.
- Nothing is ever compacted, because there is nothing to compact — the screen is
  drawn from state each turn rather than appended to. In chess terms the usual
  shape ships the PGN and this one ships the FEN.
- Pressure degrades a window, it does not delete one. Too little budget and a
  window shows less of itself, then stands down to a line naming what is behind
  it. Only the agent closes things.

### What it has proved so far

These are measured, not asserted. They are in `blit/README.md` with the numbers.

- The action surface is **not** where the difference lives. An early version made
  every tool navigate to its object instead of naming it, and measured twice the
  steps for the same work. Cost control belongs in the render, not in the
  interaction. This is the single most expensive lesson in the repo and the
  easiest to re-learn by accident.
- Paint order matters enormously. Splitting the terminal into one window per
  command *and* sorting least-recently-changed first moved the median reusable
  prefix from 13.4% to 54.8%. Neither half is worth anything alone — an earlier
  reorder-only test measured nothing and wrongly concluded there was nothing.
- A context is one-dimensional. Windows are budgeted in **tokens**, not rows and
  columns; the side-by-side layout that came with the 2-D model cost 3x the
  tokens for identical content and is gone.

### Where the code is right now

On `main`, five commits ahead of `origin`, not pushed. All 144 tests pass,
`tsc --noEmit` is clean, the desktop's three tests pass.

What landed in this session, in order:

- **One dispatch action for every app.** `app(name, input)` — the shape never
  changes, so an app can be added without rewriting the tool schemas that every
  cached prefix sits behind. Apps declare `verbs` as data in the catalog.
- **`channels`** — a kind of app, built by `channelsApp(backend)`. `slack` is it
  over Slack's Web API; `chat` is it over a local log. Same verbs.
- **The conversation moved out of `workspace.json`** into an append-only
  `conversation.jsonl` beside the session.
- **Per-session accounts.** `config.accounts` maps app name to account name; the
  secret lives in `~/.blit/.env` under `keyVar()`.
- **The model catalog is fetched, not built in.** pi ships a generated list; a
  decorator adds `refreshModels` to its OpenRouter provider and caches under
  `~/.blit/catalog/`.

### Known gaps

- **No inbox.** Nothing polls. A message somebody sends in Slack is invisible
  until the agent happens to `refresh`. A chat app that cannot see new messages
  is half a thing, and this is the first real piece of the next layer.
- **`RunCtx` and `Backend` receive the whole `Workspace`.** Harmless in one
  process, and the thing that must be narrowed before an app can be separately
  installed.
- `find` on Slack filters over history rather than calling `search.messages`,
  which needs a user token. It reaches 500 messages.
- Recordings made before `chat_send` was removed cannot be replayed faithfully.
- The desktop's two new panels (Slack accounts, the Slack picker on a new chat)
  have never been looked at by a human. The main-process path is verified against
  real Slack; the CSS is not.

## Umwelt

### The name

Jakob von Uexküll, 1909/1934. The **Umwelt** is the world *as it exists for* a
particular organism — the subset of the environment it can perceive and act on,
structured by its own organs. A tick's Umwelt has three things in it: the smell
of butyric acid, 37 degrees of warmth, and the texture of bare skin. The same
meadow is a different world for the tick, the dog and the person walking through
it.

The distinction that carries the whole design is **Umgebung** versus **Umwelt**.
The Umgebung is the objective surroundings — everything that is there. The Umwelt
is what is there *for the subject*. They are not the same world and the gap
between them is not a defect.

### Why the word is right

It is a claim about what an agent's world *is*, not a metaphor for what the
software is like. And Uexküll's model decomposes onto the architecture term by
term:

Uexküll | Here
--- | ---
**Umgebung** | The machine, the filesystem, Slack's servers. Real, and no one's world
**Umwelt** | The windows on the screen. What is not in a window does not exist for the agent
**Merkwelt** (perception world) | What the apps project — what it can see
**Wirkwelt** (effect world) | The verbs and syscalls — what it can do
**Funktionskreis** (functional circle) | render, infer, act, state changes, render. One step

The Umgebung/Umwelt pair is immediately useful. It gives the right name to an
argument that already happened: a Slack message exists in the Umgebung whether or
not anyone fetched it, and `refresh` is not "syncing data" — it is **enlarging or
correcting the Umwelt**.

A good codename makes the architecture easier to talk about rather than just
labelling it. This one does.

### What Umwelt is, as software

The layer **above** blit, not a successor to it.

It owns apps, state, the projection contract, notifications, identity and
routing. An *agent runtime* plugs into it. `blit` is one runtime. Claude Code
plus plugins is meant to be another. The runtime is closer to a shell or a
launcher than to a kernel: it decides how a turn is taken and what a screen looks
like, while Umwelt decides what there is to look at.

This is why the name must not come from blit's family. Naming the platform after
one of its tenants reads wrong the moment a second tenant arrives.

Planned surface, from the conversation that produced this document:

- Apps: Files, Slack, Notion, and more, installable
- A notification centre
- Swappable runtimes
- Per-agent identity and accounts

### What it inherits

These were argued out in blit and cost real time. They are not style; each one
has a failure behind it.

- **A window is a view of state it does not own.** `channels` projects a channel
  that lives in Slack; the window is a rendering, not a copy of one fetch. Two
  copies can disagree, and the transcript-shaped alternative pays for both.
- **A window is a consequence of a *successful* act.** `open` fetches before it
  opens anything. The first version opened the window and then filled it, so a
  channel the token could not read left an empty window, paid for every turn,
  standing for something that would never arrive.
- **Read the answer; do not trust it.** `chat.postMessage` reports a refusal in
  the body with a 200 beside it. The response was discarded, so a post to a
  channel the token could not write to was reported to the agent as sent, and it
  waited for a reply to a message that never left.
- **Late binding is what makes an app installable.** One action whose schema
  never changes; the vocabulary is data in a catalog. A tool set that grows when
  an app is added rewrites the system prompt and every cached prefix behind it.
- **The config names the thing; the key store holds the secret.** `provider` +
  `~/.blit/.env` was already the split; Slack accounts follow it. A token in a
  file whose design is to be diffed and hand-edited is a token in the wrong file.
- **Identity is per session.** One agent, one app, one token. A desktop holding
  four conversations is four sessions in one process, which a process-wide
  environment variable cannot tell apart.
- **A notice about what is missing must be chrome, not content.** "There are
  earlier messages" was the buffer's first line, which is the first thing a tight
  budget drops — so the one line whose job was to say *there is more behind this*
  was reliably the part that fell off.
- **Say what degraded.** A catalog that quietly falls back to what it had looks
  exactly like a catalog that is right.

### Open questions it has to answer

- **Which session receives an incoming message?** Once anything polls, this is
  forced. Routing by identity — a message for token T goes to the sessions
  configured with T — is the current answer and needs no new concept, but two
  sessions may still choose the same identity. "Whichever is in front" is a GUI
  notion the CLI does not have; "whichever has the channel open" delivers twice.
- **What exactly is the runtime contract?** blit satisfies it by construction
  because it was written first. Making Claude Code plus plugins a runtime is the
  test of whether the contract is real, and it should probably be attempted early
  rather than late.
- **How is an app isolated?** Today an app receives the whole `Workspace`. A
  separately installed app must not. What it actually needs is small: its own
  windows, the ability to open one, and focus.
- **Is there one Umwelt per machine or per agent?** The theory says per subject,
  which points at per-agent namespaces — the Plan 9 shape. The code already leans
  that way: per-session accounts, per-session app sets, per-session conversation
  log. Worth making explicit rather than emergent.

### Reading: what this is really about

The interesting claim is not "an OS for agents", which is a category. It is that
**the agent's world is small, constructed, and someone's responsibility** — and
that the thing which constructs it is a separate concern from the thing that
thinks. blit conflates them today because it had to. Splitting them is what
Umwelt is for.

If that split is real, two things should become true that are not true now: a
second runtime should be able to reuse every app without either knowing about the
other, and an app should be installable by someone who has never read blit's
source. Neither is true today, and both are testable.

## Pointers

- `blit/README.md` — the design argument with the measurements
- `blit/JOURNEY.md`, `blit/HANDOFF.md` — the longer history
- `blit/docs/verbs.md` — the verb matrix, and what the blanks mean
- `blit/src/apps/channels/` — the app kind, its backends, and the contract
- `blit/src/conversation.ts` — the log, and why it is not window state
- `blit/src/catalog.ts` — decorating a dependency rather than forking it
