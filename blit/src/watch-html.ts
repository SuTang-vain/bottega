/** The pages `blit watch` produces: an index of runs, and one run replayed.
 *
 * Kept apart from watch.ts so the reading and the drawing can be changed
 * independently — the parser has to keep up with the renderer's header format,
 * the page only has to keep up with what a person wants to look at.
 */

import { embed } from "./trace.ts";
import type { WatchRun } from "./watch.ts";

const PALETTE = `
:root{color-scheme:light;
 --bg:#f4f4f2;--panel:#fcfcfb;--line:#e3e2dd;--ink:#0b0b0b;--ink2:#52514e;--ink3:#87857e;
 --chat:#2a78d6;--files:#eda100;--editor:#1baf7a;--terminal:#4a3aa7;--tasks:#e87ba4;--journal:#87857e;
 --good:#0ca30c;--bad:#d03b3b;--focus:#eb6834;}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){color-scheme:dark;
 --bg:#111110;--panel:#1a1a19;--line:#31302c;--ink:#fff;--ink2:#c3c2b7;--ink3:#8f8d84;
 --chat:#3987e5;--files:#c98500;--editor:#199e70;--terminal:#9085e9;--tasks:#d55181;--journal:#8f8d84;}}
:root[data-theme=dark]{color-scheme:dark;
 --bg:#111110;--panel:#1a1a19;--line:#31302c;--ink:#fff;--ink2:#c3c2b7;--ink3:#8f8d84;
 --chat:#3987e5;--files:#c98500;--editor:#199e70;--terminal:#9085e9;--tasks:#d55181;--journal:#8f8d84;}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);
 font:14px/1.55 ui-sans-serif,-apple-system,"Helvetica Neue",sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit}
.wrap{max-width:1360px;margin:0 auto;padding:30px 22px 72px}
h1{font-size:23px;margin:0 0 3px;letter-spacing:-.015em}
.meta{color:var(--ink2);font-size:13px;margin:0 0 20px}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:10px}
`;

const RUN_STYLE = `${PALETTE}
.bar{position:sticky;top:0;z-index:5;background:var(--bg);padding:10px 0 12px;
 border-bottom:1px solid var(--line);margin-bottom:16px}
.controls{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
button{font:inherit;background:var(--panel);color:var(--ink);border:1px solid var(--line);
 border-radius:7px;padding:5px 12px;cursor:pointer}
button:hover{filter:brightness(.97)}
input[type=range]{flex:1;min-width:220px;accent-color:var(--chat)}
.stepno{font-variant-numeric:tabular-nums;font-weight:640;min-width:96px}
.stat{color:var(--ink2);font-size:12.5px;font-variant-numeric:tabular-nums}
/* The context, drawn the way it is actually assembled: top to bottom, each
   window a band whose height is the share of the prompt it occupies. The strip
   metaphor is horizontal because tiling window managers are; the prompt never
   was, and a column shows at a glance which window is eating the context. */
.strip{display:flex;flex-direction:column;gap:3px;padding:14px 14px}
.win{position:relative;display:flex;align-items:center;gap:10px;
 border:1px solid var(--line);border-left-width:4px;border-radius:6px;background:var(--bg);
 padding:0 12px;cursor:pointer;overflow:hidden;transition:border-color .12s,background .12s}
.win:hover{background:var(--panel)}
.win.focused{border-color:var(--focus)}
.win.damaged{box-shadow:inset 3px 0 0 -1px var(--bad)}
.win.damaged::after{content:"";position:absolute;top:6px;right:8px;width:7px;height:7px;
 border-radius:50%;background:var(--bad)}
.win.sel{outline:2px solid var(--chat);outline-offset:-1px}
.win .name{font-weight:640;font-size:12.5px;display:flex;align-items:center;gap:6px;
 white-space:nowrap;flex:none;min-width:132px}
.win .dot{width:8px;height:8px;border-radius:2px;flex:none}
.win .hold{color:var(--ink2);font-size:11.5px;white-space:nowrap;overflow:hidden;
 text-overflow:ellipsis;flex:1;min-width:0}
.win .nums{font-size:11px;color:var(--ink3);font-variant-numeric:tabular-nums;flex:none}
.win.thin .hold{display:none}
.win.thin .name{font-size:11px}
.dockmark{display:flex;align-items:center;gap:8px;color:var(--ink3);font-size:11px;
 margin:6px 2px 3px;text-transform:uppercase;letter-spacing:.06em}
.dockmark::after{content:"";flex:1;height:1px;background:var(--line)}
.free{border:1px dashed var(--line);border-radius:6px;color:var(--ink3);font-size:11.5px;
 display:flex;align-items:center;justify-content:center;margin-top:3px}
.legend{display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:var(--ink2);margin:10px 2px 0;align-items:center}
.key{display:inline-flex;align-items:center;gap:5px}
.chip{display:inline-block;width:9px;height:9px;border-radius:2px}
.cols{display:grid;grid-template-columns:1.1fr 1fr;gap:16px;margin-top:16px}
@media (max-width:940px){.cols{grid-template-columns:1fr}}
.pad{padding:14px 16px}
h3{margin:0 0 8px;font-size:11.5px;text-transform:uppercase;letter-spacing:.05em;color:var(--ink2);font-weight:600}
pre{margin:0;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;
 word-break:break-word;max-height:420px;overflow:auto}
.act{display:flex;gap:9px;padding:5px 0;border-bottom:1px solid var(--line);font-size:12.5px}
.act:last-child{border-bottom:0}
.act b{font-weight:640;font-family:ui-monospace,Menlo,monospace;flex:none}
.act span{color:var(--ink2);overflow-wrap:anywhere}
`;

