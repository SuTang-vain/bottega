# What the cache actually pays for

bottega spent $1.53 a run against claude-code's $1.26, while sending **a third
as many tokens**. The whole of that inversion is one number: claude-code reuses
97% of its input from cache, bottega 39%. A cache write costs 12.5× a cache
read, so the harness that repaints its prompt pays an order of magnitude more for
the same tokens than the one that appends to it.

This is what was measured, what was ruled out, and what was changed.

## Reuse is prefix-only, everywhere we can reach

Not "mostly" — structurally. A token's key and value are a function of every
token before it, because attention is causal, so nothing in the middle of a
prompt can be reused on its own.

The "block-level" caches people mention are a storage detail, not a matching one.
vLLM's automatic prefix caching and SGLang's RadixAttention hash KV in blocks of
16 tokens, but each block's hash includes its predecessors', so a hit still
requires every earlier block to match. PagedAttention's blocks are an allocation
unit. Non-prefix reuse does exist in research — CacheBlend recomputes the tokens
whose cross-attention deviates most and reuses the rest; Prompt Cache encodes
modules position-independently; Block-Attention trains the mask to allow it — and
none of it is exposed by a commercial API.

The commercial APIs differ only in how a prefix is *declared*:

| provider | mechanism | what we must do |
|---|---|---|
| Anthropic | explicit `cache_control`, ≤4 breakpoints | mark where the stable prefix ends |
| OpenAI | automatic, 1024-token granularity | nothing — but keep the prefix byte-stable |
| Gemini | explicit cached-content objects | hand it the prefix |
| DeepSeek | automatic | nothing |

The common denominator is a byte-stable prefix, not a marker. So the render layer
should say *where the stable part ends* and let each provider adapter use that
fact its own way.

## The prefix was 13%, and the reason was not subtle

Across 1209 turns of the 23-task baseline, the longest common prefix between one
turn's screen and the next was 13% of the screen (median; 20% mean), and it
**shrank as runs went on** — by step 10 the median was 6%.

Where it ended:

| segment | share of breaks | share of screen |
|---|---|---|
| terminal | 74% | 55% |
| editor | 16% | 12% |
| status line | 8% | 1% |
| files | 1% | 1% |

Three measurements had to be thrown away before this one was right: comparing
`*.prompt.txt` against `*.response.md` because both sort to the same step number,
attributing breaks to a window that was merely first in the emitted string, and
reading the trace's `prefix_share` without noticing it disagreed. The numbers
above are the ones that reconcile with `prefix_share` recorded independently by
the loop.

## Attention has locality, and the ordering already used it

The window the agent changed on one step is the window it changes on the next
**94% of the time** (1044 of 1114 transitions). `paintOrder` sorts
least-recently-changed first, so the hot window is already last and the quiet
ones are already in front. That design was right and is not the problem.

The problem is that being last does not help when you are 55% of the screen.

## Two candidate fixes, measured and rejected

Both were evaluated by replaying the recorded screens under each policy — a
permutation of text that already exists, so it can be computed rather than run.

**Reordering** so every volatile window sits behind every quiet one: 13.4% →
16.6%, a 1.24× that costs nothing and buys little, because what sits in front of
the terminal is only a fifth of the screen.

**Making every pane a window**, so the window manager orders commands and files
instead of the apps: **worth nothing at all**. The terminal already emits its
commands oldest-first, which is already the order a cache wants; giving the
ordering job to the window manager changes no bytes. Its case is uniformity, not
cost.

## What was actually wrong: windows rewriting what they had already shown

Four changes, all of the same shape — never rewrite text the model has been given.

1. **A folded command stays folded.** The terminal re-decided every turn which
   commands showed in full, from that turn's budget, so a new command could push
   an older one to a summary and rewrite it.

