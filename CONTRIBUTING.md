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
- Scopes: `core blit desktop pi bench docs ci deps`, or none for a change
  across the repository.
- Lowercase description, no trailing period, at most 100 characters in the
  header. The body wraps at 80 — lines past 100 are rejected — and says what
  was measured.

commitlint enforces the shape; the sentence is on you.

## Where things go

| package | owns |
| --- | --- |
| `core/` | the world: windows, apps, the render, the syscalls, a step's two halves. Knows no model. |
| `blit/` | the reference runtime: the loop that asks a model, the headless CLI, the desktop |
| `pi/` | the same world as a pi extension |
| `bench/` | how the runtimes are measured |

A change that makes `core/` aware of a runtime is in the wrong place.

## Tests

Assert on what the model would see — the rendered screen — and on files, not
on internal state. Every test runs without a network or a key. The desktop's
tests exercise its main process without Electron.

## Numbers

The READMEs argue with measurements. If a change moves one, re-measure and
change the number; if it makes one stale, delete it. A number nobody measured
is worse than no number.

## License

By contributing you agree that your contributions are licensed under the
Apache License 2.0, as the rest of the repository is.
