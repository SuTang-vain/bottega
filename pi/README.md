# pi

blit as a [pi](https://github.com/earendil-works/pi-mono) extension.

pi owns the loop: the model call, the TUI, the session file, retries. This
extension owns what the model sees. Before every call it discards pi's
transcript and hands over one rendered screen of blit's windows, the way
`blit/src/loop.ts` does; the tools are blit's, registered under their own names;
each turn is recorded into the same workspace, frames and journal included.

```
pi -e pi/blit.ts      # from the workspace root
```

`/blit` says where the workspace is and how big the screen is. The workspace
lives under `~/.blit/`, keyed by the project directory, named after the pi
session id — the same store `blit list` reads.

## What pi gives, and what it cannot

- `context` fires before every model call and may replace the message list.
  That is the whole trick: the replacement is one user message, the screen.
- `before_agent_start` carries the person's prompt into the chat window and
  swaps in blit's system prompt.
- `turn_end` closes the step: the model's text and the actions its tools
  applied go to the journal and the frame.
- Compaction is cancelled. Nothing accumulates.

What pi keeps in its own session file is a transcript for a person: prompts,
replies, tool rows. The model never sees it again. `ctx.getContextUsage()` and
the footer's context percentage are therefore about the transcript, not the
request, and will not mean much here.

The replacement happens in memory, per call. It is not logged by pi.

## Running it

The extension imports `@umwelt/core/*.ts`. `pnpm install` at the workspace
root links it; pi loads TypeScript through jiti and follows the link. The
`package.json` here also pins the pi types for editors.

Headless, for a check: pi reads its prompt from stdin when stdin is not a
terminal, so close it —

```sh
pi -p --model openrouter/anthropic/claude-haiku-4.5 -e pi/blit.ts "make hello.txt say hi" < /dev/null
```

Headless is also where the runtime contract is honoured. Any runtime that takes
its steps through core's `beginStep` / `finishStep` is given two variables:
with `UMWELT_TRACE_DIR` set, every step is traced into that directory, and with
`UMWELT_RESULT_FILE` set, the run's summary — a `RunResult`, from
`core/src/record.ts` — is written there when the agent settles. They are the
same files `blit solve` leaves, so the same reader measures both, and the
reader cannot tell which runtime it was. That is how this extension runs on the
bench: `--agents pi-blit` in
[`bench/terminal_bench`](../bench/terminal_bench/README.md) is the
`PiBlitAgent` adapter driving `pi -p -e pi/blit.ts` inside the task container.
