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
NOW = "viewport 现在"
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
<html lang="zh"><head><meta charset="utf-8">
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
    no change when a change helped every long run. The `题目` column is there so
    the reader can see which comparison is being invited.
    """
    if not rows:
        return ""
    out = [
        "<h2>这一夜改了什么，各改动量到了什么</h2>",
        "<p>每一行是一次真跑，不是估算。<b>不要跨行直接比分数</b>：上面两行是整套 23 题，"
        "下面几行是最贵的 6 道长题——缓存复用随轮数累积，把四步的题和四十步的题混在一个平均里，"
        "会让一个帮到了每一次长跑的改动报告为「没有变化」。</p>",
        '<div class="wrap"><table><thead><tr><th>改动</th><th>题目</th><th class="n">trial</th>'
        '<th class="n">pass@1</th><th class="n">缓存复用</th><th class="n">步数/次</th>'
        '<th class="n">成本/次</th><th>它做了什么</th></tr></thead><tbody>',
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
    """Every task, under every version of viewport that ran it.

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
        "<h2>逐题 × 逐版本（viewport 自己）</h2>",
        "<p>每格三行：判定、步数、成本与缓存复用。空格表示这一版没有跑过这道题——"
        "中间两版是只挑最贵的 6 道长题跑的，因为缓存复用随轮数累积，"
        "把四步的题和四十步的题混在一个平均里会让一个帮到了每次长跑的改动读成「没有变化」。</p>",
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
                f'<span style="color:var(--ink-3)">{statistics.mean([t.n_steps for t in group]):.0f} 步</span><br>'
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
        f"<h2>把第一版和最后一版摆在同样的 {len(common)} 道题上</h2>",
        "<p>跨版本比总平均是不成立的：最后一版没跑到套件里最贵的几道题，"
        "光这一点对均值的影响就大于任何被测出来的改动。只有配对能比。</p>",
        '<div class="grid">',
        stat(
            "每一步的成本",
            f"{money(a[3])} → {money(b[3])}",
            f"降 {100 * (1 - b[3] / max(1e-9, a[3])):.0f}% —— 这是这项工作真正在动的数",
            "vp",
        ),
        stat("缓存复用", f"{100 * a[2]:.0f}% → {100 * b[2]:.0f}%", "同一批题、同一价卡"),
        stat(
            "成本/次",
            f"{money(a[1])} → {money(b[1])}",
            f"降 {100 * (1 - b[1] / max(1e-9, a[1])):.0f}%（含步数变化）",
        ),
        stat("步数/次", f"{a[0]:.1f} → {b[0]:.1f}", "不是普遍下降，见下"),
        "</div>",
        "<p><b>步数这一格不要当成果读。</b>逐题看是 4 道降、6 道升、11 道基本持平——"
        "均值被 db-wal-recovery（34 → 11 步）和 chess-best-move（36 → 20 步）这几道"
        "步数本来最高的题拉下来的，而 db-wal 的缩短是并行步修复的功劳，跟缓存无关。"
        "把成本除以步数，剩下的才是这项工作买到的东西。</p>",
        f'<p class="sub">{esc(first_label)} → {esc(last_label)}；'
        f"{len(common)} 道题，{len([t for t in first if t.task in common])} 与 "
        f"{len([t for t in last if t.task in common])} 个 trial。</p>",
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
    return """<h2>缓存这条推理链，包括错掉的两环</h2>
<p>能拿到的每一个 API 上，KV 缓存复用都是<b>纯前缀</b>的：从第一个变掉的字节开始，
后面全部作废。所以整件事只有一个问题——一屏之中，最前面有多少字节能原封不动地活到下一轮。</p>

<h3>单独做每一件事，都测出「没有变化」</h3>
<div class="wrap"><table><thead><tr><th>改动</th><th>它确实做到了</th><th class="n">命中率</th></tr></thead><tbody>
<tr><td>渲染去抖动</td><td>字节前缀 15% → 64%</td><td class="n">39% → 39%</td></tr>
<tr><td>断点放在共享前缀处</td><td>四个断点全部用上</td><td class="n">38% → 38%</td></tr>
<tr><td><b>断点不再移动</b></td><td>97% 的步骤会挪动 → 11%</td><td class="n"><b>31% → 58%</b></td></tr>
</tbody></table></div>
<p>一个稳定的前缀，如果上面没有断点，一分钱都不值；一个会移动的断点，同样一分钱都不值。
两者合起来并且钉住，值长跑账单的三分之一。</p>

<h3>然后发现，窗口本身就是错的单位</h3>
<p>editor 内部装着若干文件并自己分配预算，terminal 内部装着每一条命令并自己折叠旧的。
两个都是「窗口里的窗口管理器」，而外面那个看不见它们。一条新命令让占屏幕 55% 的 terminal 整块变脏，
这是标准的 false sharing：失效的单位远大于变化的单位。</p>
<p>更早的一次模拟给出 1.24×，于是这个想法被搁置了。<b>那次测的是提案的一半</b>——
它把录下来的屏幕切开，却让每一片留在原地，而切开的价值恰恰在于切完之后可以<b>重排</b>。</p>
<div class="wrap"><table><thead><tr><th>绘制顺序</th><th class="n">前缀中位数</th><th class="n">相对</th></tr></thead><tbody>
<tr><td>今天</td><td class="n">13.4%</td><td class="n">—</td></tr>
<tr><td>只切开，不重排</td><td class="n">16.6%</td><td class="n">1.24×</td></tr>
<tr><td>只重排，不切开</td><td class="n">15.8%</td><td class="n">1.18×</td></tr>
<tr><td><b>切开 + 最久未变者先画</b></td><td class="n"><b>54.8%</b></td><td class="n"><b>4.09×</b></td></tr>
</tbody></table></div>
<p>1209 个真实轮次，按每种策略重新拼一遍屏幕算出来的。两半单独都近乎无用，合起来 4×——
这和上面那张表是同一个形状，也是这套系统里第二次「孤立地测一个因子」读出了「无效」。</p>

<div class="key"><p>所以没有 pane 了：一个文件一个窗口，一条命令一个窗口，一次搜索一个窗口。
app 原来各自为政的三件事，现在窗口管理器替所有窗口做：<b>让位</b>（预算不够时缩成一行，
而不是所有窗口一起缩到都读不了）、<b>不弹回</b>（让位之后一直保持，直到 agent 自己回来看它——
否则邻居一关，它就把模型已经读过的字节重写一遍）、<b>退休</b>（第 40 条之前的命令窗口整个丢掉，
只从最前面丢，前缀只付一次）。</p></div>
<p>代价是每个窗口一条标题栏，而这条标题栏本身也是收益的一部分：
<code>w7 terminal · $ pytest -q · exit 1</code> 在命令结束时写一次，之后再不改动；
旧的单一 terminal 把<b>命令条数</b>放在标题栏里，每跑一条就变一次，
而它身后的 scrollback 根本没变。窗口编号在打开时分配、永不复用，
所以关掉 w7 不会让 w8 改名——一块会给自己重新编号的屏幕，从第一个挪动的窗口起就把自己作废了。</p>"""


