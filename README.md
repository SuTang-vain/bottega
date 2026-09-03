# umwelt

An agent's world is small, constructed, and someone's responsibility.

Jakob von Uexküll's *Umwelt* is the world as it exists for one organism: the
subset of the surroundings it can perceive and act on. The same meadow is a
different world for the tick, the dog and the person walking through it. This
repository takes that seriously as a claim about agents. What is not in a window
does not exist for the agent, and the thing that decides what is in a window is
a separate concern from the thing that thinks.

[`UMWELT.md`](UMWELT.md) is the handoff that defines the idea, term by term,
and lists what the first runtime proved and what it cost to learn.

## What is here

| folder | what it is |
| --- | --- |
| [`core/`](core/) | The agent's world, as a package: windows, the apps that own them, the screen they are rendered into against a budget, and the two halves of a step around that screen. Nothing in it knows how a model is reached. Every runtime imports it; no runtime is imported by it. |
| [`blit/`](blit/) | The reference runtime, with its desktop. An agent whose context is a set of app windows, not a message list: each turn is one single-shot completion over one rendered screen, so there is no transcript and nothing to compact. Owns the whole loop, carries the benchmarks, and draws the same screen for a person as an Electron desktop ([`blit/desktop/`](blit/desktop/)), in the order the windows are painted into the prompt. |
| [`pi/`](pi/) | The first guest runtime. The same world inside [pi](https://github.com/earendil-works/pi-mono): pi's loop, TUI and session file, with every model call handed one rendered screen instead of the transcript. Its import list is what `core/` was cut along. |

## Where it is going

Umwelt is the layer *above* a runtime: apps, state, the projection contract.
`blit` is the runtime that owns all of it, and the one the others are measured
against. The same apps are meant to run as guests inside harnesses somebody else
wrote — Claude Code, pi, dsh — each with its own loop and its own UI, and each
able to construct only as much of the agent's world as its host allows. How much
that is has been measured once, for Claude Code, in
[`harness-experiments/umwelt-plugin`](https://github.com/botiverse/harness-experiments/tree/main/umwelt-plugin);
that line shipped as at-wake session recycling in slock (RFC 058).

The shape, and how far along it is:

```
core/          the world: workspace, apps, render, actions, syscalls, a step's halves   done
blit/          the reference runtime: loop and desktop in one package,
               plus a headless command for the bench                                   done
pi/            a pi extension, using pi's own UI                                       done
dsh/           a dsh plugin, using dsh's own UI
claude-code/   a Claude Code plugin
```

One pnpm workspace. `pnpm install` at the root links the packages; `pnpm -r
test` runs every suite.

## History

`blit` began as `viewport` in
[harness-experiments](https://github.com/botiverse/harness-experiments) on
2026-08-08 and was carried here with its full history on 2026-09-03.
[`blit/JOURNEY.md`](blit/JOURNEY.md) tells the first week; the commit log tells
the rest.