2. **Title bars lost `~cost/budget` and `FOCUS`.** Budgets are reallocated every
   render, so one window's demand moving rewrote every other window's title — and
   a title sits in front of its own content. Both fields informed `resize`,
   `screen_budget`, `scroll_window` and `focus`, which were called **zero times
   each across 2019 tool calls**.

3. **The editor stopped naming the current file in its title**, stopped counting
   files there, and dropped the `*` on the current pane. Reading six files in turn
   drove the prefix from 19% down to 5%; it now rises from 19% to 78%.

4. **The status line moved to the end.** It carries the step number, so it
   changes by construction, and it sat between the packed windows and the docked
   ones — notes, tasks and the journal could never be reused however still they
   held.

The editor also gained the terminal's folding rule for real budget pressure:
files that cannot be afforded fold to a line naming them, permanently, rather
than everyone shrinking to a sliver. Three whole files and three labels beat six
slivers, and a label never moves again. Reading a folded file unfolds it — the
agent's own action may cost a repaint, budget arithmetic may not.

On a scripted session of 24 mixed steps the reusable prefix went from **46% to
73%**, and every remaining break now lands on the window the agent actually
changed, which is the floor.

## A better prefix did not pay, and the reasoning that said it would was wrong

pi-ai places `cache_control` on the system prompt, the last tool definition, and
the last text block of the last message — one breakpoint, at the very end of the
conversation. Our screen was one text block, so the marker sat behind the whole
screen.

At the time this looked survivable, on the following arithmetic:

```
steps                    1,278
cache_read total         8,659,930
system+tools alone       6,055,164   (1278 × 4,738)
excess                  +2,604,766
```

Two and a half million tokens more than system and tools alone were being read
from cache, so — the argument went — the screen's prefix must be getting reused
even without a breakpoint there.

**It was not.** The full 23-task suite run against the improved rendering settled
it: the byte-identical prefix rose from 15% of the screen to **64%**, and the
cache hit rate stayed at **39%**, with cost up 5%. The excess above has another
explanation — the one-hour cache matching screens that were wholly identical to
an earlier turn — and none of it was partial-prefix reuse.

The lesson is the one this document keeps relearning: reuse is checked *at
breakpoints*, not wherever the bytes agree. A stable prefix with no breakpoint at
its end is worth exactly nothing, however long it is.

## The breakpoint, and what it was worth

pi-ai marks three places and Anthropic allows four, so the screen now ships as
two text blocks split at the byte prefix it shares with the previous turn, with
the spare breakpoint on the first. That number was already computed every step
for `prefixShare` — recorded, and never used.

Byte granularity, not window granularity. A window that changed is volatile in
its entirety, but the terminal changes on nearly every step while 90% of its
bytes do not; on one session a window-level split captured 32% of the screen
where the byte split captured 64%.

Verified on the wire rather than by reasoning, because the reasoning had been
wrong twice by then:

```
step 2:  cache_control appears 4 times     (system, last tool, our block, pi-ai's)
   user block 0: 20,890 chars  ← breakpoint
   user block 1:     646 chars
```

Paired by task and grouped by run length, which is the only way to read this —
reuse accumulates with turns, so a suite that mixes four-step tasks with
forty-step ones reports no change when a change helped every long run:

| run length | baseline | render fixes | + breakpoint |
|---|---|---|---|
| short (<10 steps) | 73% | 68% | 67% |
| medium (10–25) | 65% | 64% | 61% |
| **long (≥25)** | **26%** | 27% | **35%** |

The gain is entirely on long runs, which is where the money is: those cost $3–6
each against $0.13–0.46 for the short ones.

Cost per run must be read with care. db-wal-recovery went from $3.46 to $0.28
across these arms and most of that was not caching at all — the parallelism fix
let it finish in 8 steps instead of flailing for 28. The hit rate is the clean
signal; cost tracks run length, and run length moves for its own reasons.

### Holding it still is what actually worked

