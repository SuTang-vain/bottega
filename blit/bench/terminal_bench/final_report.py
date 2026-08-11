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
import json
import statistics
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path

import trials

HERE = Path(__file__).resolve().parent
AGENTS = ("viewport", "claude-code", "pi")
COLOUR = {"viewport": "vp", "claude-code": "cc", "pi": "pi"}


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
            if agent not in AGENTS:
                continue
            for trial_dir in sorted(job.glob("*__*")):
                trial = trials.read_trial(trial_dir, agent)
                if trial:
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
  --vp:#2a78d6; --cc:#eb6834; --pi:#1baf7a;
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
.vp{{color:var(--vp)}} .cc{{color:var(--cc)}} .pi{{color:var(--pi)}}
.dot{{display:inline-block;width:9px;height:9px;border-radius:2px;vertical-align:baseline}}
.dot.vp{{background:var(--vp)}} .dot.cc{{background:var(--cc)}} .dot.pi{{background:var(--pi)}}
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
    return (f'<div class="stat"><div class="k">{esc(k)}</div>'
            f'<div class="v {cls}">{v}</div><div class="d">{esc(d)}</div></div>')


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
    return (f'<div class="bar"><span style="width:{100 * fraction:.0f}%;'
            f'background:var(--{colour})"></span></div>')


# ─────────────────────────────── sections ───────────────────────────────


def section_headline(by: dict, holes: list[trials.Trial]) -> str:
    out = ["<h2>成绩</h2>"]
    out.append("<p>每格三次独立的 pass@1，取平均。没有被评分器够到的 trial 不计入分母，"
               "而是补跑；补跑仍失败的在下一节单列。</p>")
    out.append('<div class="grid">')
    for agent in AGENTS:
        group = [t for key, ts in by.items() if key[0] == agent for t in ts]
        if not group:
            continue
        passed = sum(t.passed for t in group)
        out.append(stat(agent, f"{pct(passed, len(group))}",
                        f"{passed}/{len(group)} trials", COLOUR[agent]))
    out.append("</div>")
    return "\n".join(out)


def section_matrix(by: dict, tasks: list[str]) -> str:
    out = ["<h2>逐题</h2>",
           "<p>每个格子是三次 pass@1。<span class='ok'>✓</span> 通过，"
           "<span class='no'>✗</span> 失败，<span style='color:var(--ink-3)'>·</span> 没有第三次。</p>",
           '<div class="wrap"><table><thead><tr><th>task</th>']
    for agent in AGENTS:
        out.append(f'<th><span class="dot {COLOUR[agent]}"></span> {esc(agent)}</th>')
    out.append('<th class="n">viewport 步数</th><th class="n">cc 步数</th><th class="n">pi 步数</th></tr></thead><tbody>')
    for task in tasks:
        cells = []
        steps = []
        for agent in AGENTS:
            group = by.get((agent, task), [])
            cells.append(f"<td>{runs_cell(group)}</td>")
            steps.append(f'<td class="n">{int(statistics.median([t.n_steps for t in group])) if group else "—"}</td>')
        rates = {a: (sum(t.passed for t in by.get((a, task), [])) / max(1, len(by.get((a, task), []))))
                 for a in AGENTS}
        mark = ""
        others = max(rates["claude-code"], rates["pi"])
        if rates["viewport"] < others:
            mark = ' style="background:color-mix(in srgb, var(--bad) 7%, transparent)"'
        elif rates["viewport"] > others:
            mark = ' style="background:color-mix(in srgb, var(--good) 7%, transparent)"'
        out.append(f"<tr{mark}><td>{esc(task)}</td>" + "".join(cells) + "".join(steps) + "</tr>")
    out.append("</tbody></table></div>")
    return "\n".join(out)


