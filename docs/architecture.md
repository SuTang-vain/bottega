# How the pieces fit

The shape of the repository, said once, with the rule behind each boundary.
The analogy that carries it is an operating system: umwelt is the system, an
app is an app, and a runtime is a way of being logged in.

## The map

| macOS | here | what it is |
| --- | --- | --- |
| kernel + WindowServer | `core/` | Windows, budgets, the render that composes them into one screen for the model, the actions, the two halves of a step, recording. Knows no app by name and no model at all. |
| AppKit + Aqua | `ui/` | The toolkit a window is drawn with for a person: the view contract (`view.ts`), the components, the palette. React; loaded only where there is a page. |
| /Applications | `apps/*` | One package an app. `@umwelt/apps` is the set that ships. `channels` and `tracker` are libraries two apps are built from, not apps. |
| a graphical login | `blit/` | The loop that takes a turn, and the desktop that draws two screens: the person's and the agent's. Its own settings, keys, model wiring. |
| an ssh login | `pi/` | The same world inside pi's loop and pi's terminal. No page, so nothing of `ui/` is loaded. |
| a machine room | `bench/` | Drives blit headless, and the other harnesses, through Harbor. |

Dependencies point one way: `bench → blit → apps → core`, with `ui` beside
`apps` for whoever has a page, and `pi → apps → core`. Nothing points back.
One deliberate crossing: `pi` reads blit's key file (`blit/store.ts`), so a
Slack account added in the desktop's settings is one pi can speak as — the
secrets are shared, the sessions and settings are not.

## An app has two sides

```
apps/<name>/
  index.ts    the core side: state, verbs, the window as the model reads it   — runs anywhere
  shape.ts    the snapshot's type and its guard                                — plain TS, both sides
  view.tsx    the person side: Window (agent's screen), Panel (person's)       — runs in a page
  view.css    the app's own layout, and its hue                                — bundled with the view
```

The core side is what a runtime without a page gets, and it must run on
Node's type stripping alone: no React, no toolkit, no stylesheet. The view
side is bundled into a page and must not pull core, Node, or the app's own
core side in after it. What both sides need — a type — sits in `shape.ts`,
or in a library's `model.ts`. Biome enforces both directions
(`biome.json`, the two `apps/*` overrides), and enforces that an app reaches
core only through `@umwelt/core/app.ts` and never imports another app.

An app's window for a person is the app's, not a library's: a tracker over
Linear would have no panel here, because the person's side of Linear is
Linear. So `board` draws its panel and `tracker` draws nothing.

## Two screens, one kind of card

The desktop shows the person's screen beside the agent's. Both are made of
the same card. On the agent's it carries the window's cost and folds; on the
person's it is tinted with its app and has their hands in it, and the
conversation is one of those cards. The person's actions go through the same
door as the agent's (`personActs`), land in the journal as theirs, and wake
the agent. Every line on the agent's screen says whose it is: `user`, or
`agent (you)`.

## What was tried and cut, and what was kept on purpose

Asked of every module: what breaks if it goes?

- **`view/` as its own package** — gone, folded into `ui/view.ts`. Eighty
  lines of types with their own package, tsconfig and CSS declaration; the
  contract and the controls are one toolkit, as AppKit holds both the
  protocol and the widgets.
- **The terminal front end** — gone earlier; its last trace, the `keys` a
  presenter listed for `/help`, went with this pass.
- **Two recordings** (`frames.jsonl` per session; the trace directory a bench
  leaves) — kept. They serve two readers: the desktop scrubs frames, a bench
  and `blit replay` read the trace. Folding one into the other means every
  frame carrying the raw prompt and response.
- **`blit trace` / `blit watch`**, the HTML viewers — kept for now. They are
  the only way to look at what a benchmark job left behind; the desktop
  scrubs its own sessions but cannot open a trajectory directory. They go the
  day it can.
- **`tracker` as a library with one backend** — kept, by decision: it is the
  seam a Linear backend goes into, the way `slack` went into `channels`. It
  is the one speculative layer here; if no second backend arrives, fold it
  into `board`.
- **`shape.ts` per app** — kept; it is what lets a view and a test share a
  type without the view pulling core in.
- **`Presenter`** — kept; it is what lets the session run under test with
  nothing but a notebook, and under Electron with an IPC channel.
- **The desktop's key store in JavaScript** (`desktop/main/keys.js`) — kept,
  flagged: it already leans on `blit/src` for providers and settings, and
  would sit better beside them in TypeScript, shared with the command line.
