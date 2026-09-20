# pi

bottega as a [pi](https://github.com/earendil-works/pi-mono) extension.

pi owns the loop, the terminal, the session file and the retries. This
extension owns what the model sees: before every call it discards pi's
transcript and hands over the rendered screen, the way bottega's own loop
does. The tools are core's, one per verb of every standard app and `app`
for an installed one; every step is recorded into the same kind of
workspace, frames and journal included. Nothing is configured here on
purpose: it exists to show the apps run under a loop that is not bottega's,
and to run them on a bench.

```sh
pnpm install            # at the workspace root; pi loads the TypeScript through jiti
pi -e hosts/pi/bottega.ts      # interactive
pi -p --model openrouter/anthropic/claude-haiku-4.5 -e hosts/pi/bottega.ts "make hello.txt say hi" < /dev/null
```

Three commands: `/bottega` says where the workspace is and how big the
screen is; `/screen` puts the agent's screen into the transcript; `/act
<app> <input>` is your hands on an app — `/act board add write the
changelog` lands on the board as yours and starts a turn for the agent to
look.

Every standard app is on, and Slack too when it has its token — set in the desktop, or `BOTTEGA_KEY_SLACK_TOKEN` in
the environment; `BOTTEGA_APPS` names the set exactly, which is how a bench
hands every runtime the same one. The workspace lives under
`~/.pi/agent/bottega/` (`PI_BOTTEGA_HOME` moves it), keyed by the project
directory and named after the pi session.

## What pi gives, and what it cannot

`context` fires before every model call and may replace the message list;
that is the whole trick. `before_agent_start` carries your prompt into the
chat window and swaps in core's system prompt. `turn_end` closes the step,
and when the world says the run is circling the extension aborts pi's run
and says why. Compaction is cancelled.

What pi keeps in its session file is a transcript for a person: prompts,
replies, tool rows. The model never sees it again, so pi's own context
percentage is about that file, not about the request.

On the bench this is `--agents pi-bottega` in
[`bench/terminal_bench`](../../bench/terminal_bench/): the same result file
and the same trajectory a `bottega solve` leaves, so one reader measures both.
