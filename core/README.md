# core

The agent's world, as a package.

A workspace is a set of windows. Each window is owned by an app — the apps
themselves live in [`../apps/`](../apps/); this package defines what one is
and ships none — and holds a view of state the app does not own: a file on
disk, a command's output, a channel on a chat service. The render turns the visible windows into one screen of text against
a token budget, painting the least recently changed first so that as much of
the screen as possible is the same bytes as last time. What a model can do is
every verb of every app, and the window controls: an app declares `verbs`,
each with a typed `params` schema, and one `act(call, ctx)`; `toolsFor`
makes each verb of a standard app a tool named `<app>_<verb>` (bare names
for the seven the prompt teaches) and offers one text tool, `app(app,
input)`, for the verbs of an installable app, which `callFromText` turns
into the same call. `applyAction` applies one to the workspace, `personActs`
applies the person's, and `beginStep` / `finishStep` are the two halves of a
step around the model call that is *not* here. What every runtime does around
those halves is here too: `overheadTokens` and `screenBudget` size the screen
from the context setting and the model's window, `traceMeta(ws, task)` stamps
a recording, `splitAssistant` sorts the model's answer into text, thinking
and calls, and `runEnded` names the ending — `done` or `idle` from
`settledOutcome`, or `looping` from the `StepReport`'s `stall`. Every hook an
app implements takes its subject first and a context last — `Ctx`, `ViewCtx`,
`ActCtx` — and the contract, with its helpers, is `src/app.ts`.

Nothing in this package knows how a model is reached. That is what makes it a
package: `blit/` puts its own inference between the two halves, and a runtime
that owns its own inference — the pi extension in [`../pi/`](../pi/) — puts
that there instead, and leaves the same record behind: the prompt file, the
damage stamps, the cache mark, the journal, the frame, the trace.

Imported as `@umwelt/core/<file>.ts`. Sources run on Node's type stripping, so
the package exports its `src/` as is; the workspace link keeps the real path
outside `node_modules`, which is where Node draws the line.

```sh
pnpm test        # core alone: the contract, a step's two halves, a recorded frame rendered as the screen was
pnpm check       # or, from the workspace root, `pnpm -r test` and `pnpm -r check`
```

What needs an app to render — the paint order, the cache marks, the
conversation — is tested in [`../apps/standard/`](../apps/standard/) beside
the apps.

The ideas behind it are argued, with numbers, in [`../blit/README.md`](../blit/README.md).