def section_headline(by: dict, holes: list[trials.Trial]) -> str:
    out = ["<h2>成绩</h2>"]
    out.append("<p>没有被评分器够到的 trial 不计入分母，而是补跑；补跑仍失败的在下一节单列。</p>")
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
            detail += f" · 共同题 {100 * statistics.mean(rates):.1f}%"
        out.append(stat(agent, f"{pct(passed, len(group))}", detail, COLOUR[agent]))
    out.append("</div>")
    if everywhere:
        out.append(
            f"<p>大字是各自被评上分的全部 trial 混在一起；第二行是把范围收窄到"
            f"<b>每一家都拿到分数的 {len(everywhere)} 道题</b>，并且<b>每题只算一票</b>。"
            f"两者该一起读，而且第二行才是能比的那个：前三列每题跑了三次、最后一列只跑了一次，"
            f"混在一起的比率会按各自的题目分布加权，而不是按题目。</p>"
            f'<p class="note"><b>最后一列是单次采样。</b>21 道题里翻一题就是 4.8 个点，'
            f"所以它和前三列之间的几个点不构成差异。这一列能说的是「没有塌方」，"
            f"成本那几行才是这次真正测出来的东西。</p>"
        )
    return "\n".join(out)


def section_matrix(by: dict, tasks: list[str]) -> str:
    out = [
        "<h2>逐题</h2>",
        "<p>每个格子是三次 pass@1。<span class='ok'>✓</span> 通过，"
        "<span class='no'>✗</span> 失败，<span style='color:var(--ink-3)'>·</span> 没有第三次。"
        "步数取中位数，成本和缓存取均值。绿底是 viewport 赢过另外两家，红底是输给其中一家。</p>",
        '<div class="wrap"><table><thead><tr><th>task</th>',
    ]
    for agent in AGENTS:
        out.append(f'<th><span class="dot {COLOUR[agent]}"></span> {esc(agent)}</th>')
    for agent in AGENTS:
        out.append(f'<th class="n">{esc(agent)} 步</th>')
    for agent in AGENTS:
        out.append(f'<th class="n">{esc(agent)} $</th>')
    for agent in AGENTS:
        out.append(f'<th class="n">{esc(agent)} 缓存</th>')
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
        "<h2>成本与 token</h2>",
        "<p>三家各自报的账互不可比：pi 用的价目表早于这个模型，报的约是实际的八分之一。"
        "下表全部按同一张价卡从原始 token 重算——Opus 5：输入 $5/M，输出 $25/M，"
        "缓存读 $0.5/M，<b>缓存写 $6.25/M</b>。</p>",
        "<p><b>主指标是「每步输入成本」</b>，不是缓存命中率。后者把「写了一份永远读不到的缓存」"
        "和「该付的 fresh」放进同一个分母：在一次让每步成本减半的改动里，它只从 64% 动到 66%。"
        "「$/run」则混进了步数变化，而步数会因为与缓存无关的原因移动。</p>",
        '<div class="wrap"><table><thead><tr><th>harness</th>'
        '<th class="n">步/run</th><th class="n">缓存读/步</th><th class="n">缓存写/步</th>'
        '<th class="n">fresh/步</th><th>缓存命中</th>'
        '<th class="n">输入 $/步</th><th class="n">真实 $/run</th>'
        '<th class="n">自报 $/run</th></tr></thead><tbody>',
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
        "<h2>测量完整性</h2>",
        "<p class='lede'>今天有三类故障长得和「harness 做错了题」一模一样，"
        "而且它们在三家之间分布不均，所以会直接歪曲对比。</p>",
    ]
    out.append(
        '<div class="card"><table><thead><tr><th>故障</th><th>伪装成</th><th>真相在哪里</th></tr></thead><tbody>'
        "<tr><td>docker 地址池耗尽</td><td>claude-code 13 分钟交出 68 个零</td>"
        "<td>harbor 的 stderr，被杀掉的运行留下 15 个僵尸网络占满 30 个 /24</td></tr>"
        "<tr><td>评分器联网装环境失败</td><td>13 个 trial <code>reward: 0.0</code></td>"
        "<td><code>verifier/test-stdout.txt</code>，pytest 从未运行</td></tr>"
        "<tr><td>agent 没收到任务</td><td>pi 在一题上 0/3</td>"
        "<td><code>n_input_tokens == 0</code>；instruction 以 <code>-</code> 开头被当成选项</td></tr>"
        "</tbody></table></div>"
    )
    if holes:
        out.append(f"<h3>最终仍未评上分的 {len(holes)} 个 trial</h3>")
        out.append(
            '<div class="wrap"><table><thead><tr><th>harness</th><th>task</th><th>原因</th></tr></thead><tbody>'
        )
        for t in sorted(holes, key=lambda t: (t.agent, t.task)):
            out.append(
                f"<tr><td>{esc(t.agent)}</td><td>{esc(t.task)}</td>"
                f'<td class="un">{esc(t.why_ungraded)}</td></tr>'
            )
        out.append("</tbody></table></div>")
        out.append(f"<p>按 harness：{esc(dict(by_agent))}；按原因：{esc(dict(by_reason))}。</p>")
    else:
        out.append("<p>补跑之后，全部 trial 都被评分器够到了。</p>")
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
        "<h2>viewport 用了哪些工具</h2>",
        f"<p>{num(steps)} 步里发出 {num(calls)} 次调用，平均每步 {calls / max(1, steps):.2f} 次。</p>",
        '<div class="wrap"><table><thead><tr><th>tool</th><th class="n">次数</th>'
        '<th class="n">占比</th><th></th></tr></thead><tbody>',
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
            f"<p class='note'>一次都没被调用过：{' '.join(f'<code>{esc(t)}</code>' for t in zero)}。"
            "工具存在不等于工具被用——这几个每回合都在 schema 里付 token。</p>"
        )
    return "\n".join(out)


