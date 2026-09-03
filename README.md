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
| [`blit/`](blit/) | The reference runtime. An agent whose context is a set of app windows, not a message list: each turn is one single-shot completion over one rendered screen, so there is no transcript and nothing to compact. Owns the whole loop, and carries the benchmarks. |
| [`blit-desktop/`](blit-desktop/) | The person's view of the same windows. An Electron desktop that draws blit's screen as apps, in the order they are painted into the prompt, with the parts the budget could not afford faded. |
| [`pi/`](pi/) | The first guest runtime. blit's world inside [pi](https://github.com/earendil-works/pi-mono): pi's loop, TUI and session file, with every model call handed one rendered screen instead of the transcript. Imports `blit/src` directly; its import list is the boundary `core/` will be cut along. |

## Where it is going

Umwelt is the layer *above* a runtime: apps, state, the projection contract.
`blit` is the runtime that owns all of it, and the one the others are measured
against. The same apps are meant to run as guests inside harnesses somebody else
wrote — Claude Code, pi, dsh — each with its own loop and its own UI, and each
able to construct only as much of the agent's world as its host allows. How much
that is has been measured once, for Claude Code, in
[`harness-experiments/umwelt-plugin`](https://github.com/botiverse/harness-experiments/tree/main/umwelt-plugin);
that line shipped as at-wake session recycling in slock (RFC 058).

The shape this is moving towards, one commit at a time:

```
core/          workspace, apps, catalog, render, actions, syscalls
blit/          the reference runtime: loop and desktop in one package,
               plus a headless command for the bench
pi/            a pi extension, using pi's own UI
dsh/           a dsh plugin, using dsh's own UI
claude-code/   a Claude Code plugin
```

## History

`blit` began as `viewport` in
[harness-experiments](https://github.com/botiverse/harness-experiments) on
2026-08-08 and was carried here with its full history on 2026-09-03.
[`blit/JOURNEY.md`](blit/JOURNEY.md) tells the first week; the commit log tells
the rest.
