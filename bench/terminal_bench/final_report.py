"""The whole of a benchmark night, as one page.

Not a summary. Everything that was measured and everything that had to be
measured twice, because the second kind is what a number this small is actually
made of: three separate failures today looked exactly like a harness getting a
task wrong, and between them they moved a three-way comparison by four points
before anyone read the right file.

Reads through `trials`, so it cannot disagree with the dashboard or the CSV.

    python3 final_report.py --stamp 0810-1834 --extra 0811 --out final.html
"""

from __future__ import annotations

import argparse
import html
import statistics
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path

import trials

HERE = Path(__file__).resolve().parent
#: The current build is reported beside the three harnesses rather than as an
#: arm, because that is the comparison being asked for — but it is one trial per
#: task against three, and every table that shows it says so.
NOW = "blit now"
AGENTS: list[str] = ["blit", "claude-code", "pi"]
COLOUR = {"blit": "vp", "claude-code": "cc", "pi": "pi", NOW: "now"}


def esc(text: object) -> str:
    return html.escape(str(text))


def load(stamps: list[str], jobs_dir: Path) -> list[trials.Trial]:
    """Every trial under any of the stamps, newest attempt of each kept last.

    Make-up runs land under their own timestamp, so a task can have more trials
    than it was asked for. They are kept in start order and the report takes the
    first three per (harness, task) — a re-run replaces a trial that was never
    scored, it does not add a fresh chance at a better score.
    """
    out: list[trials.Trial] = []
    for stamp in stamps:
        for job in sorted(jobs_dir.glob(f"{stamp}*")):
            if "oracle" in job.name:
                continue
            agent = job.name.split("-", 2)[-1]
            if trials.canonical(agent) not in AGENTS:
                continue
            for trial_dir in sorted(job.glob("*__*")):
                trial = trials.read_trial(trial_dir, agent)
                # A trial that was cut off mid-run is not a measurement of
                # anything: it has real tokens spent and no verdict, and it makes
                # whichever arm it lands in look cheaper and shorter than it is.
                if trial and trial.completed:
                    out.append(trial)
    return out


def scored(all_trials: list[trials.Trial]) -> dict[tuple[str, str], list[trials.Trial]]:
    """Up to three graded trials per (harness, task), in the order they ran."""
    grouped: dict[tuple[str, str], list[trials.Trial]] = defaultdict(list)
    for trial in all_trials:
        if trial.graded:
            grouped[(trial.agent, trial.task)].append(trial)
    return {key: value[:3] for key, value in grouped.items()}


def pct(n: float, d: float) -> str:
    return f"{100 * n / d:.1f}%" if d else "—"


def money(x: float) -> str:
    return f"${x:,.2f}"


def num(x: float) -> str:
    return f"{x:,.0f}"


# ────────────────────────────── page pieces ─────────────────────────────


def head(title: str) -> str:
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{esc(title)}</title>
<style>
:root{{
  color-scheme: light;
  --surface-0:#f4f4f2; --surface-1:#fcfcfb; --surface-2:#eeeeea; --line:#e3e2dd;
  --ink:#0b0b0b; --ink-2:#52514e; --ink-3:#87857e;
  --vp:#2a78d6; --cc:#eb6834; --pi:#1baf7a; --now:#7b53d4;
  --good:#0ca30c; --bad:#d03b3b; --warn:#c98a00;
}}
@media (prefers-color-scheme: dark){{ :root:not([data-theme="light"]){{
  color-scheme: dark;
  --surface-0:#111110; --surface-1:#1a1a19; --surface-2:#222220; --line:#31302c;
  --ink:#fff; --ink-2:#c3c2bd; --ink-3:#8b8a85;
  --good:#4ad14a; --bad:#ff6b6b; --warn:#e8b33a;
}}}}
*{{box-sizing:border-box}}
body{{margin:0;background:var(--surface-0);color:var(--ink);
  font:15px/1.65 ui-sans-serif,-apple-system,"SF Pro Text","PingFang SC",system-ui,sans-serif}}
