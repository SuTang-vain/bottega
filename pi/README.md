# pi

umwelt as a [pi](https://github.com/earendil-works/pi-mono) extension.

pi owns the loop: the model call, the TUI, the session file, retries. This
extension owns what the model sees. Before every call it discards pi's
transcript and hands over one rendered screen of the workspace's windows, the
way blit's own loop does; the tools are core's — one per verb of every
standard app, and `app` for an installed one — registered under their own
names; each turn is recorded into the same workspace, frames and journal
included.

```sh
pi -e pi/umwelt.ts      # from the workspace root
```

`/umwelt` says where the workspace is and how big the screen is. `/screen`
puts the agent's screen — the prompt the next call would carry — into the
transcript. `/act <app> <input>` is the person's hands on an app, through the
same door the agent's actions go through: `/act board add
acceptance="it lists every PR" write the changelog` is parsed as the verb's
tool call is — required parameters in order, the last taking the rest of the
line, optional ones `key=value` before it — lands on the board as theirs, in
the journal as `[user] app(app=board input=…)`, and starts a turn for the
agent to look.

Every standard app is on, and Slack too when it is configured — its bot token
as `UMWELT_KEY_SLACK_TOKEN` in the environment; `UMWELT_APPS`, when set, names the set
exactly, which is how a bench hands every runtime the same one. Nothing is
configured here on purpose: this runtime exists to show the apps run under a
loop that is not blit's, and to run the local ones on a bench.

The workspace lives under `~/.pi/agent/umwelt/` (`PI_UMWELT_HOME` moves it),
keyed by the project directory and named after the pi session id. It is this
extension's own store; secrets come from the environment.

## What pi gives, and what it cannot

- `context` fires before every model call and may replace the message list.
  That is the whole trick: the replacement is one user message, the screen.
- `before_agent_start` carries the person's prompt into the chat window and
  swaps in core's system prompt.
- `turn_end` closes the step: the model's text and the actions its tools
  applied go to the journal and the frame. When the world says the run is
  circling — one call with one result, repeated past core's stall guard — the
  extension aborts pi's run and says why.
- Compaction is cancelled. Nothing accumulates.

The screen goes to the model as core cut it: text blocks split at the cache
marks, each carrying the `cacheControl` flag the patched pi-ai converter
reads, so the settled prefix is cached under pi as it is under blit.

What pi keeps in its own session file is a transcript for a person: prompts,
replies, tool rows. The model never sees it again. `ctx.getContextUsage()` and
the footer's context percentage are therefore about the transcript, not the
request, and will not mean much here.

The replacement happens in memory, per call. It is not logged by pi.

## Running it

The extension imports `@umwelt/core/*.ts` and `@umwelt/apps`. `pnpm install`
at the workspace root links them; pi loads TypeScript through jiti and follows
the link.

Headless, for a check: pi reads its prompt from stdin when stdin is not a
terminal, so close it —

```sh
pi -p --model openrouter/anthropic/claude-haiku-4.5 -e pi/umwelt.ts "make hello.txt say hi" < /dev/null
```

## On the bench

With `UMWELT_TRACE_DIR` set every step is traced, and with
`UMWELT_RESULT_FILE` set the run's summary is written when the agent settles,
with the same `UMWELT_RESULT` line on stdout — the same files and the same
line a `blit solve` leaves, so the same reader measures both. On the
bench that is `--agents pi-umwelt` in
[`bench/terminal_bench`](../bench/terminal_bench/), where the `PiUmweltAgent`
adapter drives `pi -p -e pi/umwelt.ts` inside the task container.