const INDEX_STYLE = `${PALETTE}
table{border-collapse:collapse;width:100%;font-size:13px}
th,td{padding:7px 12px;text-align:right;white-space:nowrap;border-bottom:1px solid var(--line)}
th{font-weight:600;color:var(--ink2);font-size:11.5px;text-transform:uppercase;letter-spacing:.04em;
 position:sticky;top:0;background:var(--panel)}
td:first-child,th:first-child,td:nth-child(2),th:nth-child(2){text-align:left}
tbody tr:hover td{background:var(--bg)}
tbody tr:last-child td{border-bottom:0}
.num{font-variant-numeric:tabular-nums}
.scroll{overflow-x:auto;max-height:76vh;overflow-y:auto}
.filter{display:flex;gap:8px;margin:0 0 14px;flex-wrap:wrap}
input[type=search]{font:inherit;background:var(--panel);color:var(--ink);border:1px solid var(--line);
 border-radius:7px;padding:6px 11px;min-width:260px}
.pill{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:600}
.dot{width:7px;height:7px;border-radius:50%;background:currentColor;flex:none}
.ok{color:var(--good)} .no{color:var(--bad)}
.sw{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px}
`;

const RUN_SCRIPT = String.raw`
let i = 0, sel = null, timer = null;
const $ = s => document.querySelector(s);
const el = (t, a = {}, ...k) => { const n = document.createElement(t);
  for (const [x, v] of Object.entries(a)) x === "class" ? n.className = v : x === "style" ? n.style.cssText = v : n.setAttribute(x, v);
  for (const c of k.flat()) n.append(c?.nodeType ? c : document.createTextNode(c ?? "")); return n; };
const APPS = { chat:1, files:1, editor:1, terminal:1, tasks:1, journal:1 };
const hue = a => APPS[a] ? "var(--" + a + ")" : "var(--ink3)";

function draw() {
  const s = RUN.steps[i], dmg = new Set(s.damaged || []);
  $("#stepno").textContent = "step " + s.step + " / " + RUN.steps.length;
  $("#slider").value = i;
  $("#stat").textContent = s.screenTokens.toLocaleString() + " / " + s.screenBudget.toLocaleString()
    + " tok (" + (100 * s.screenTokens / Math.max(s.screenBudget,1)).toFixed(1) + "%)"
    + " · prefix reuse " + Math.round(100 * s.prefixShare) + "%"
    + (s.cost ? " · $" + s.cost.toFixed(3) : "")
    + (s.ms ? " · " + (s.ms/1000).toFixed(1) + "s" : "");

  const strip = $("#strip"); strip.textContent = "";
  const seq = s.windows;
  const dock = [];
  // Height is the share of the *screen* a window took, so the column reads as
  // the context itself: one look says which window is eating it. Scaled against
  // the largest step in the run, so heights are comparable while scrubbing.
  const PX = 260 / Math.max(1, RUN.peakScreen);
  const box = w => {
    const h = Math.max(26, Math.round(w.cost * PX));
    const cls = ["win", h < 34 ? "thin" : "", w.focused ? "focused" : "",
                 dmg.has(w.id) ? "damaged" : "", sel === w.id ? "sel" : ""].filter(Boolean).join(" ");
    const node = el("div", { class: cls,
        style: "height:" + h + "px;border-left-color:" + hue(w.app),
        title: w.id + " " + w.app + "\n" + w.cost + " / " + w.budget + " tok"
             + (w.locked ? "\nlocked" : "") },
      el("div", { class: "name" }, el("i", { class: "dot", style: "background:" + hue(w.app) }), w.id, " ", w.app),
      el("div", { class: "hold" }, w.holding || "—"),
      el("div", { class: "nums" }, w.cost.toLocaleString() + " tok"
        + (w.budget ? " · " + Math.round(100 * w.cost / w.budget) + "% used" : "")));
    node.onclick = () => { sel = sel === w.id ? null : w.id; draw(); };
    return node;
  };
  for (const w of seq) strip.append(box(w));
  if (dock.length) {
    strip.append(el("div", { class: "dockmark" }, "locked"));
    for (const w of dock) strip.append(box(w));
  }
  // What the screen budget did not spend — the headroom, which for this design
  // has been the surprise: a 200k screen running at 5%.
  const spent = s.windows.reduce((n, w) => n + w.cost, 0);
  const freeShare = 1 - spent / Math.max(1, s.screenBudget);
  if (freeShare > 0.02)
    strip.append(el("div", { class: "free", style: "height:" + Math.max(20, Math.round(Math.min(120, freeShare * 260))) + "px" },
      "free budget " + Math.round(100 * freeShare) + "% (" + (s.screenBudget - spent).toLocaleString() + " tok)"));

  const acts = $("#actions"); acts.textContent = "";
  for (const a of s.actions) acts.append(el("div", { class: "act" }, el("b", {}, a.name), el("span", {}, a.note)));
  if (!s.actions.length) acts.append(el("div", { class: "act" }, el("span", {}, "(no actions)")));

  const chosen = sel && s.windows.find(w => w.id === sel);
  $("#winhead").textContent = chosen ? chosen.id + " " + chosen.app + " — " + (chosen.holding || "") : "window contents (click a window above)";
  $("#wintext").textContent = chosen ? chosen.lines.join("\n") : "(nothing selected)";
  $("#think").textContent = s.thinking || "(none)";
  $("#say").textContent = s.text || "(none)";
}
const go = n => { i = Math.max(0, Math.min(RUN.steps.length - 1, n)); draw(); };
function play(){ if (timer) { clearInterval(timer); timer = null; $("#play").textContent = "▶ play"; return; }
  $("#play").textContent = "⏸ pause";
  timer = setInterval(() => { if (i >= RUN.steps.length - 1) { clearInterval(timer); timer=null; $("#play").textContent="▶ play"; } else go(i + 1); }, 850); }
addEventListener("keydown", e => {
  if (e.key === "ArrowRight" || e.key === "j") go(i + 1);
  if (e.key === "ArrowLeft"  || e.key === "k") go(i - 1);
  if (e.key === " ") { e.preventDefault(); play(); }
});
`;