Marking at the shared prefix moved the breakpoint on **97% of steps** (82% up,
15% down), so every turn wrote an entry at an offset the next turn never asked
about. A cache is hit when the same prefix is requested *twice*, and it never
was. The mark is now sticky: it stays until the screen disagrees with it, drops
when the prefix shrinks beneath it, and climbs only when there is half again as
much to be had.

Measured on the six longest tasks — the ones that cost \$1.40 to \$6.20 a run, so
the only ones where this is worth anything:

| task | baseline | moving mark | sticky mark |
|---|---|---|---|
| chess-best-move | 26% | 18% | **53%** |
| cobol-modernization | 38% | 47% | **62%** |
| db-wal-recovery | 32% | 60% | **71%** |
| largest-eigenval | 23% | 27% | **55%** |
| polyglot-c-py | 55% | 55% | **64%** |
| raman-fitting | 32% | 36% | **60%** |
| **all six** | **31%** | 29% | **58%** |

Cache writes per run fell 42% and cost went from \$3.54 to \$2.31, at 29.9 steps
against 30.7 — so this is the same work bought more cheaply, not less work.

The three changes are only worth anything together, and each on its own measured
as nothing:

| | what changed | hit rate |
|---|---|---|
| render de-churn | byte prefix 15% → 64% | 39% → 39% |
| breakpoint at the shared prefix | all four breakpoints used | 38% → 38% |
| **breakpoint held still** | offset moved on 97% of steps → 11% | **31% → 58%** |

A stable prefix with no breakpoint on it is worth nothing. A breakpoint that
moves is worth nothing. The two together, held still, are worth a third of the
bill on long runs.

### A threshold that was wrong

The split only happened when the shared prefix exceeded `MIN_CACHE_BLOCK`, set to
4000 *characters* — about 1000 tokens. Anthropic will not cache a block below
**1024 tokens**, so measured over 140 steps of the verification run, **39% of the
breakpoints were placed on blocks too small to be cached at all**. They were
wasted rather than harmful, but those steps got nothing. It is 4800 characters
now: the minimum plus a margin, because the character-to-token ratio is an
estimate and a breakpoint that just misses is worth exactly as much as one that
misses by a mile.

### The window was the wrong unit

Everything above treats a window as the thing that changes. Two of them were not
windows at all. The editor held several files and split its own budget between
them; the terminal held every command and folded its own old ones to a line.
Both were window managers inside a window, and both were invisible to the one
outside — which is what made the numbers above as good as they could get and no
better. A 55%-of-screen terminal marked dirty by one appended command is false
sharing, in exactly the cache-line sense: the unit of invalidation is far larger
than the unit of change.

An earlier simulation of "make every pane a window" measured **1.24×** and the
idea was dropped. That test was too narrow. It cut the recorded screens into
pieces and left each piece where it sat, which is only half the proposal — the
half with no value in it. The pieces are worth cutting because the window manager
can then *order* them, and ordering is worth doing because there is then
something small to put last:

| paint order | median prefix | vs today |
|---|---|---|
| as-is | 13.4% | — |
| split only, pieces left in place | 16.6% | 1.24× |
| reorder only, nothing split | 15.8% | 1.18× |
| **split and reordered least-recently-changed first** | **54.8%** | **4.09×** |

Measured the same way as everything else here: 1209 recorded turns, re-emitted
under each policy. Neither half is worth anything without the other, which is the
same shape as the three render/breakpoint changes above, and the second time an
isolated test of one factor in this system has read as "no effect".

So there are no panes. One file, one window; one command, one window; one search,
one window. What each app used to do for itself, the window manager now does for
all of them:

- **standing down** — a window too poor to render usefully collapses to one line
  that says what is behind it and how to get it back, instead of every window
  shrinking together until none of them is legible. This is `min-content` and
  `visibility: collapse`, which flexbox has and this layout did not.
