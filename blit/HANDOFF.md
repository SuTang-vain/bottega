# Foil / blit — session handoff

A complete pick-up-from-here for the next session. Written 2026-08-09 at the end
of a long working session, because the live chat is being abandoned. Everything
below is either in the code already or is a decision/observation worth keeping.

> **This document only covers up to 2026-08-09.** For the full arc through
> 2026-08-13 — including everything after this handoff — see
> [JOURNEY.md](JOURNEY.md).

---

## What this project is

An experimental agent harness where the model's context is **not a message list**
but a **set of app windows** — a scrollable tiling window manager (PaperWM / niri)
turned into the agent loop. Codename **Foil** (二向箔 / "dual-vector foil", from 三体);
the code still says `blit`.

**Core principles (settled, do not re-litigate):**

- **Context is one-dimensional.** A window's size is *tokens*, not rows×cols. No
  screen, no width to clip against — only token length as "height".
- **Cost control belongs in the render, not the interaction.** Syscalls are direct
  (`read`/`write`/`edit`/`ls`/`sh`/`grep`), the same as any agent's tools. An earlier
  version made the agent *navigate* to things and it measured badly (2× the steps).
- **Editing is saving.** No save step; an edit writes the file immediately.
- **The OS layer manages window state** and renders only what it wants the model to
  see. Every turn = one rendered snapshot of the visible windows.

**Hypothesis being tested:** better context comprehension + higher token efficiency
than a message-list harness, and applicability beyond coding (research, daily
computer use).

**The overarching goal (verbatim from the user):** match Claude Code's benchmark
score, with token efficiency *higher* than Claude Code.

## How it's built (the map)

- `src/workspace.ts` — the whole agent state: an unbounded sequence of windows + a
  blit. `allocateBudgets()` is the two-level water-fill. `DEFAULT_SCREEN_BUDGET`
  200k; `MIN_WINDOW_BUDGET` 300; **no fixed per-window cap** — a window's ceiling is
  the screen budget itself (`clampBudget(tokens, screenBudget)`); `MAX_WINDOW_BUDGET`
  is now a 1M safety backstop, not a policy.
- `src/render.ts` — **the experiment itself.** `renderWorkspace` produces the one
  snapshot. Paint order = least-recently-changed-first, so the stable prefix caches.
  Idle warning + stall warning live here. `AppDef.body` hook lets an app own its whole
  body given the now-known budget (the editor uses it).
- `src/loop.ts` — one step: render → one inference → apply actions. No history.
  Records usage, a frame, and (new) the trajectory via `traceStep`.
- `src/actions.ts` — syscalls + window controls (`resize`/`scroll_window`/`close`/
  `focus`/`screen_budget`/`done`). `resize` and create-with-size clamp to the screen
  budget. NAVIGATION set drives the idle/stall "consequential" distinction.
- `src/apps/` — `chat`, `files` (+ `grepFiles`), `editor`, `terminal`, `tasks`
  (docked, with acceptance criteria), `journal` (docked, elided action log).
- `src/trace.ts` — the trajectory **viewer** (`renderTraceHtml`, animated HTML).
  **Do not overwrite this** — a naming collision here crashed every run once.
- `src/record.ts` — the trajectory **recorder** (`traceStep`). New this session.
- `src/prompt.ts` — the system prompt. Working habits push `tasks` even for one-file
  jobs, acceptance quoting requirements verbatim.

## The editor (settled design, built this session)

The editor is a set of **panes** that *share* the window budget, modeled explicitly
on **CSS Flexbox §9.7 "resolve flexible lengths"** (two levels: windows compete for
the screen, then panes compete for the editor window):

- Every open file is shown, **in full when the budget allows**, clipped only under
  pressure — fairly, each pane an equal (weighted) share (`paneBudgets` = the one
  place to change the split; weight-aware so a future per-pane resize is just a weight).
- A pane's flex-basis is its whole file, capped only at what one window can hold. A
  lone large file fills the window (verified: a 6000-line / ~131k-token file shows
  whole in a 256k window). Per-pane cap = `MAX_WINDOW_BUDGET` (the safety backstop).