main{{max-width:1180px;margin:0 auto;padding:56px 28px 120px}}
h1{{font-size:30px;line-height:1.25;margin:0 0 6px;letter-spacing:-.02em}}
h2{{font-size:20px;margin:56px 0 4px;letter-spacing:-.01em}}
h3{{font-size:15px;margin:28px 0 4px;color:var(--ink-2)}}
p{{margin:10px 0;color:var(--ink-2);max-width:74ch}}
.sub{{color:var(--ink-3);font-size:13px;margin:0 0 8px}}
.lede{{color:var(--ink);font-size:16px}}
table{{border-collapse:collapse;width:100%;margin:14px 0;font-size:13px}}
th,td{{text-align:left;padding:7px 10px;border-bottom:1px solid var(--line);white-space:nowrap}}
th{{font-weight:600;color:var(--ink-3);font-size:11px;letter-spacing:.06em;text-transform:uppercase}}
td.n,th.n{{text-align:right;font-variant-numeric:tabular-nums}}
tbody tr:hover{{background:var(--surface-2)}}
.wrap{{overflow-x:auto;border:1px solid var(--line);border-radius:10px;background:var(--surface-1)}}
.wrap table{{margin:0}}
.card{{background:var(--surface-1);border:1px solid var(--line);border-radius:10px;padding:16px 18px;margin:14px 0}}
.grid{{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));margin:16px 0}}
.stat{{background:var(--surface-1);border:1px solid var(--line);border-radius:10px;padding:14px 16px}}
.stat .k{{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--ink-3)}}
.stat .v{{font-size:26px;font-variant-numeric:tabular-nums;letter-spacing:-.02em;margin-top:2px}}
.stat .d{{font-size:12px;color:var(--ink-3);margin-top:2px}}
.vp{{color:var(--vp)}} .cc{{color:var(--cc)}} .pi{{color:var(--pi)}} .now{{color:var(--now)}}
.dot{{display:inline-block;width:9px;height:9px;border-radius:2px;vertical-align:baseline}}
.dot.vp{{background:var(--vp)}} .dot.cc{{background:var(--cc)}} .dot.pi{{background:var(--pi)}}
.dot.now{{background:var(--now)}}
.runs{{font-variant-numeric:tabular-nums;letter-spacing:.12em}}
.ok{{color:var(--good)}} .no{{color:var(--bad)}} .un{{color:var(--warn)}}
.bar{{height:7px;border-radius:4px;background:var(--surface-2);overflow:hidden;min-width:90px}}
.bar span{{display:block;height:100%}}
code{{font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--surface-2);
  padding:1px 5px;border-radius:4px}}
pre{{background:var(--surface-2);border:1px solid var(--line);border-radius:8px;padding:12px 14px;
  overflow-x:auto;font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--ink-2)}}