- **staying down** — and it stays collapsed until the agent goes back to it.
  Deciding afresh each render meant a window sprang open when a neighbour closed,
  rewriting text the model had already been shown in a window it never touched.
  The way back is `focus`, not damage: a collapsed window renders one line, so
  its hash stops changing, and anything keyed on damage would leave it collapsed
  forever while its own line promised otherwise.
- **retiring** — nothing but the agent: a window manager knows how long ago
  a window changed and nothing about whether the agent is done with it, so
  `close terminal` puts the lot down and no count does it silently.

The title bars are the price and they are also part of the payment. `w7 terminal
· $ pytest -q · exit 1` is written when the command finishes and never rewritten;
the old single terminal put a *count* of commands in its bar, which moved on
every command, in front of a scrollback that had not changed at all. The window
name is assigned when the window opens and never reused, so closing `w7` does not
renumber `w8` — a screen that renumbers its windows invalidates itself from the
first one that moved.

### The breakpoint we were paying for and never using

Everything above is about *where the bytes stop matching*. None of it asks what
the four breakpoints were actually spent on, and one of them was being spent on
the worst possible place.

pi-ai marks the last text block of the last user message — the shape that makes a
growing conversation cache itself, and the reason claude-code reaches 97% without
trying. Once the screen is split at its stable prefix, that block is the
**volatile tail**: the part that is different next turn by construction. So every
request wrote a cache entry ending there, and every one of those entries was read
exactly zero times.

The arithmetic has no case in which that wins. A write costs 12.5x a read, and
1.25x simply sending the same tokens uncached — so an entry has to be read at
least twice before marking it beats not marking it, and this one could never be
read once. Measured over 486 long-run steps it was **5,980 tokens written per
step against a 3,984-token screen**, and 71% of the entire bill:

| | tokens | $/M | cost | share |
|---|---|---|---|---|
| cache_read | 4.85M | 0.50 | \$2.43 | 8% |
| **cache_write** | **3.59M** | **6.25** | **\$22.47** | **71%** |
| fresh | 1K | 5.00 | \$0.01 | 0% |
| output | 277K | 25.00 | \$6.92 | 22% |

An explicit breakpoint now wins over the automatic one, and the tail carries
none. On cobol-modernization, writes go to zero from step four and stay there.

### Then the stickiness had to be undone, because its premise was gone

Holding the mark still was the change that made caching work at all — and it was
right *while the tail was being written anyway*. A mark that stayed put cost
nothing extra then. With no breakpoint on the tail, everything past the mark is
billed as fresh on every step, and the same run showed the mark freezing at step
three while fresh input climbed 1,158 → 4,268 tokens a step.

So the mark moves again, and there are two of them. The **deep** mark is the entry
already held: a floor, so a screen that shrinks past the near mark costs one block
instead of everything. The **near** mark goes as far as the screens agree and
advances whenever the delta is worth a block. Writing that delta costs 1.25x
sending it fresh once and saves 0.9x of it on every step after, so it repays in
under two steps.

| cobol-modernization | write/step | read/step | fresh/step | input \$/step |
|---|---|---|---|---|
| before | 6,493 | 7,329 | 2 | \$0.0563 |
| no breakpoint on the tail | **0** | 11,731 | 2,966 | \$0.0326 |
| **+ two breakpoints** | **0** | 11,746 | 2,750 | **\$0.0277** |

Half the input cost of a step, on a task that still passes. Note what `cache hit`
does across those rows — 64% to 66%, almost nothing — because that ratio counts
reads against reads plus writes plus fresh, and cannot tell "wrote 6K it will
never read" from "paid fresh for 3K it needed". **Cost per step is the only
honest number here**, and it was not the one this document was tracking.

## What is left

The biggest structural item is unchanged: the agent's whole context is replaced
each turn rather than appended to, which is what lets claude-code reach 97% with
no cleverness at all. Whether a window manager can be append-only
without giving up the thing that makes it a window manager is the open question.
