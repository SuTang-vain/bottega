# Detecting a melt: three signals that do not work

Three runs on the 2.0 suite went to 60–95 steps and failed, at $7–13 each — more
than every other trial combined. All three ran to their own `done`, so nothing
stopped them. The two guards that exist both missed:

- `idleSteps` asks whether *anything* changed. Something always did.
- `stall` asks whether the same `(tool, args, note)` recurred. The agent varied
  its commands every time, so every call looked new.

The obvious next move is a third guard on "no progress". Finding a signal for
that turned out to be harder than it looks, and three plausible ones were
measured against 17 real trajectories and rejected. Recording them so the next
attempt starts further along.

## 1. Screen novelty — rejected

*Hypothesis: a melting agent stops learning anything, so few lines on screen are
new.* Measured as lines not seen in the previous 6 screens.

| trial | steps | longest low-novelty run | median new lines | |
| --- | --- | --- | --- | --- |
| polyglot-c-py | 95 | 11 | 10 | FAIL |
| chess-best-move | 60 | **2** | **34** | FAIL |
| sqlite-with-gcov | 27 | 4 | 14 | PASS |

It catches polyglot and completely misses chess, whose melt had *more* novelty
than most passing runs. The agent was not starved of information; it was getting
plenty and not converging on it. The hypothesis is simply wrong about what a
melt is.

## 2. Consecutive command failures — rejected

*Hypothesis: motion without progress means commands that keep failing.* Measured
as the longest run of steps whose `sh` calls all exited non-zero.

chess-best-move's melt: **1 non-zero exit in 59 commands**. Agents wrap commands
in `2>&1`, `|| true`, and scripts that catch their own exceptions and print a
traceback while exiting 0. The exit code says whether the shell was happy, not
whether the agent was.

## 3. Recurring terminal output — rejected

*Hypothesis: if the same output keeps being re-emitted, the agent is going in
circles — and this needs no idea of what an error looks like.* Measured as the
longest run of consecutive screens sharing a specific terminal line.

The number came out at `steps - 1` for every trial, pass and fail alike. The
premise was wrong: the terminal buffer does not scroll far enough to evict
anything, so a line from step 1 is still there at step 60 without having
recurred at all.

## What did separate, and why it was still not used

The longest run of steps showing the *same error text* does separate: 38, 34 and
22 for the three melts against 15 and 11 for the two passing runs that came
closest. But it needs a list of what an error looks like (`Traceback`, `error:`,
`FAILED`, …), the margin between 22 and 15 is thin, and the sample is 17 runs.
A guard built on it would be a threshold fitted to this suite — which is the
thing to avoid, and it would need maintenance forever.

## What to try next

- **Ask the agent, not the screen.** The tasks window already holds acceptance
  criteria. "No task has changed state in N steps while the agent keeps acting"
  is a progress signal the design already owns. It depends on the agent using
  tasks, which is a prompt problem and therefore fixable.
- **Note that stopping early does not help pass rate.** A melt guard converts a
  failure at 60 steps into a failure at 20. It saves money and step count; it
  rescues nothing. Making the persistent failure *more salient* — so the agent
  changes strategy rather than being stopped — is the intervention that could
  change an outcome.
