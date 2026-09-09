# Working in this repository

Rules for anyone — person or agent — changing this code. `CONTRIBUTING.md` is
the longer, human version; this file is the checklist.

## Before you commit

- Run `pnpm -r check`, `pnpm lint` and `pnpm -r test` from the repository root
  and do not commit while any of them is red. For Python under
  `bench/terminal_bench`, run `ruff check` and `ruff format`.
- Never pass `--no-verify`. The hooks run those same checks: biome and ruff on
  what is staged, commitlint on the message, lint + typecheck + tests before a
  push. Without ruff installed the pre-commit hook says so and leaves Python to
  CI.
- Stage named paths. Never `git add -A` in a directory whose `.gitignore` you
  have not read: this repository once staged 32,737 files of benchmark output
  that way.
- Never commit `node_modules/`, `.env*`, a second lockfile, or a binary over
  500 KB without saying why in the commit body.

## Commit messages

Conventional Commits, checked by commitlint:

```
type(scope): what changed, and why, as one lowercase sentence

Body, wrapped at 80 columns (commitlint rejects lines past 100, so a table
or a URL has room), that argues the case: what changed, what it cost, what
was measured, and what was deliberately not done.
```

- `type` is one of `feat fix refactor perf style docs test build ci chore revert`.
- `scope` is one of `core apps blit desktop pi bench docs ci deps`, or omitted for
  a change that spans the repository.
- The description starts lowercase, has no trailing period, and is a sentence
  with the reason in it — `feat(core): give every command its own window, not
  a block inside one` — not a label.
- A body is expected on any change that is not trivially self-describing. Say
  what was measured, with numbers, when there are numbers.
- Agent-authored commits carry a `Co-Authored-By:` trailer naming the agent.

## Code

- The shape of the repository and the rule behind each boundary are in
  `docs/architecture.md`. Read it before moving anything between packages.

- TypeScript runs on Node's type stripping: relative imports carry `.ts`, no
  build step, `erasableSyntaxOnly`. The one exception is the desktop's page,
  React and TSX under `blit/desktop/renderer/src/`, which esbuild bundles into
  `renderer/dist/` (`pnpm --filter blit build:renderer`; `start`, `dev` and
  `app` run it first). Its components are `@umwelt/ui` — Base UI under the
  page's own CSS, with the palette — and an app's view draws with the same
  kit rather than its own controls. The page draws no app: each app ships
  `view.tsx` (a `Window` for the agent's screen, a `Panel` for the person's)
  and `view.css` (its hue included) on the `@umwelt/ui` contract, with its
  data shape in a plain `shape.ts` the tests can load; the page looks views up
  by app id. A change that teaches `blit/desktop` an app's
  name is in the wrong place. Packages import each other by name
  (`@umwelt/core/workspace.ts`, `blit/loop.ts`), never by relative path across
  package boundaries.
- `core/` must not know how a model is reached, and must not import from
  `blit/`, `pi/` or `bench/`. If a change needs core to learn a runtime's
  name, the change is in the wrong place.
- `core/` ships no apps. It defines the contract in `core/src/app.ts`, and a
  runtime registers what it wants — the standard set from `@umwelt/apps`, or
  its own. An app is `verbs` — each a name, a description and a
  `Type.Object` schema from `@umwelt/core/app.ts` — and one `act(call, ctx)`;
  every hook takes its subject first and a context last. Core makes the verbs
  tools (`<app>_<verb>`), or reaches them through `app(app, input)` when the
  app is `installable`; an app registers no tool of its own. An app under
  `apps/` imports nothing of core but
  `@umwelt/core/app.ts` and nothing of another app; its core side
  (`index.ts`) imports nothing of React or `@umwelt/ui`, and its view side
  (`view.tsx`, `shape.ts`) imports nothing of core or Node. Biome enforces
  all of it. What two apps share goes in a library (`@umwelt/channels`,
  `@umwelt/tracker`) or into the contract.
- Biome formats and lints TypeScript, JavaScript, JSON and CSS; ruff does the
  bench's Python. Do not hand-format.
- Tests assert on what the model would see — the rendered screen — and on
  files where those are what changed, and on workspace state where that is;
  they run offline, the `faux` provider standing in for the model.
- Comments say why, in sentences. Delete a comment that only says what the
  code says.

## Documentation

- The root `README.md` is the door; `blit/README.md` is the argument; the
  package READMEs say what each package owns. Do not say a thing twice.
- Numbers in the docs are measured. Do not write a number you did not measure
  in this session, and do not leave a stale one standing.