def section_cost(by: dict) -> str:
    out = ["<h2>成本与 token</h2>",
           "<p>三家各自报的账互不可比：pi 用的价目表早于这个模型，报的约是实际的八分之一。"
           "下表全部按同一张价卡从原始 token 重算——Opus 5：输入 $5/M，输出 $25/M，"
           "缓存读 $0.5/M，<b>缓存写 $6.25/M</b>。</p>",
           '<div class="wrap"><table><thead><tr><th>harness</th>'
           '<th class="n">步/run</th><th class="n">输入 token/run</th><th class="n">输出/run</th>'
           '<th class="n">缓存读</th><th class="n">缓存写</th><th>缓存命中</th>'
           '<th class="n">真实 $/run</th><th class="n">自报 $/run</th></tr></thead><tbody>']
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
        out.append(
            f'<tr><td><span class="dot {COLOUR[agent]}"></span> {esc(agent)}</td>'
            f'<td class="n">{sum(t.n_steps for t in group) / n:.1f}</td>'
            f'<td class="n">{num(prompt / n)}</td><td class="n">{num(tok["output"] / n)}</td>'
            f'<td class="n">{num(tok["cache_read"] / n)}</td><td class="n">{num(tok["cache_write"] / n)}</td>'
            f'<td>{bar(hit, COLOUR[agent])}<span class="d">{100 * hit:.0f}%</span></td>'
            f'<td class="n">{money(sum(t.cost for t in group) / n)}</td>'
            f'<td class="n" style="color:var(--ink-3)">{money(sum(t.reported_cost for t in group) / n)}</td></tr>')
    out.append("</tbody></table></div>")
    return "\n".join(out)


def section_holes(all_trials: list[trials.Trial]) -> str:
    holes = [t for t in all_trials if not t.graded]
    by_reason: Counter = Counter(t.why_ungraded for t in holes)
    by_agent: Counter = Counter(t.agent for t in holes)
    out = ["<h2>测量完整性</h2>",
           "<p class='lede'>今天有三类故障长得和「harness 做错了题」一模一样，"
           "而且它们在三家之间分布不均，所以会直接歪曲对比。</p>"]
    out.append('<div class="card"><table><thead><tr><th>故障</th><th>伪装成</th><th>真相在哪里</th></tr></thead><tbody>'
               "<tr><td>docker 地址池耗尽</td><td>claude-code 13 分钟交出 68 个零</td>"
               "<td>harbor 的 stderr，被杀掉的运行留下 15 个僵尸网络占满 30 个 /24</td></tr>"
               "<tr><td>评分器联网装环境失败</td><td>13 个 trial <code>reward: 0.0</code></td>"
               "<td><code>verifier/test-stdout.txt</code>，pytest 从未运行</td></tr>"
               "<tr><td>agent 没收到任务</td><td>pi 在一题上 0/3</td>"
               "<td><code>n_input_tokens == 0</code>；instruction 以 <code>-</code> 开头被当成选项</td></tr>"
               "</tbody></table></div>")
    if holes:
        out.append(f"<h3>最终仍未评上分的 {len(holes)} 个 trial</h3>")
        out.append('<div class="wrap"><table><thead><tr><th>harness</th><th>task</th><th>原因</th></tr></thead><tbody>')
        for t in sorted(holes, key=lambda t: (t.agent, t.task)):
            out.append(f'<tr><td>{esc(t.agent)}</td><td>{esc(t.task)}</td>'
                       f'<td class="un">{esc(t.why_ungraded)}</td></tr>')
        out.append("</tbody></table></div>")
        out.append(f"<p>按 harness：{esc(dict(by_agent))}；按原因：{esc(dict(by_reason))}。</p>")
    else:
        out.append("<p>补跑之后，全部 trial 都被评分器够到了。</p>")
    return "\n".join(out)


def section_tools(by: dict) -> str:
    tools: Counter = Counter()
    steps = calls = 0
    for key, group in by.items():
        if key[0] != "viewport":
            continue
        for t in group:
            tools.update(t.tools)
            steps += t.n_steps
            calls += t.n_calls
    if not tools:
        return ""
    out = ["<h2>viewport 用了哪些工具</h2>",
           f"<p>{num(steps)} 步里发出 {num(calls)} 次调用，"
           f"平均每步 {calls / max(1, steps):.2f} 次。</p>",
           '<div class="wrap"><table><thead><tr><th>tool</th><th class="n">次数</th>'
           '<th class="n">占比</th><th></th></tr></thead><tbody>']
    top = tools.most_common()
    biggest = top[0][1] if top else 1
    for name, count in top:
        out.append(f'<tr><td><code>{esc(name)}</code></td><td class="n">{num(count)}</td>'
                   f'<td class="n">{pct(count, calls)}</td><td>{bar(count / biggest, "vp")}</td></tr>')
    out.append("</tbody></table></div>")
    zero = [t for t in ("grep", "glob", "ls", "scroll_window", "resize", "focus", "screen_budget")
            if not tools.get(t)]
    if zero:
        out.append(f"<p class='note'>一次都没被调用过：{' '.join(f'<code>{esc(t)}</code>' for t in zero)}。"
                   "工具存在不等于工具被用——这几个每回合都在 schema 里付 token。</p>")
    return "\n".join(out)


