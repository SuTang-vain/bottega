# Changelog

The packages version together. Each entry says what changed for a person
using umwelt; the commit log says why.

## Unreleased

- **apps** — every app is a package of its own under `apps/`
  (`@umwelt/app-editor`, `@umwelt/app-chat`, …), built on the contract in
  `@umwelt/core/app.ts` and on nothing else of core. `@umwelt/apps` is the
  standard set; a runtime installs it, or registers its own. Core ships no
  apps and names none: it finds the conversation and the memory by role.
  Each app projects its window for a person as well as for the model, so
  the desktop draws what the app says rather than reading its state.
- **core** — the `syscall` vocabulary is gone: the agent's actions are the
  window controls and whatever the enabled apps contribute.

## 0.1.0 — 2026-09-04

The first tagged state, and the first one meant for other people's machines.

- **core** — the world as a package: a workspace of windows, the apps that own
  them (files, editor, terminal, notes, tasks, journal, chat and Slack), the
  render that projects them into one screen against a token budget, the
  window controls, and the two halves of a step around the
  model call. Imported as `@umwelt/core/*.ts`.
- **blit** — the app: an Electron desktop with its own loop inside, and the
  headless `blit solve` the benchmarks drive. Renders sandboxed; refuses
  navigation and foreign frames; shows raw HTML in a reply as text.
- **pi-umwelt** — the same world inside pi, as an extension: pi's loop and
  terminal, one screen per model call, no compaction. Honours the runtime
  contract, so the bench measures it beside blit.
- **bench** — Terminal-Bench 2.0 through Harbor with blit, pi-umwelt, Claude
  Code, Codex and pi on identical tasks, containers and model; the earlier
  in-process A/B; five hand-written tasks with machine checks.
- **The runtime contract** — `UMWELT_RESULT_FILE` and `UMWELT_TRACE_DIR`: a
  runtime that steps through core leaves a summary and a trajectory a bench
  can read without knowing which runtime it was.
- **The store** is `~/.umwelt` (an existing `~/.blit` keeps working) and keys
  are `UMWELT_KEY_<id>` (old names still read). `UMWELT_HOME` moves it.
- Apache-2.0. Conventional Commits, checked on commit and in CI. Biome for
  TypeScript, ruff for Python. 181 tests, all offline.
