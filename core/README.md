# core

The agent's world, as a package.

A workspace is a set of windows. Each window is owned by an app — the apps
themselves live in [`../apps/`](../apps/); this package defines what one is
and ships none — and holds a view of state the app does not own: a file on
disk, a command's output, a channel on a chat service. The render turns the visible windows into one screen of text against
a token budget, painting the least recently changed first so that as much of
the screen as possible is the same bytes as last time. Each app's actions and the window
controls are what a model can do; `applyCall` applies one to the
workspace, and `beginStep` / `finishStep` are the two halves of a step around
the model call that is *not* here.

Nothing in this package knows how a model is reached. That is what makes it a
package: `blit/` puts its own inference between the two halves, and a runtime
that owns its own inference — the pi extension in [`../pi/`](../pi/) — puts
that there instead, and leaves the same record behind: the prompt file, the
damage stamps, the cache mark, the journal, the frame, the trace.

Imported as `@umwelt/core/<file>.ts`. Sources run on Node's type stripping, so
the package exports its `src/` as is; the workspace link keeps the real path
outside `node_modules`, which is where Node draws the line.

```sh
pnpm test        # core alone: the registry with no apps in it
pnpm check       # or, from the workspace root, `pnpm -r test` and `pnpm -r check`
```

Most of what core does — the render, the paint order, the cache marks, the
conversation — is only visible with apps to render, so those tests live in
[`../apps/standard/`](../apps/standard/) beside the apps.

The ideas behind it are argued, with numbers, in [`../blit/README.md`](../blit/README.md).