.note{{border-left:3px solid var(--warn);padding-left:14px;margin:16px 0;color:var(--ink-2)}}
.key{{border-left:3px solid var(--vp);padding-left:14px;margin:16px 0}}
footer{{margin-top:72px;padding-top:20px;border-top:1px solid var(--line);color:var(--ink-3);font-size:12px}}
</style></head><body><main>
"""


def stat(k: str, v: str, d: str = "", cls: str = "") -> str:
    return (
        f'<div class="stat"><div class="k">{esc(k)}</div>'
        f'<div class="v {cls}">{v}</div><div class="d">{esc(d)}</div></div>'
    )


def runs_cell(group: list[trials.Trial]) -> str:
    marks = []
    for t in group:
        if t.passed:
            marks.append('<span class="ok">✓</span>')
        else:
            marks.append('<span class="no">✗</span>')
    marks += ['<span style="color:var(--ink-3)">·</span>'] * (3 - len(group))
    return f'<span class="runs">{"".join(marks)}</span>'


def bar(fraction: float, colour: str) -> str:
    return (
        f'<div class="bar"><span style="width:{100 * fraction:.0f}%;background:var(--{colour})"></span></div>'
    )


# ─────────────────────────────── sections ───────────────────────────────


def arm_rows(specs: list[tuple[str, str, str]], jobs_dir: Path) -> list[tuple]:
    """(label, note, trials) for each arm, in the order given.

    A stamp may name several jobs, separated by `+`: an arm that was interrupted
    and picked up again is still one version of the harness, and splitting it
    into two rows would report the same code twice with half the evidence each.
    """
    rows = []
    for stamps, label, note in specs:
        found = [t for t in load(stamps.split("+"), jobs_dir) if t.agent == "blit"]
        if found:
            rows.append((label, note, found))
    return rows


def section_arms(rows: list[tuple]) -> str:
    """What each change to the harness did, on the runs that measured it.

    Deliberately not one league table: the arms did not all run the same tasks.
    Two of them are the whole suite and two are the six long tasks, and a number
    from one cannot be put beside a number from the other — reuse accumulates
    with turns, so a suite that mixes four-step tasks with forty-step ones reports
    no change when a change helped every long run. The `tasks` column is there so
    the reader can see which comparison is being invited.
    """
    if not rows:
        return ""
    out = [
        "<h2>What changed over the night, and how far each change moved things</h2>",
        "<p>Every row is a real run, not an estimate. <b>Do not compare scores across rows</b>: the top two rows "
        "are the whole 23-task suite, the rows below are the six most expensive long tasks. Cache reuse accumulates "
        "with turns, and averaging four-step tasks together with forty-step ones reports a change that helped "
        'every long run as "no change".</p>',
        '<div class="wrap"><table><thead><tr><th>change</th><th>tasks</th><th class="n">trial</th>'
        '<th class="n">pass@1</th><th class="n">cache reuse</th><th class="n">steps/run</th>'
        '<th class="n">cost/run</th><th>what it did</th></tr></thead><tbody>',
    ]
    for label, note, ts in rows:
        graded = [t for t in ts if t.graded]
        tok = Counter()
        for t in ts:
            tok.update(t.tokens)
        prompt = tok["fresh"] + tok["cache_read"] + tok["cache_write"]
        hit = tok["cache_read"] / max(1, prompt)
        tasks = len({t.task for t in ts})
        passed = sum(t.passed for t in graded)
        out.append(
            f'<tr><td><b>{esc(label)}</b></td><td class="n">{tasks}</td>'
            f'<td class="n">{len(ts)}</td>'
            f'<td class="n">{pct(passed, len(graded)) if graded else "—"}</td>'
            f'<td class="n">{100 * hit:.0f}%</td>'
            f'<td class="n">{statistics.mean([t.n_steps for t in ts]):.1f}</td>'
            f'<td class="n">{money(statistics.mean([t.cost for t in ts]))}</td>'
            f'<td style="white-space:normal;color:var(--ink-2)">{esc(note)}</td></tr>'
        )
    out.append("</tbody></table></div>")
    return "\n".join(out)


def section_arm_tasks(rows: list[tuple]) -> str:
    """Every task, under every version of blit that ran it.

    The aggregate table above cannot show what a mean is made of, and on this
    suite the mean is made of very unequal parts: six tasks cost more than the
    other seventeen put together, and a change that helps only those is invisible
    in a suite average. It is also the only way to see that a cache number moved
    on *every* task rather than on one — which is the difference between a
    structural change and a lucky run.
    """
    if not rows:
        return ""
    tasks = sorted({t.task for _, _, ts in rows for t in ts})
    out = [
        "<h2>Task by task, version by version (blit only)</h2>",
        "<p>Each cell is three lines: verdict, steps, cost with cache reuse. A blank means that version did not "
        "run the task. The middle two versions ran only the six most expensive long tasks, because cache reuse "
        "accumulates with turns, and averaging four-step tasks together with forty-step ones reads a change that "
        'helped every long run as "no change".</p>',
        '<div class="wrap"><table><thead><tr><th>task</th>',
    ]
    for label, _, _ in rows:
        out.append(f'<th class="n">{esc(label)}</th>')
    out.append("</tr></thead><tbody>")
    for task in tasks:
        cells = []
        for _, _, ts in rows:
            group = [t for t in ts if t.task == task]
            if not group:
                cells.append('<td class="n" style="color:var(--ink-3)">—</td>')
                continue
            graded = [t for t in group if t.graded]
            marks = (
                "".join(
                    f'<span class="{"ok" if t.passed else "no"}">{"✓" if t.passed else "✗"}</span>'
                    for t in graded
                )
                or '<span class="un">!</span>'
            )
            tok = Counter()
            for t in group:
                tok.update(t.tokens)
            prompt = tok["fresh"] + tok["cache_read"] + tok["cache_write"]
            hit = f"{100 * tok['cache_read'] / prompt:.0f}%" if prompt else "—"
            cells.append(
                f'<td class="n"><span class="runs">{marks}</span><br>'
                f'<span style="color:var(--ink-3)">{statistics.mean([t.n_steps for t in group]):.0f} steps</span><br>'
                f"{money(statistics.mean([t.cost for t in group]))} · "
                f'<span style="color:var(--ink-3)">{hit}</span></td>'
            )
        out.append(f"<tr><td>{esc(task)}</td>" + "".join(cells) + "</tr>")
    out.append("</tbody></table></div>")
    return "\n".join(out)


def section_paired(rows: list[tuple]) -> str:
    """First arm against last, on the tasks both actually ran.

    A suite mean across arms is not a comparison when the arms did not run the
    same tasks: the last arm here is missing the two most expensive tasks in the
    suite, which alone moves its mean by more than anything measured. Pairing is
    the only honest form.
    """
    if len(rows) < 2:
        return ""
    (first_label, _, first), (last_label, _, last) = rows[0], rows[-1]
    common = sorted({t.task for t in first} & {t.task for t in last})
    if not common:
        return ""

    def agg(ts):
        tok = Counter()
        for t in ts:
            tok.update(t.tokens)
        prompt = tok["fresh"] + tok["cache_read"] + tok["cache_write"]
        steps = sum(t.n_steps for t in ts)
        return (
            statistics.mean([t.n_steps for t in ts]),
            statistics.mean([t.cost for t in ts]),
            tok["cache_read"] / max(1, prompt),
            sum(t.cost for t in ts) / max(1, steps),
        )

    a = agg([t for t in first if t.task in common])
    b = agg([t for t in last if t.task in common])
    # Per-step cost is the number this work is actually about. Cost per *run*
    # mixes it with run length, and run length moves for reasons that have
    # nothing to do with the cache: db-wal-recovery went from 34 steps to 11
    # because a fix let it stop issuing a command that destroyed what another was
    # reading, and that alone drags a suite mean around.
    out = [
        f"<h2>First version against last, on the same {len(common)} tasks</h2>",
        "<p>A suite mean across versions does not hold: the last version never ran the suite's most expensive "
        "tasks, and that alone moves the mean by more than any change that was measured. Only pairs compare.</p>",
        '<div class="grid">',
        stat(
            "cost per step",
            f"{money(a[3])} → {money(b[3])}",
            f"down {100 * (1 - b[3] / max(1e-9, a[3])):.0f}% — the number this work actually moves",
            "vp",
        ),
        stat("cache reuse", f"{100 * a[2]:.0f}% → {100 * b[2]:.0f}%", "same tasks, same price card"),
        stat(
            "cost/run",
            f"{money(a[1])} → {money(b[1])}",
            f"down {100 * (1 - b[1] / max(1e-9, a[1])):.0f}% (includes the change in steps)",
        ),
        stat("steps/run", f"{a[0]:.1f} → {b[0]:.1f}", "not a general drop; see below"),
        "</div>",
        "<p><b>Do not read the steps cell as a result.</b> Task by task it is 4 down, 6 up, 11 about level. "
        "The mean is pulled down by db-wal-recovery (34 → 11 steps) and chess-best-move (36 → 20 steps), the "
        "tasks whose step counts were highest to begin with, and db-wal's shortening is the parallel-step "
        "fix's doing, nothing to do with the cache. Divide cost by steps and what is left is what this work "
        "bought.</p>",
        f'<p class="sub">{esc(first_label)} → {esc(last_label)}; '
        f"{len(common)} tasks, {len([t for t in first if t.task in common])} and "
        f"{len([t for t in last if t.task in common])} trials.</p>",
    ]
    return "\n".join(out)


def section_cache_chain() -> str:
    """The reasoning, including the two links that turned out to be wrong.

    Kept in the report rather than only in the repo because the shape of this
    investigation is the finding: three of the changes measured as *nothing* on
    their own, and two confident conclusions were falsified by the next
    measurement. A report that lists only what worked would teach the reader the
    opposite of what the night taught.
    """
    return """<h2>The cache reasoning chain, including the two links that were wrong</h2>
