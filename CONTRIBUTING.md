# Contributing

Thank you for looking. This is a research harness with an opinion, and the
opinion is in [`blit/README.md`](blit/README.md); reading that first will make
most of what follows obvious.

## Setup

Node 24 or later, pnpm 11 (`corepack enable` picks the pinned version), and,
for the benchmarks, Python 3.12+, Docker and [uv](https://docs.astral.sh/uv/).

```sh
pnpm install          # links the packages, applies patches/, installs the git hooks
pnpm -r check         # typecheck every package
pnpm lint             # biome
pnpm -r test          # offline; the faux provider stands in for a model
```

API keys live in `~/.blit/.env`, or in the environment; the desktop has a
panel for them. Nothing in the tests needs one.

## Changes

Open a pull request against `main`. Pull requests are squash-merged, so the
title becomes the commit subject and is checked like one. Keep a pull request
to one change; a refactor and the feature that needed it are two.

CI runs the same three commands as the hooks, plus ruff for the bench's
Python and commitlint over every commit in the range.

## Commit messages

Conventional Commits, with the description written as a sentence:

```
feat(core): give every command its own window, not a block inside one

The terminal window held every command's output in one buffer, so the
budget shrank all of them together and the model lost the one it needed.
One window per command lets each be shown, stood down or closed on its own.
Measured over the ten-task suite: median reusable prefix 13.4% → 54.8%.
```

- Types: `feat fix refactor perf style docs test build ci chore revert`.
- Scopes: `core apps blit desktop pi bench docs ci deps`, or none for a change
  across the repository.
- Lowercase description, no trailing period, at most 100 characters in the
  header. The body wraps at 80 — lines past 100 are rejected — and says what
  was measured.

commitlint enforces the shape; the sentence is on you.

## Versions

The packages version together, as one repository, with a git tag `vX.Y.Z` on
the commit and a `CHANGELOG.md` entry that says what changed for a person
using it. Before 1.0 a minor bump may change any interface; the README says
which are stable.

## Where things go

| package | owns |
| --- | --- |
| `core/` | the world: windows, the app contract and registry, the render, a step's two halves. Knows no model and no app. |
| `ui/` | what a window is drawn with for a person: the view contract, the components, the palette |
| `apps/` | the apps, one package each, and the `channels` and `tracker` libraries. Each declares `verbs` with typed parameters and one `act(call, ctx)` — core makes the tools — and reaches core only through `@umwelt/core/app.ts`; `@umwelt/apps` is the standard set. |
| `blit/` | the app: an Electron desktop with its own loop inside, and the headless CLI |
| `pi/` | umwelt inside pi |
| `bench/` | how the runtimes are measured |

A change that makes `core/` aware of a runtime, or of a particular app, is in
the wrong place; so is one that makes an app import anything of core but
`@umwelt/core/app.ts`, or another app, or one that puts React on an app's
core side or core on its view side. Biome refuses all of them;
[`docs/architecture.md`](docs/architecture.md) has the rules in one place.

## Tests

Assert on what the model would see — the rendered screen — and on files where
those are what changed; on workspace state where that is. Every test runs
without a network or a key. The desktop's
tests exercise its main process without Electron.

## Numbers

The READMEs argue with measurements. If a change moves one, re-measure and
change the number; if it makes one stale, delete it. A number nobody measured
is worse than no number.

## License

By contributing you agree that your contributions are licensed under the
Apache License 2.0, as the rest of the repository is.