def section_trials(all_trials: list[trials.Trial]) -> str:
    out = ["<h2>附录：每一次 trial</h2>",
           '<div class="wrap"><table><thead><tr><th>harness</th><th>task</th><th>结果</th>'
           '<th class="n">步</th><th class="n">调用</th><th class="n">输入 tok</th>'
           '<th class="n">输出 tok</th><th>缓存命中</th><th class="n">真实 $</th>'
           '<th class="n">墙钟 s</th><th class="n">峰值 prompt</th></tr></thead><tbody>']
    for t in sorted(all_trials, key=lambda t: (t.task, t.agent)):
        verdict = ('<span class="ok">pass</span>' if t.passed else
                   ('<span class="un">未评分</span>' if not t.graded else '<span class="no">fail</span>'))
        if t.timed_out:
            verdict += ' <span class="un">(超时)</span>'
        out.append(
            f'<tr><td><span class="dot {COLOUR.get(t.agent, "vp")}"></span> {esc(t.agent)}</td>'
            f"<td>{esc(t.task)}</td><td>{verdict}</td>"
            f'<td class="n">{t.n_steps or "—"}</td><td class="n">{t.n_calls or "—"}</td>'
            f'<td class="n">{num(t.prompt_tokens)}</td><td class="n">{num(t.tokens["output"])}</td>'
            f'<td class="n">{100 * t.cache_hit:.0f}%</td><td class="n">{money(t.cost)}</td>'
            f'<td class="n">{t.wall_s:.0f}</td><td class="n">{num(t.peak_prompt) if t.peak_prompt else "—"}</td></tr>')
    out.append("</tbody></table></div>")
    return "\n".join(out)


def build(all_trials: list[trials.Trial], notes: str) -> str:
    by = scored(all_trials)
    tasks = sorted({key[1] for key in by})
    total_cost = sum(t.cost for t in all_trials)
    total_steps = sum(t.n_steps for t in all_trials)

    parts = [head("viewport 基准终版 · Terminal-Bench 2.0")]
    parts.append("<h1>viewport / claude-code / pi</h1>")
    parts.append(f'<p class="sub">Terminal-Bench 2.0 · {len(tasks)} 题 · 每题每家 3 次 pass@1 · '
                 f'openrouter/anthropic/claude-opus-5 · 生成于 {datetime.now():%Y-%m-%d %H:%M}</p>')
    parts.append(f'<div class="grid">{stat("总 trial", num(len(all_trials)))}'
                 f'{stat("总步数", num(total_steps))}'
                 f'{stat("总花费（统一价卡）", money(total_cost))}'
                 f'{stat("题目", num(len(tasks)))}</div>')
    parts.append(section_headline(by, [t for t in all_trials if not t.graded]))
    parts.append(section_matrix(by, tasks))
    parts.append(section_cost(by))
    parts.append(section_holes(all_trials))
    parts.append(section_tools(by))
    if notes:
        parts.append(notes)
    parts.append(section_trials(all_trials))
    parts.append("<footer>由 <code>final_report.py</code> 生成，数据全部经过 <code>trials.py</code>，"
                 "所以这一页和实时看板、CSV 不可能对同一次运行给出不同说法。</footer>")
    parts.append("</main></body></html>")
    return "\n".join(parts)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--stamp", action="append", required=True, help="job prefix; repeatable")
    ap.add_argument("--jobs-dir", default=str(HERE / "jobs"))
    ap.add_argument("--notes", default="", help="an HTML fragment to splice in before the appendix")
    ap.add_argument("--out", default=str(HERE / "final.html"))
    args = ap.parse_args()

    found = load(args.stamp, Path(args.jobs_dir))
    if not found:
        raise SystemExit(f"no trials under {args.stamp}")
    notes = Path(args.notes).read_text() if args.notes and Path(args.notes).exists() else ""
    Path(args.out).write_text(build(found, notes))
    graded = [t for t in found if t.graded]
    print(f"{len(found)} trials ({len(graded)} graded) → {args.out}")


if __name__ == "__main__":
    main()