- Reading never evicts a pane; only `close` removes one. The focused pane follows
  `scroll_window`; others hold position.
- This replaced an earlier "current tab gets everything, others get a 90-token peek"
  design, which was backwards.

## Tracing / trajectory (the current in-flight thread)

Agreed design, three shapes for three jobs, all under one dir:

1. **Analysis** → `trace.jsonl`, one structured line/step (tokens, cost, ms,
   actions, calls, prefix_share, damaged) — no prose, feeds pandas/bench.py.
2. **Replay / inspection** → `steps/NNNN.prompt.txt` (the whole context that step =
   the raw request) + `steps/NNNN.response.md`. `diff` between consecutive prompts
   *is* the window-manager state change — no git dependency.
3. **Determinism** (NOT built yet) → the response sequence as a faux-provider script,
   so a real run replays deterministically with no LLM, turning a trajectory into a
   regression fixture. The trace.jsonl already carries `calls` per step, so this is
   generable from it.

Plain files are the source of truth; `VIEWPORT_TRACE_GIT=1` layers a commit-per-step
on top for `git log`/`git diff`, never required. Enabled by `VIEWPORT_TRACE_DIR`;
the bench wrapper points it at `/logs/trajectory` so it's copied out of the container.
Recording lives in the loop, costs a few file writes/step, can never fail a run.

**Status: recorder built and verified end-to-end through cli.ts (scripted faux run).**
Viewer (`trace.ts`) restored after a clobber. Deterministic replay (②) and a
scrubbing viewer (③) are the remaining pieces of the plan.

## Benchmarking (the pipeline) — now Harbor / Terminal-Bench 2.0

**Migrated 2026-08-09.** The old `tb` 0.2.18 + `terminal-bench-core==0.1.1` setup
is gone; nothing was kept for compatibility.

- Framework: **Harbor 0.20.0** (`uv tool install harbor`), dataset
  **`terminal-bench@2.0`** (89 tasks, 4E/55M/30H, 16 categories).
- Custom agents load by **import path** — `--agent blit_agent:BlitAgent` —
  exactly like tb's `--agent-import-path`, despite the migration doc only
  mentioning subclassing. Only `blit_agent.py` remains; claude-code, codex
  and pi are **built into Harbor**, so there are no comparison adapters left to
  maintain (`openrouter_agents.py`, `pilot.sh`, the `.j2` setup scripts and
  `collect.mjs` were all deleted).
- Harbor **records tokens and cost per trial itself** (`AgentContext`), so the
  scrape-the-asciinema-recording collector is gone. `blit_agent` fills that
  context from its own `blit-result.json` in `populate_context_post_run`,
  and puts steps/outcome/peak/cache-write in `context.metadata`.
- `bench/terminal_bench/bench.py` rewritten for Harbor: screens tasks from
  `task.toml`, computes concurrency, runs each harness into its own job, reads
  `result.json`. `--list` / `--pick N` / `--dry-run` / `-t <id>`.
- Output tree: `jobs/<job>/result.json` (job stats only — **`trial_results` is
  empty there**; the per-trial `TrialResult` lives at
  `jobs/<job>/<task>__<id>/result.json`).
- `/logs/agent` in the container is synced back to the host trial dir, which is
  how `blit-result.json` and the whole `trajectory/` survive the container.

