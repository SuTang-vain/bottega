# bench — viewport against a plain message list

Ten exercises from the [Aider polyglot
benchmark](https://github.com/Aider-AI/polyglot-benchmark) (Python track, which
is Exercism's practice set), run through two harnesses.

```sh
bash bench/setup.sh                         # clone the corpus into bench/.data
node bench/run.ts --harness viewport
node bench/run.ts --harness baseline
node bench/run.ts --harness viewport --runner docker   # pinned interpreter
```

## Why a baseline instead of the leaderboard

Comparing ten exercises against a published leaderboard figure over 225 would
measure mostly noise: different sample, different model, different edit format,
different scaffold. Running the **same model** on the **same tasks** under two
harnesses can only differ by the harness.

So [`baseline.ts`](baseline.ts) is a deliberately ordinary agent — full message
list kept forever, tool results appended verbatim, tools that name what they act
on (`edit_file(path, old, new)`). It is small on purpose: a fair floor, not a
good agent.

The protocol matches how the benchmark is usually run. The agent gets the
instructions and the stub; **the harness** runs the tests, since neither agent
has a shell; on failure the test output comes back as a second message and it
gets one more attempt. Scoring is by the tests, never by what the agent says.

## Result

claude-opus-5, 30-step cap, two attempts, tests on the host:

| | first try | after one retry | cost | steps (median) | peak prompt |
| --- | --- | --- | --- | --- | --- |
| baseline (message list) | **10/10** | **10/10** | $0.72 | 4 | 12.7k |
| viewport | 9/10 | 9/10 | $2.46 | 7 | 11.0k |

**The window harness is currently worse.** It solves one fewer exercise, costs
3.4× as much, and takes about twice as many steps. That is the honest early
signal, and the shape of it is more useful than the number.

### Where the extra steps go

The baseline reaches an edit in one call: `read_file(path)`, then
`write_file(path)`. viewport has to *navigate* to the same place — `files_select`
→ `files_open` → `editor_tab` — before any edit is possible. On an exercise with
two files and no ambiguity about which, that navigation buys nothing. The design
is paying for addressability it does not need here.

### The one failure

`phone-number` took 42 steps over two attempts and still failed, on a formatting
detail (`(223)-456-7890`) that was visible in the test file it was looking at.
Its journal shows what it actually spent those steps on:

```text
s33.1   editor_tab(tab=phone_number.py)
s34.1   editor_tab(tab=phone_number_test.py)
s35.1   editor_tab(tab=phone_number.py)
s36.1   editor_tab(tab=phone_number_test.py)
s37.1   editor_tab(tab=phone_number.py)
```

Ten steps alternating between two tabs — the same two-tab flip-flop this
experiment hit on its very first task, still unsolved. Two things follow, and
both are corrections to earlier conclusions:

- **The journal makes the loop visible without preventing it.** The complete
  call log was on screen, in call form, the whole time. It was credited earlier
  with letting `spec-fix` terminate; it is not sufficient on its own.
- **A rejected call gets repeated verbatim.** `editor_peek(lines=0)` — the old
  parameter name — was rejected with an explanation four times in one run, with
  the rejection visible both in the window and in the journal. Refusing to guess
  is still right, but for a renamed parameter it is not enough; accepting the
  old name would have been kinder than being correct at it four times.

### What this does not say

Ten exercises is a small sample and these are self-contained single-file tasks —
the case where a message list is at its strongest, because nothing ever needs to
leave the context. The claim viewport is built on (that bounded context wins over
long horizons) is not tested here at all: no run got past 12k tokens, so the
message list never had to grow into a problem. A fair test of that needs tasks
long enough for the transcript to hurt.
