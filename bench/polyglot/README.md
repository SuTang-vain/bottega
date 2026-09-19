# bench — bottega against a plain message list

> **Status.** This A/B predates the Terminal-Bench comparison in
> [`../terminal_bench/`](../terminal_bench/), which is the live benchmark — where
> a harness change is measured now; this one is kept as a record. The numbers below are from the four-app configuration this runner still
> uses (`chat`, `files`, `editor`, `journal`) — deliberately not updated, since a
> new harness against an old baseline is not a comparison.

Ten exercises from the [Aider polyglot
benchmark](https://github.com/Aider-AI/polyglot-benchmark) (Python track, which
is Exercism's practice set), run through two harnesses.

```sh
bash bench/polyglot/setup.sh                # clone the corpus into bench/polyglot/.data
node bench/polyglot/run.ts --harness bottega
node bench/polyglot/run.ts --harness baseline
node bench/polyglot/run.ts --harness bottega --runner docker   # pinned interpreter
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

| | first try | after retry | steps | cost | peak prompt |
| --- | --- | --- | --- | --- | --- |
| baseline (message list) | 10/10 | 10/10 | 44 | $0.79 | 19.0k |
| bottega | 9/10 | **10/10** | 76 | $1.44 | **6.9k** |
| bottega, before actions named their object | 9/10 | 9/10 | — | $2.46 | 11.0k |

Correctness is now equal. Cost fell 41% and the peak prompt 37%, both from one
change: the agent stopped navigating, and the OS started deciding what to render.

### On the simplest tasks bottega is now the faster one

`pig-latin`, `transpose` and `book-store` take **3 steps against the baseline's
4**. The difference is a step the baseline spends and bottega does not: after an
edit the baseline reads the file back to see what it did, while bottega is
already being shown the region that changed. That is the state layer paying for
itself — the OS knew where the edit landed, so nobody had to ask.

### The step count is no longer comparable

bottega takes 76 steps to the baseline's 44, but much of that gap is work the
baseline structurally cannot do. From `bowling`'s journal:

```text
s7.1    write(path=bowling.py content=class BowlingGame: def __init…) → wrote bowling.py, 79 lines
s8.1    sh(command=cd … && python -m unittest …) → exit 0, 1 line(s) of output
s11.1   sh(command=cd … && python -m unittest …) → exit 0, 25 line(s) of output
s12.0   think All 31 tests pass.
```

It ran the tests itself, four times, and only then answered. The baseline has no
shell, so it writes and stops. Giving the baseline a shell is the obvious next
run and would make the comparison honest again; until then read that column as
"steps taken", not "steps needed".

### Token breakdown

The cost gap is not prompt length — bottega's prompts are *smaller*. It is cache
behaviour, and the split says so:

| | billed input | fresh | cache-write | cache-read |
| --- | --- | --- | --- | --- |
| baseline | 201k | 88 | 62k | 139k (69%) |
| bottega | 412k | 152 | **148k** | 264k (64%) |

bottega writes 2.4× as much cache. A message list grows, but its prefix is
stable, so nearly everything is a cheap read against what is already there.
bottega's screen is small and *changes every turn*, so it keeps paying to
re-cache it. This is the trade the design has always implied, now measured:
fewer tokens in the prompt, a worse ratio of them cheap.

### What this does not say

Ten exercises is a small sample and these are self-contained single-file tasks —
the case where a message list is at its strongest, because nothing ever needs to
leave the context. The claim bottega is built on (that bounded context wins over
long horizons) is not tested here at all: no run got past 12k tokens, so the
message list never had to grow into a problem. A fair test of that needs tasks
long enough for the transcript to hurt.