<p>On every API we can get, KV-cache reuse is <b>pure prefix</b>: from the first changed byte on, everything
after it is lost. So the whole matter is one question: within a screen, how many bytes at the front survive
untouched into the next turn.</p>

<h3>Done on its own, each thing measured as "no change"</h3>
<div class="wrap"><table><thead><tr><th>change</th><th>what it actually did</th><th class="n">hit rate</th></tr></thead><tbody>
<tr><td>Render debouncing</td><td>byte prefix 15% → 64%</td><td class="n">39% → 39%</td></tr>
<tr><td>Breakpoints at the shared prefix</td><td>all four breakpoints used</td><td class="n">38% → 38%</td></tr>
<tr><td><b>Breakpoints stop moving</b></td><td>97% of steps moved one → 11%</td><td class="n"><b>31% → 58%</b></td></tr>
</tbody></table></div>
<p>A stable prefix with no breakpoint on it is worth nothing; a breakpoint that moves is worth just as little.
The two together, and pinned, are worth a third of a long run's bill.</p>

<h3>Then it turned out the window itself was the wrong unit</h3>
<p>The editor holds several files and divides its budget among them; the terminal holds every command and
folds the old ones itself. Both are "window managers inside a window", and the one outside cannot see them.
One new command dirties the whole terminal, 55% of the screen: textbook false sharing, the unit of
invalidation far larger than the unit of change.</p>
<p>An earlier simulation gave 1.24×, and the idea was shelved. <b>That run measured half the proposal</b>:
it cut the recorded screens apart but left every piece in place, and the point of cutting is that the pieces
can then be <b>reordered</b>.</p>
<div class="wrap"><table><thead><tr><th>paint order</th><th class="n">median prefix</th><th class="n">relative</th></tr></thead><tbody>
<tr><td>today</td><td class="n">13.4%</td><td class="n">—</td></tr>
<tr><td>cut, not reordered</td><td class="n">16.6%</td><td class="n">1.24×</td></tr>
<tr><td>reordered, not cut</td><td class="n">15.8%</td><td class="n">1.18×</td></tr>
<tr><td><b>cut + least recently changed painted first</b></td><td class="n"><b>54.8%</b></td><td class="n"><b>4.09×</b></td></tr>
</tbody></table></div>
<p>1209 real turns, each screen reassembled under every policy. Either half alone is close to useless;
together they are 4×. That is the same shape as the table above, and the second time in this system that
measuring one factor in isolation read as "no effect".</p>

