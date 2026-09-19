# How the repository is put together

The packages, the direction their dependencies run, and the rules at each
boundary. The root `README.md` says what bottega is; this says how the code is
divided so that it stays that.

## Packages

| package | what it holds |
| --- | --- |
| `core/` | The world: a workspace of windows, the token budget they share, the render that composes them into one screen for the model, the tools it makes of the apps' verbs and the window controls, the two halves of a step around the model call, and the recording of steps. Owns one app, the turn (`turn.ts`), whose state is the world itself — what the user did since the last step, what the agent did since, and `wait`, the verb that ends a turn — in every session and never chosen. Otherwise names no app, reaches no model, and reads nothing of the environment but the runtime contract (`BOTTEGA_RESULT_FILE`, `BOTTEGA_TRACE_DIR`, `BOTTEGA_TRACE_GIT`). The switches a person may turn on are `features.ts`, each documented there with what it measured; a workspace carries the names it turned on. |
| `ui/` | What a window is drawn with for a person: the view contract an app's `view.tsx` meets (`view.ts`), the components, the palette. React, loaded only by a runtime that has a page. |
| `apps/*` | One package an app. `channels`, `tracker`, `cli` and `mcp` are libraries an app is built from, not apps: a chat service, a list of work, a program on this machine as a manifest, an MCP server as a manifest. `install` is the library that makes a directory with `agent-app.json` an app — fetched from a path, a repository or a URL, kept under `~/.bottega/apps/` for every runtime, loaded, updated, removed ([`app-platform.md`](app-platform.md)). `@bottega/apps` (`apps/standard`) is the set that ships, and holds the tests that need apps to render. |
| `bottega/` | A runtime with its own loop and its own front end: the step that asks a model, the desktop that draws two screens, and the headless command a bench drives. Its settings, keys and model wiring are its own. |
| `pi/` | The same world inside pi's loop and pi's terminal, as an extension. Deliberately small: every app on, nothing to configure. It is the check that the contract holds for a loop that is not bottega's, and the second runtime a bench measures. |
| `bench/` | How runtimes are measured: Terminal-Bench 2.0 through Harbor, an earlier in-process A/B, and hand-written tasks with machine checks. |

## Dependencies run one way

```
bench → bottega → apps → core
        pi   → apps → core
        bottega, apps/*/view.tsx → ui
```

Nothing points back. Core does not know which apps exist, which runtime is
running it, or how a model is reached; a change that would teach it any of
those belongs in the package that knows. A runtime hands every workspace a
`Store` (where sessions live, how a secret is answered for), so core owns no
directory. The one thing it reads from the environment is the runtime
contract — where to leave a run's summary and trajectory — because that
belongs to the world a bench sets up, not to any one runtime.

## An app has two sides

```
apps/<name>/
  index.ts    state, the verbs and `act`, and the window as the model reads it — runs anywhere
  shape.ts    the type of the app's snapshot, and a guard for it            — plain TS, both sides
  view.tsx    Window (the agent's screen) and Panel (the person's)          — runs in a page
  view.css    the app's layout, and its hue                                 — bundled with the view
```

The first side runs on Node's type stripping with no page anywhere — under
pi, on a bench — so it may not import React, the toolkit or the view. The
second is bundled into a page, so it may not import core, Node or the app's
own first side. A type both need lives in `shape.ts`, or in a library's
`model.ts`. Biome enforces both directions, and also that an app reaches core
only through `@bottega/core/app.ts` and never imports another app. What two
apps share is a library (`channels`, `tracker`) or the contract.

A person-side view belongs to the app, never to a library: a tracker over a
hosted service would have no panel here, because the person's side of that
service is the service. `board` draws its panel; `tasks`, the same library
over the session, draws only its window; `tracker` draws nothing.

## How a verb is reached

The first side declares what can be done to the app as `verbs` — each a
name, a description and a `Type.Object` schema for its parameters, from
`@bottega/core/app.ts` — and does all of them in one `act(call, ctx)`. Every
hook takes its subject first and a context last: `Ctx` is the workspace, the
working directory, who is acting and the step; `ViewCtx` adds what the model
was shown; `ActCtx` adds the ways to reach a window of the app (`door`,
`windowFor`, `open`, `openWindow`, `focus`). An app registers no tool of its
own.

Core turns a verb into what the model calls. For a standard app it is a tool
named `<app>_<verb>` — `tasks_add`, `board_set` — or the bare name the prompt
teaches for seven of them (`read write edit ls glob grep sh`), listed under
the app in the system prompt. For an installable app (`installable: true`;
Slack) it is one tool for all of them, `app(app, input)`: `callFromText`
parses the line against the verb's schema — required parameters positional
in declared order, the last taking the rest of the line when it is free text,
optional ones `key=value` (quoted when they hold a space) before it — and dispatches to the same `act`. Its catalog is the
`apps` block at the top of the screen, so installing one changes neither the
tool schemas nor the system prompt a cached prefix sits behind.

The person reaches the same verb through `personActs`: a panel calls the tool
by name (`board_add {text}`), pi's `/act board add …` goes through
`callFromText`, and either lands in the journal as `[user]`. Which app holds
the conversation, and which keeps findings, core finds by role
(`core/src/roles.ts`), not by name.

## An app's settings

An app that needs something from the person — a token, an endpoint —
declares it as `config`, a `Type.Object` schema in the same vocabulary as its
verbs: each property with a `title`, a `description`, maybe a `default`, and
`secret: true` when it must never be shown again. The app reads the values as
`ctx.config`, typed, in every hook; it never reads the environment or a file.
Core resolves them: a secret from the store (`BOTTEGA_KEY_<APP>_<FIELD>` in an
environment), a plain field from `BOTTEGA_<APP>_<FIELD>`, then the store's
settings, then the default. A required field still missing means the app
cannot be enabled, and `setApps` says which. A runtime with a page draws the
form from the schema; a runtime without one is configured by its environment.
An optional `verify(config)` lets the app try the settings against the
service when a person saves them.

## Where an app keeps things

A service's state is the service's, and a window is a view of it. State that
is local has a scope the app chooses: `ctx.dataDir("session" | "project" |
"machine")` is the app's own directory at that reach — under the session;
or, for the other two, under `store.shared`, which bottega and pi both point at
`~/.bottega` so that a project's state is one thing whichever runtime opened
it — and never beside the app's code, which an update replaces. `shared(path, make)` is a
JSON document written under a lock and by rename, with a `stamp` a window
compares in `onStep`: two agents and the person work one document, and each
looks rather than being told.

## What a runtime is

A runtime is three things: a loop that takes a step through core's
`beginStep` and `finishStep` with a model call in between, a `Store`, and
whatever it shows a person. bottega has all three of its own. The pi extension
borrows pi's loop and pi's terminal and adds a store. What every runtime does
around the step — sizing the screen, stamping a recording, sorting the model's
answer, naming how a run ended — is core's as well, so neither runtime does
that arithmetic itself. Any runtime that steps through core leaves the same record — frames,
journal, trace — and a bench reads that record without knowing which runtime
wrote it. What a bench sets and what it reads is the runtime contract in
[`bench/README.md`](../bench/README.md).

## Two recordings, on purpose

A session keeps `frames.jsonl` — one frame a step, what the screen looked
like and what was done to it — which the desktop scrubs. A bench run
additionally leaves a trace directory (`BOTTEGA_TRACE_DIR`): the raw prompt
and response of every step, plus what `bottega replay` needs to run the
trajectory again offline. They serve different readers; folding one into the
other would mean every frame carrying the whole prompt.