**Hard-won operational facts (corrected this session):**
- **The 2.0 task images are `linux/amd64`.** On this Apple Silicon box every
  trial runs *emulated* — slower wall clock, tighter effective timeouts. The
  offline install must therefore pick node by the **container's** `uname -m`,
  not the host's; a mismatch fails as `exit 127: cannot execute: required file
  not found`, which looks like a missing binary and is a missing ELF interpreter.
  `fetch-node.sh` now caches both arm64 and x64.
- **The "16 GB machine" was wrong.** The host has **32 GB**; *Docker Desktop's VM*
  is given **15.7 GB**, and that is what bounds containers. `bench.py` reads
  `docker info` and bounds concurrency by memory *and* by CPU (holding back two
  cores), because CPU starvation is what made graders time out on tasks the agent
  had actually solved.
- Task weight now comes from what the task **declares** (memory, cpus,
  `agent.timeout_sec`, `expert_time_estimate_min`) instead of grepping
  Dockerfiles. `--pick` takes one task per family and never picks two settings of
  the same question.
- `KNOWN_BAD` is **empty** for 2.0 on purpose: the dataset ships an **oracle**
  agent that verifies each task is solvable, which is what made 0.1.1's broken
  graders (nginx-request-logging, password-recovery) so expensive. Re-populate
  only with evidence.

## What we knew about blit vs Claude Code (all of it on core 0.1.1 — historical)

- **On small-file tasks blit is token-lean**: ~half claude-code's cumulative
  prompt tokens at parity cost (fix-git 176k vs 362k, organization 176k vs 360k,
  fix-permissions 66k vs 95k, fix-pandas 248k vs 454k). Peak prompt stays small.
- **Success rate roughly ties** on cleanly-graded tasks (both ~7/9 after accounting
  for infra flakes and grader timeouts).
- **The real weakness is termination + cache-write cost on hard, many-step tasks.**
  configure-git ran to the 60-step cap (`steps_exhausted`) burning ~$4. A **stall
  guard** was added (same call + same result N times → warn at 3, stop at 6) but is
  **not yet behaviorally validated on a real melt**.
- **NEW concern from tonight's editor changes:** on chess-best-move (solved, isolated,
  36 steps) blit cost **$7.06**, peak_prompt **49k**, cache_write **1.02M** vs
  cache_read **165K** (6:1). The "fill the window" direction plausibly amplified
  cache-write on edit-heavy tasks — a large editor at the tail is invalidated every
  edit. **Needs a controlled before/after (pre-editor commit vs now) on chess.**

## Terminal-Bench 2.0 — RESOLVED

Ported. The open question ("does Harbor support custom agents?") is answered:
**yes, by import path**, so the port cost one adapter rewrite and deleted more
code than it added. See the benchmarking section above for what changed.

## What the first real 2.0 runs found (2026-08-09 night)

Six tasks, one trial each, same model (`anthropic/claude-opus-5` via OpenRouter),
after the infrastructure stopped being the thing under test.

**Completion — blit 6/6, pi 4/6, claude-code in progress.** blit passed
both tasks pi failed (`kv-store-grpc`, `polyglot-c-py`). This is the first direct
evidence that the window-manager context is *functionally* competitive, which is
the question that matters before any efficiency argument.

**Steps — blit needs 1.3–2.2x more than pi** (fix-git 12 v 9,
prove-plus-comm 8 v 6, openssl 7 v 5, cobol 24 v 11). An earlier run had cobol at
49 steps, so run-to-run variance on one task is large; treat single numbers as
noise and the direction as real.

**The token claim survives; the cost claim does not.** Against claude-code,
blit uses 3.8–5.4x fewer input tokens at the *same* cost (fix-git 95,940 v
338,092 for $0.38 v $0.33; openssl 54,877 v 297,374 for $0.27 v $0.32). Against
pi it is 3–4x more expensive. The reason is cache direction, below.

### The cache finding (measured, and the biggest open lever)

On cobol-modernization, 49 steps: **81% of blit's input was cache *write*
and `cache_read` was a constant 4,571 every single step** — the system prompt and
tool definitions, nothing else. The screen is never read back.

pi-ai places its cache breakpoint at the end of the last user message
(`anthropic-messages.js:961`, "cache conversation history"). For a message list
that is right: the next request starts with the previous one, so the whole
history hits. blit's user message is the *whole screen*, replaced every turn,
so the breakpoint lands on something that is different next turn — the screen is
written at 1.25x and read back never.

`prefix_share` has a median of 0.41, i.e. **291,266 tokens (32% of writes) were
sitting in a byte-identical prefix that was never declared as a breakpoint.** The
paint order exists precisely to create that prefix; the request never says where
it ends.

The fix wants a cache breakpoint at a window boundary, which pi-ai does not
expose — `TextContent` has no `cacheControl` and the placement is hardcoded.
Options, in order of preference: (1) add per-block `cache_control` to pi-ai
(small change, upstreamable); (2) move the stable windows into the system prompt,
which already gets a breakpoint (works, but any change invalidates system+tools
too); (3) leave it and shrink what is rewritten per turn. Anthropic's minimum
cacheable prefix (~1024 tokens) means small screens win little; the win is on
large ones, which is where the cost is.

**Paint order is also not doing its job.** At step 40 of cobol the order was
chat(314), files(4), **terminal(7,289)**, editor(2,584), tasks(83),
journal(1,765) — the largest and most volatile window sits third, so every `sh`
shifts everything after it and the stable prefix is the first ~318 tokens. 30 of
49 steps repainted only w4+w6, so most windows *are* stable; they are just in the
wrong place. Worth checking what `order: "stable"` actually sorts by.

### A real harness bug, found and fixed

`sh` had a 120s timeout that did not work: the timer killed bash and nothing
else, so a command that started a server left a grandchild holding the pipe,
`close` never fired, and `done` was only called from `close`. The step hung
forever. On kv-store-grpc that burned 28 of a 30-minute budget — five steps took
81 seconds between them and the sixth never returned. The tests passed anyway,
so it was recorded as a pass *and* an AgentTimeoutError.

Fixed by giving the shell its own process group and resolving the call at the
timeout instead of waiting for a `close` a surviving child can withhold. Tests in
`src/terminal.test.ts`. **blit's 6/6 above was measured before this fix**, so
those numbers are, if anything, pessimistic.

## TODO / action items (in rough priority order)

1. **Re-run the six tasks on all three harnesses with the `sh` fix in.** The
   current 6/6 predates it, and other trials may have been dragged by the same
   hang without it being obvious.
2. **Decide the cache-breakpoint question** (see above). It is the difference
   between "cheaper than claude-code" and "3-4x more expensive than pi", and it
   is a change to pi-ai, not to blit.
3. **Look at why the paint order puts the terminal third.** Most windows are
   stable; the volatile ones are not last. This costs prefix stability whether or
   not breakpoints ever land.
4. **Widen the task set.** Six tasks with one trial each is a direction, not a
   score. `bench.py --pick N` now screens by declared cost and skips known-bad.
5. **Fall back to `trace.jsonl` when `blit-result.json` is missing.** A trial
   killed by the agent timeout writes no result file, so a run that passed is
   reported with no tokens or steps at all — `kv-store-grpc` had to be recovered
   by hand from its trajectory.
6. Build tracing (3), the scrubbing viewer. (2), deterministic replay, is done.
7. Consider an x86 host. Translation is ~17x on shell-heavy work and ~1x on bulk
   compute, so it distorts installs and graders, not the agent's own work.

## Working-with-the-user notes (I kept getting these wrong)

- **Verify before asserting.** I repeatedly stated unverified things as fact (head=V2;
  "core" being suspect; that a foreground command would finish). The user caught each.
  Check the ground truth (registry.json, task.yaml, the actual error) first.
- **Analyze to root cause; don't fire reactive re-runs.** (See the memory note.) One
  night, three benchmark relaunches into successive ceilings when reading the first
  failure's evidence would have predicted them.
- **Local files over hosted artifacts.** When the user wants to see something, write a
  local file and `open` it — don't default to publishing an Artifact.
- **Thorough tracing is worth it** because a bench run is expensive; capture data,
  behavior, and the raw request so a run is never wasted (this drove the trace work).
- Background long commands (the Bash tool foreground-times-out at 2 min).

## Git state at handoff

On `main`. Recent commits (newest first): the clobber fix (`record.ts` split from
`trace.ts`), the trajectory recorder, the per-window-cap removal, the flexbox editor
budget, the multi-pane editor, the durable result file, the stall guard, the parallel
pilot + its two concurrency fixes, and the Python `bench.py` driver. Working tree
should be clean after this handoff is committed.
