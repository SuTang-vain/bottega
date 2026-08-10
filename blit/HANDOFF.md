# Foil / viewport — session handoff

A complete pick-up-from-here for the next session. Written 2026-08-09 at the end
of a long working session, because the live chat is being abandoned. Everything
below is either in the code already or is a decision/observation worth keeping.

---

## What this project is

An experimental agent harness where the model's context is **not a message list**
but a **set of app windows** — a scrollable tiling window manager (PaperWM / niri)
turned into the agent loop. Codename **Foil** (二向箔 / "dual-vector foil", from 三体);
the code still says `viewport`.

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
  viewport. `allocateBudgets()` is the two-level water-fill. `DEFAULT_SCREEN_BUDGET`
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

## Benchmarking (the pipeline)

- Framework: **`tb` CLI (terminal-bench 0.2.18)** with dataset
  **`terminal-bench-core==0.1.1`** (80 tasks, the pinned "launch" set). This IS
  Terminal-Bench proper — "core" is its own hand-crafted task set, not a subset.
- `bench/terminal_bench/bench.py` — the **Python driver** (replaces the fragile bash
  `pilot.sh`). Validates task ids against the dataset cache before launching (a bad id
  crashes tb at startup for every agent), gives each harness its own `runs-<label>/`
  output tree (avoids same-second timestamp collisions), reads metrics from files
  (prefers the durable `viewport-result.json`), guards a concurrency ceiling. Usage:
  `python bench.py --list` / `python bench.py -t <id> --trials 1 [--sequential]`.
- Agent adapters in `bench/terminal_bench/`: `viewport_agent.py` (ViewportAgent,
  offline node+app tarballs copied into the container, atomic tarball build),
  `openrouter_agents.py` (ClaudeCodeOpenRouter, PiAgent, CodexOpenRouter — all pointed
  at OpenRouter so the only variable is the harness). All three use the same model
  (`anthropic/claude-opus-5`) at 256k context.
- viewport persists `viewport-result.json` (aggregate) + the trajectory to `/logs`
  so a timed-out or truncated trial is still analysable.

**Hard-won operational facts about THIS machine (10-core / 16 GB):**
- **~6 containers is the ceiling.** 15 (3 agents × 5) drove every trial to
  `unknown_agent_error` (OOM). Even 6 starves the *grader* (tasks the agent SOLVED
  get `test_timeout`). The only fully clean data all night came from **3 containers**
  (3 agents parallel × 1 trial each, or sequential at n-concurrent 3).
- **Screen tasks by `task.yaml` metadata** (`difficulty`, `category`) before running.
  Avoid heavy-setup tasks (model-training, `build-*-qemu`, anything with a large
  download — grid-pattern-transform, hf-model, eval-mteb, cartpole, pytorch, oom,
  reshard, train-fasttext) — they fail setup on this box for *all* agents.
- **Known-bad tasks (zero diagnostic value):** nginx-request-logging (grader greps a
  file for a directive nginx only accepts elsewhere → unpassable), password-recovery
  (content filter), configure-git-webserver (genuinely hard, 0/2 for both viewport and
  claude-code).

## What we actually know about viewport vs Claude Code

- **On small-file tasks viewport is token-lean**: ~half claude-code's cumulative
  prompt tokens at parity cost (fix-git 176k vs 362k, organization 176k vs 360k,
  fix-permissions 66k vs 95k, fix-pandas 248k vs 454k). Peak prompt stays small.
- **Success rate roughly ties** on cleanly-graded tasks (both ~7/9 after accounting
  for infra flakes and grader timeouts).
- **The real weakness is termination + cache-write cost on hard, many-step tasks.**
  configure-git ran to the 60-step cap (`steps_exhausted`) burning ~$4. A **stall
  guard** was added (same call + same result N times → warn at 3, stop at 6) but is
  **not yet behaviorally validated on a real melt**.
- **NEW concern from tonight's editor changes:** on chess-best-move (solved, isolated,
  36 steps) viewport cost **$7.06**, peak_prompt **49k**, cache_write **1.02M** vs
  cache_read **165K** (6:1). The "fill the window" direction plausibly amplified
  cache-write on edit-heavy tasks — a large editor at the tail is invalidated every
  edit. **Needs a controlled before/after (pre-editor commit vs now) on chess.**

## Terminal-Bench 2.0 — the migration question (OPEN, undecided)

TB 2.0 is a **separate framework**, not a dataset bump:
- Repo `laude-institute/terminal-bench-2`; harness is **Harbor** (`harbor run
  --dataset terminal-bench@2.0 --agent ...`); 89 tasks (4E/55M/30H, 16 categories);
  ships an **oracle** agent that verifies each task is solvable (higher grading bar —
  directly addresses our broken-grading pain).
- `head` in our tb registry is NOT V2 — it's just the old core line's `main` branch.
- Migrating = install Harbor + **rewrite the agent adapters for Harbor's interface** +
  re-verify the offline-node/tarball install in Harbor's container model. Real work.
- **Unresolved sub-question:** does Harbor support custom/pluggable agents the way tb's
  `--agent-import-path` does? Check this first — it decides feasibility.

**My recommendation (not yet accepted):** keep iterating the harness on core 0.1.1
(reproducible, infra ready) while viewport itself is still changing fast; make the
Harbor/TB2.0 port an explicit later milestone once viewport stabilizes. The user
leans toward "use the maintained latest" — so if leaderboard-comparable numbers are
the priority, port now instead.

## TODO / action items (in rough priority order)

1. **Decide: port to Harbor/TB2.0 now, or keep iterating on tb/core 0.1.1.** Gate the
   port on confirming Harbor supports custom agents.
2. **Run one real trajectory** on a deliberately-chosen light+clean task (e.g.
   `openssl-selfsigned-cert`, security/medium) — the earlier attempt crashed on the
   clobber bug, now fixed. Confirm the recording looks right on real data.
3. **Controlled before/after on the editor "fill the window" change** (chess, old
   commit vs now) to quantify the cache-write cost — turn the hypothesis into a number.
   Consider a mitigation: cap the *frequently-edited* editor even when budget allows,
   trading some fullness for cache stability.
4. **Validate the stall guard** behaviorally on a task that actually loops.
5. **Build tracing ② (faux-script deterministic replay)** and **③ (scrubbing viewer)**.
6. **Add light-task screening to bench.py** from `task.yaml` metadata, so selection is
   principled, not manual.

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