const escapeHtml = (s: string): string =>
	s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c] as string);

export function renderRunHtml(run: WatchRun, backHref?: string): string {
	const title = run.task.length > 90 ? `${run.task.slice(0, 90)}…` : run.task;
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(run.trial)} · window replay</title><style>${RUN_STYLE}</style></head><body><div class="wrap">
${backHref ? `<p class="meta"><a href="${escapeHtml(backHref)}">← all runs</a></p>` : ""}
<h1>${escapeHtml(run.trial)}</h1>
<p class="meta">${escapeHtml(title)}<br>${run.steps.length} steps · $${run.totalCost.toFixed(2)}${
		run.job ? ` · ${escapeHtml(run.job)}` : ""
	}</p>

<div class="bar"><div class="controls">
  <button id="prev">←</button><button id="play">▶ play</button><button id="next">→</button>
  <span class="stepno" id="stepno"></span>
  <input type="range" id="slider" min="0" max="${Math.max(0, run.steps.length - 1)}" value="0">
  <span class="stat" id="stat"></span>
</div></div>

<div class="panel"><div id="strip" class="strip"></div></div>
<div class="legend">
  ${["chat", "files", "editor", "terminal", "tasks", "journal"]
		.map((a) => `<span class="key"><i class="chip" style="background:var(--${a})"></i>${a}</span>`)
		.join("")}
  <span class="key"><i class="chip" style="background:var(--bad);border-radius:50%"></i>repainted this step</span>
  <span class="key">bar height = tokens the window spends · top to bottom is the prompt's real order · click a window to read it</span>