<div class="key"><p>So there are no panes any more: one window per file, one per command, one per search.
The three things the apps used to do each for themselves, the window manager now does for every window:
<b>yield</b> (shrink to one line when the budget runs short, instead of every window shrinking until none
is readable), <b>no bounce-back</b> (once yielded, stay yielded until the agent comes back to look;
otherwise a neighbour closing rewrites bytes the model has already read), <b>retire</b> (command windows
older than the 40th are dropped whole, only from the front, so the prefix is paid for once).</p></div>
<p>The price is a title bar per window, and that title bar is itself part of the gain:
<code>w7 terminal · $ pytest -q · exit 1</code> is written once when the command ends and never changes;
the old single terminal put the <b>command count</b> in its title bar, which changed on every command
while the scrollback behind it had not changed at all. Window numbers are assigned on open and never
reused, so closing w7 does not rename w8; a screen that renumbers itself invalidates itself from the
first moved window on.</p>"""


def section_headline(by: dict, holes: list[trials.Trial]) -> str:
    out = ["<h2>Scores</h2>"]
    out.append(
        "<p>Trials the grader never reached are not in the denominator; they were re-run, and those still "
        "failing after that are listed on their own in the next section.</p>"
    )
    # The comparison that survives unequal grader failures. Dropping a trial from
    # one harness's denominator and not another's is exactly how a three-way
    # comparison moved four points today before anyone opened the verifier log —
    # so also report the score on the tasks where all three were actually scored.
    everywhere = sorted(
        {
            task
            for task in {key[1] for key in by}
            if all(any(t.graded for t in by.get((agent, task), [])) for agent in AGENTS)
        }
    )
    out.append('<div class="grid">')
    for agent in AGENTS:
        group = [t for key, ts in by.items() if key[0] == agent for t in ts]
        if not group:
            continue
        passed = sum(t.passed for t in group)
        # Per task, not per trial: one harness ran three attempts at each task and
        # another ran one, and pooling the trials weights the task set differently
        # for each of them. Each task counts once, at its own pass rate.
        rates = []
        for task in everywhere:
            ts = [t for t in by.get((agent, task), []) if t.graded]
            if ts:
                rates.append(sum(t.passed for t in ts) / len(ts))
        detail = f"{passed}/{len(group)} trials"
        if rates:
            detail += f" · common tasks {100 * statistics.mean(rates):.1f}%"
        out.append(stat(agent, f"{pct(passed, len(group))}", detail, COLOUR[agent]))
    out.append("</div>")
    if everywhere:
        out.append(
            f"<p>The big number pools every trial each harness got a score on; the second line narrows to "
            f"<b>the {len(everywhere)} tasks every harness scored on</b>, with <b>one vote per task</b>. "
            f"Read them together, and the second line is the comparable one: the first three columns ran each "
            f"task three times and the last ran it once, so the pooled rate is weighted by each column's own "
            f"task mix rather than by task.</p>"
            f'<p class="note"><b>The last column is a single sample.</b> Flipping one task in 21 is 4.8 points, '
            f"so a few points between it and the first three columns is not a difference. What this column can "
            f'say is "nothing collapsed"; the cost rows are what was actually measured this time.</p>'
        )
    return "\n".join(out)


def section_matrix(by: dict, tasks: list[str]) -> str:
    out = [
        "<h2>Task by task</h2>",
        "<p>Each cell is three pass@1 runs. <span class='ok'>✓</span> passed, "
        "<span class='no'>✗</span> failed, <span style='color:var(--ink-3)'>·</span> no third run. "
        "Steps are the median; cost and cache are means. A green row is blit beating both others, a red row "
        "is blit losing to one of them.</p>",
        '<div class="wrap"><table><thead><tr><th>task</th>',
    ]
    for agent in AGENTS:
        out.append(f'<th><span class="dot {COLOUR[agent]}"></span> {esc(agent)}</th>')
    for agent in AGENTS:
        out.append(f'<th class="n">{esc(agent)} steps</th>')
    for agent in AGENTS:
        out.append(f'<th class="n">{esc(agent)} $</th>')
    for agent in AGENTS:
        out.append(f'<th class="n">{esc(agent)} cache</th>')
    out.append("</tr></thead><tbody>")
    for task in tasks:
        cells = []
        steps = []
        costs = []
        hits = []
        for agent in AGENTS:
            group = by.get((agent, task), [])
            cells.append(f"<td>{runs_cell(group)}</td>")
            steps.append(
                f'<td class="n">{int(statistics.median([t.n_steps for t in group])) if group else "—"}</td>'
            )
            costs.append(
                f'<td class="n">{money(statistics.mean([t.cost for t in group])) if group else "—"}</td>'
            )
            tok = Counter()
            for t in group:
                tok.update(t.tokens)
            prompt = tok["fresh"] + tok["cache_read"] + tok["cache_write"]
            hits.append(f'<td class="n">{f"{100 * tok['cache_read'] / prompt:.0f}%" if prompt else "—"}</td>')
        rates = {
            a: (sum(t.passed for t in by.get((a, task), [])) / max(1, len(by.get((a, task), []))))
            for a in AGENTS
        }
        mark = ""
        others = max(rates["claude-code"], rates["pi"])
        if rates["blit"] < others:
            mark = ' style="background:color-mix(in srgb, var(--bad) 7%, transparent)"'
        elif rates["blit"] > others:
            mark = ' style="background:color-mix(in srgb, var(--good) 7%, transparent)"'
        out.append(
            f"<tr{mark}><td>{esc(task)}</td>"
            + "".join(cells)
            + "".join(steps)
            + "".join(costs)
            + "".join(hits)
            + "</tr>"
        )
    out.append("</tbody></table></div>")
    return "\n".join(out)


def section_cost(by: dict) -> str:
    out = [
        "<h2>Cost and tokens</h2>",
        "<p>The three harnesses' own bills cannot be compared: pi's price list predates this model and reports "
        "about an eighth of the real figure. The table below is recomputed from raw tokens on one price card. "
        "Opus 5: input $5/M, output $25/M, cache read $0.5/M, <b>cache write $6.25/M</b>.</p>",
        '<p><b>The headline metric is "input cost per step"</b>, not cache hit rate. The latter puts "wrote a '
        'cache that is never read" and "fresh tokens that had to be paid for" in the same denominator: over a '
        'change that halved the cost per step, it moved only from 64% to 66%. "$/run" mixes in the change in '
        "steps, and steps move for reasons unrelated to the cache.</p>",
        '<div class="wrap"><table><thead><tr><th>harness</th>'
        '<th class="n">steps/run</th><th class="n">cache read/step</th><th class="n">cache write/step</th>'
        '<th class="n">fresh/step</th><th>cache hit</th>'
        '<th class="n">input $/step</th><th class="n">real $/run</th>'
        '<th class="n">reported $/run</th></tr></thead><tbody>',
    ]
    for agent in AGENTS:
        group = [t for key, ts in by.items() if key[0] == agent for t in ts]
        if not group:
            continue
        n = len(group)
        tok = Counter()
        for t in group:
            tok.update(t.tokens)
        prompt = tok["fresh"] + tok["cache_read"] + tok["cache_write"]
        hit = tok["cache_read"] / max(1, prompt)
        steps = max(1, sum(t.n_steps for t in group))
        per_step = (tok["fresh"] * 5.0 + tok["cache_read"] * 0.5 + tok["cache_write"] * 6.25) / 1e6 / steps
        out.append(
            f'<tr><td><span class="dot {COLOUR[agent]}"></span> {esc(agent)}</td>'
            f'<td class="n">{steps / n:.1f}</td>'
            f'<td class="n">{num(tok["cache_read"] / steps)}</td>'
            f'<td class="n">{num(tok["cache_write"] / steps)}</td>'
            f'<td class="n">{num(tok["fresh"] / steps)}</td>'
            f'<td>{bar(hit, COLOUR[agent])}<span class="d">{100 * hit:.0f}%</span></td>'
            f'<td class="n"><b>${per_step:.4f}</b></td>'
            f'<td class="n">{money(sum(t.cost for t in group) / n)}</td>'
            f'<td class="n" style="color:var(--ink-3)">{money(sum(t.reported_cost for t in group) / n)}</td></tr>'
        )
    out.append("</tbody></table></div>")
    return "\n".join(out)


def section_holes(all_trials: list[trials.Trial]) -> str:
    holes = [t for t in all_trials if not t.graded]
    by_reason: Counter = Counter(t.why_ungraded for t in holes)
    by_agent: Counter = Counter(t.agent for t in holes)
    out = [
        "<h2>Measurement integrity</h2>",
        "<p class='lede'>Three kinds of failure today looked exactly like \"the harness got the task wrong\", "
        "and they were spread unevenly across the three harnesses, so they distort the comparison directly.</p>",
    ]
    out.append(
        '<div class="card"><table><thead><tr><th>failure</th><th>looked like</th><th>where the truth was</th></tr></thead><tbody>'
        "<tr><td>docker address pool exhausted</td><td>claude-code handing in 68 zeros in 13 minutes</td>"
        "<td>harbor's stderr; killed runs left 15 zombie networks holding all 30 /24s</td></tr>"
        "<tr><td>grader could not install its environment over the network</td><td>13 trials at <code>reward: 0.0</code></td>"
        "<td><code>verifier/test-stdout.txt</code>: pytest never ran</td></tr>"
        "<tr><td>agent never received the task</td><td>pi at 0/3 on one task</td>"
        "<td><code>n_input_tokens == 0</code>; an instruction starting with <code>-</code> was taken as an option</td></tr>"
        "</tbody></table></div>"
    )
    if holes:
        out.append(f"<h3>{len(holes)} trials still unscored at the end</h3>")
        out.append(
            '<div class="wrap"><table><thead><tr><th>harness</th><th>task</th><th>reason</th></tr></thead><tbody>'
        )
        for t in sorted(holes, key=lambda t: (t.agent, t.task)):
            out.append(
                f"<tr><td>{esc(t.agent)}</td><td>{esc(t.task)}</td>"
                f'<td class="un">{esc(t.why_ungraded)}</td></tr>'
            )
        out.append("</tbody></table></div>")
        out.append(f"<p>By harness: {esc(dict(by_agent))}; by reason: {esc(dict(by_reason))}.</p>")
    else:
        out.append("<p>After the re-runs, the grader reached every trial.</p>")
    return "\n".join(out)


def section_tools(by: dict) -> str:
    tools: Counter = Counter()
    steps = calls = 0
    for key, group in by.items():
        if key[0] != "blit":
            continue
        for t in group:
            tools.update(t.tools)
            steps += t.n_steps
            calls += t.n_calls
    if not tools:
        return ""
    out = [
        "<h2>Which tools blit used</h2>",
        f"<p>{num(calls)} calls over {num(steps)} steps, {calls / max(1, steps):.2f} per step on average.</p>",
        '<div class="wrap"><table><thead><tr><th>tool</th><th class="n">calls</th>'
        '<th class="n">share</th><th></th></tr></thead><tbody>',
    ]
    top = tools.most_common()
    biggest = top[0][1] if top else 1
    for name, count in top:
        out.append(
            f'<tr><td><code>{esc(name)}</code></td><td class="n">{num(count)}</td>'
            f'<td class="n">{pct(count, calls)}</td><td>{bar(count / biggest, "vp")}</td></tr>'
        )
    out.append("</tbody></table></div>")
    zero = [
        t
        for t in ("grep", "glob", "ls", "scroll_window", "resize", "focus", "screen_budget")
        if not tools.get(t)
    ]
    if zero:
        out.append(
            f"<p class='note'>Never called once: {' '.join(f'<code>{esc(t)}</code>' for t in zero)}. "
            "A tool existing is not a tool being used; these pay tokens in the schema every turn.</p>"
        )
    return "\n".join(out)


def section_trials(all_trials: list[trials.Trial]) -> str:
    out = [
        "<h2>Appendix: every trial</h2>",
        '<div class="wrap"><table><thead><tr><th>harness</th><th>task</th><th>verdict</th>'
        '<th class="n">steps</th><th class="n">calls</th><th class="n">input tok</th>'
        '<th class="n">output tok</th><th>cache hit</th><th class="n">real $</th>'
        '<th class="n">wall s</th><th class="n">peak prompt</th></tr></thead><tbody>',
    ]
    for t in sorted(all_trials, key=lambda t: (t.task, t.agent)):
        verdict = (
            '<span class="ok">pass</span>'
            if t.passed
            else ('<span class="un">unscored</span>' if not t.graded else '<span class="no">fail</span>')
        )
        if t.timed_out:
            verdict += ' <span class="un">(timed out)</span>'
        out.append(
            f'<tr><td><span class="dot {COLOUR.get(t.agent, "vp")}"></span> {esc(t.agent)}</td>'
            f"<td>{esc(t.task)}</td><td>{verdict}</td>"
            f'<td class="n">{t.n_steps or "—"}</td><td class="n">{t.n_calls or "—"}</td>'
            f'<td class="n">{num(t.prompt_tokens)}</td><td class="n">{num(t.tokens["output"])}</td>'
            f'<td class="n">{100 * t.cache_hit:.0f}%</td><td class="n">{money(t.cost)}</td>'
            f'<td class="n">{t.wall_s:.0f}</td><td class="n">{num(t.peak_prompt) if t.peak_prompt else "—"}</td></tr>'
        )
    out.append("</tbody></table></div>")
    return "\n".join(out)


def build(all_trials: list[trials.Trial], notes: str, arms: list[tuple] | None = None) -> str:
    by = scored(all_trials)
    tasks = sorted({key[1] for key in by})
    total_cost = sum(t.cost for t in all_trials)
    total_steps = sum(t.n_steps for t in all_trials)

    parts = [head("blit final benchmark · Terminal-Bench 2.0")]
    parts.append("<h1>blit / claude-code / pi</h1>")
    parts.append(
        f'<p class="sub">Terminal-Bench 2.0 · {len(tasks)} tasks · 3 pass@1 per task per harness · '
        f"openrouter/anthropic/claude-opus-5 · generated {datetime.now():%Y-%m-%d %H:%M}</p>"
    )
    parts.append(
        f'<div class="grid">{stat("trials", num(len(all_trials)))}'
        f"{stat('steps', num(total_steps))}"
        f"{stat('total cost (one price card)', money(total_cost))}"
        f"{stat('tasks', num(len(tasks)))}</div>"
    )
    parts.append(section_headline(by, [t for t in all_trials if not t.graded]))
    parts.append(section_matrix(by, tasks))
    if arms:
        parts.append(section_arms(arms))
        parts.append(section_paired(arms))
        parts.append(section_arm_tasks(arms))
        parts.append(section_cache_chain())
    parts.append(section_cost(by))
    parts.append(section_holes(all_trials))
    parts.append(section_tools(by))
    if notes:
        parts.append(notes)
    parts.append(section_trials(all_trials))
    parts.append(
        "<footer>Generated by <code>final_report.py</code>; every number passed through <code>trials.py</code>, "
        "so this page, the live dashboard and the CSV cannot disagree about the same run.</footer>"
    )
    parts.append("</main></body></html>")
    return "\n".join(parts)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--stamp", action="append", required=True, help="job prefix; repeatable")
    ap.add_argument("--jobs-dir", default=str(HERE / "jobs"))
    ap.add_argument("--notes", default="", help="an HTML fragment to splice in before the appendix")
    ap.add_argument(
        "--now",
        default="",
        metavar="STAMP",
        help="a blit job to report as a fourth harness column, the current build",
    )
    ap.add_argument(
        "--arm",
        action="append",
        default=[],
        metavar="STAMP:LABEL:NOTE",
        help="a blit-only job to report as one arm of the night's work; repeatable",
    )
    ap.add_argument("--out", default=str(HERE / "final.html"))
    args = ap.parse_args()

    found = load(args.stamp, Path(args.jobs_dir))
    if args.now:
        AGENTS.append(NOW)
        for trial in load([args.now], Path(args.jobs_dir)):
            if trial.agent == "blit":
                trial.agent = NOW
                found.append(trial)
    if not found:
        raise SystemExit(f"no trials under {args.stamp}")
    notes = Path(args.notes).read_text() if args.notes and Path(args.notes).exists() else ""
    specs = []
    for spec in args.arm:
        stamp, _, rest = spec.partition(":")
        label, _, note = rest.partition(":")
        specs.append((stamp, label or stamp, note))
    Path(args.out).write_text(build(found, notes, arm_rows(specs, Path(args.jobs_dir))))
    graded = [t for t in found if t.graded]
    print(f"{len(found)} trials ({len(graded)} graded) → {args.out}")


if __name__ == "__main__":
    main()