def section_trials(all_trials: list[trials.Trial]) -> str:
    out = [
        "<h2>附录：每一次 trial</h2>",
        '<div class="wrap"><table><thead><tr><th>harness</th><th>task</th><th>结果</th>'
        '<th class="n">步</th><th class="n">调用</th><th class="n">输入 tok</th>'
        '<th class="n">输出 tok</th><th>缓存命中</th><th class="n">真实 $</th>'
        '<th class="n">墙钟 s</th><th class="n">峰值 prompt</th></tr></thead><tbody>',
    ]
    for t in sorted(all_trials, key=lambda t: (t.task, t.agent)):
        verdict = (
            '<span class="ok">pass</span>'
            if t.passed
            else ('<span class="un">未评分</span>' if not t.graded else '<span class="no">fail</span>')
        )
        if t.timed_out:
            verdict += ' <span class="un">(超时)</span>'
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

    parts = [head("viewport 基准终版 · Terminal-Bench 2.0")]
    parts.append("<h1>viewport / claude-code / pi</h1>")
    parts.append(
        f'<p class="sub">Terminal-Bench 2.0 · {len(tasks)} 题 · 每题每家 3 次 pass@1 · '
        f"openrouter/anthropic/claude-opus-5 · 生成于 {datetime.now():%Y-%m-%d %H:%M}</p>"
    )
    parts.append(
        f'<div class="grid">{stat("总 trial", num(len(all_trials)))}'
        f"{stat('总步数', num(total_steps))}"
        f"{stat('总花费（统一价卡）', money(total_cost))}"
        f"{stat('题目', num(len(tasks)))}</div>"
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
        "<footer>由 <code>final_report.py</code> 生成，数据全部经过 <code>trials.py</code>，"
        "所以这一页和实时看板、CSV 不可能对同一次运行给出不同说法。</footer>"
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
        help="a viewport job to report as a fourth harness column, the current build",
    )
    ap.add_argument(
        "--arm",
        action="append",
        default=[],
        metavar="STAMP:LABEL:NOTE",
        help="a viewport-only job to report as one arm of the night's work; repeatable",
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