</div>

<div class="cols">
  <div class="panel pad"><h3>what this step did</h3><div id="actions"></div></div>
  <div class="panel pad"><h3 id="winhead">window contents</h3><pre id="wintext"></pre></div>
</div>
<div class="cols">
  <div class="panel pad"><h3>thinking</h3><pre id="think"></pre></div>
  <div class="panel pad"><h3>what it said</h3><pre id="say"></pre></div>
</div>
</div>
<script>const RUN = ${embed({ ...run, peakScreen: Math.max(1, ...run.steps.map((s) => s.windows.reduce((n, w) => n + w.cost, 0))) })};</script>
<script>${RUN_SCRIPT}
document.getElementById("prev").onclick = () => go(i - 1);
document.getElementById("next").onclick = () => go(i + 1);
document.getElementById("play").onclick = play;
document.getElementById("slider").oninput = e => go(+e.target.value);
draw();
</script></body></html>
`;
}

export interface IndexRow {
	href: string;
	task: string;
	agent: string;
	job: string;
	trial: string;
	steps: number;
	cost: number;
	verdict: string;
	peak: number;
}

export function renderIndexHtml(rows: IndexRow[]): string {
	// Task titles and notes are model-written text; embed() keeps a `</script>` in one from ending the page early.
	const json = embed(rows);
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>all runs</title><style>${INDEX_STYLE}</style></head><body><div class="wrap">
<h1>all runs</h1>
<p class="meta">${rows.length} runs · click a row to replay its window manager</p>
<div class="filter"><input type="search" id="q" placeholder="filter by task, harness or job…"></div>
<div class="panel scroll"><table id="t"></table></div>
</div>
<script>const ROWS = ${json};</script>
<script>
const el = (t,a={},...k)=>{const n=document.createElement(t);
  for(const [x,v] of Object.entries(a)) x==="class"?n.className=v:x==="style"?n.style.cssText=v:n.setAttribute(x,v);
  for(const c of k.flat()) n.append(c?.nodeType?c:document.createTextNode(c??"")); return n;};
// "viewport" was blit's name until 2026-08-12; jobs recorded under it keep blit's colour.
const hue = a => ({blit:"--chat","pi-umwelt":"--terminal","claude-code":"--files",pi:"--editor",viewport:"--chat"})[a] || "--ink3";
function draw(q=""){
  const t=document.getElementById("t"); t.textContent="";
  t.append(el("thead",{},el("tr",{},el("th",{},"task"),el("th",{},"harness"),el("th",{},"verdict"),
    el("th",{},"steps"),el("th",{},"peak tok"),el("th",{},"cost"),el("th",{},"job"))));
  const tb=el("tbody");
  const rows = ROWS.filter(r => !q || (r.task+" "+r.agent+" "+r.job+" "+r.trial).toLowerCase().includes(q));
  for(const r of rows){
    const tr=el("tr",{},
      el("td",{},el("a",{href:r.href},r.trial.split("__")[0])),
      el("td",{},el("span",{},el("i",{class:"sw",style:"background:var("+hue(r.agent)+")"}),r.agent)),
      el("td",{},el("span",{class:"pill "+(r.verdict==="PASS"?"ok":"no")},el("i",{class:"dot"}),r.verdict)),
      el("td",{class:"num"},String(r.steps)),
      el("td",{class:"num"},r.peak?r.peak.toLocaleString():"—"),
      el("td",{class:"num"},"$"+r.cost.toFixed(2)),
      el("td",{class:"num"},r.job));
    tr.style.cursor="pointer";
    tr.onclick=e=>{ if(e.target.tagName!=="A") location.href=r.href; };
    tb.append(tr);
  }
  t.append(tb);
  if(!rows.length) t.append(el("tbody",{},el("tr",{},el("td",{colspan:"7"},"no matching runs"))));
}
document.getElementById("q").oninput = e => draw(e.target.value.toLowerCase());
draw();
</script></body></html>
`;
}
