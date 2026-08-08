/** Trajectory visualisation: the workspace as an animated window manager.
 *
 * A serialized prompt tells you what the model read; it does not tell you what
 * the *screen* was doing. This renders the recorded frames as an actual tiling
 * strip — windows keep their identity across steps, so opening, closing,
 * resizing, reordering and the camera panning along the strip all animate,
 * and a window leaving the context is something you watch happen.
 *
 * Output is one self-contained HTML file: no build step, no network, no deps.
 */

import type { Frame } from "./trajectory.ts";
import type { WorkspaceConfig } from "./workspace.ts";

export interface TraceMeta {
	name: string;
	config: WorkspaceConfig;
}

/** Embed JSON in a <script> without letting the payload close the tag. */
function embed(value: unknown): string {
	return JSON.stringify(value)
		.replace(/</g, "\\u003c")
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");
}

const STYLE = `
:root {
  --bg: #0e1116; --panel: #151a22; --edge: #232b38; --ink: #d7dde8; --dim: #7d8798;
  --accent: #6ea8ff; --warm: #ffb454; --good: #7ee0a8;
  --w-chat: #6ea8ff; --w-shell: #7ee0a8; --w-editor: #ffb454;
  --w-notes: #d99bff; --w-web: #74d8e6; --w-journal: #9aa6bb;
}
* { box-sizing: border-box; }
body {
  margin: 0; background: var(--bg); color: var(--ink);
  font: 13px/1.5 ui-sans-serif, -apple-system, "Segoe UI", sans-serif;
}
header {
  display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap;
  padding: 14px 22px; border-bottom: 1px solid var(--edge);
}
header h1 { font-size: 15px; margin: 0; font-weight: 600; letter-spacing: .01em; }
header .meta { color: var(--dim); font-size: 12px; }
header code { color: var(--accent); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }

/* -- the stage: a fixed screen the strip slides underneath ------------------ */
#stage {
  position: relative; height: 62vh; min-height: 340px; overflow: hidden;
  background:
    radial-gradient(120% 80% at 50% 0%, #131924 0%, var(--bg) 70%);
}
#camera { position: absolute; inset: 0; transform-origin: 0 50%; transition: transform .55s cubic-bezier(.4,.1,.2,1); }
#strip { position: absolute; top: 0; left: 0; height: 100%; transition: transform .55s cubic-bezier(.4,.1,.2,1); }

.win {
  position: absolute; border-radius: 5px; overflow: hidden;
  background: var(--panel); border: 1px solid var(--edge);
  transition: left .55s cubic-bezier(.4,.1,.2,1), top .55s cubic-bezier(.4,.1,.2,1),
              width .55s cubic-bezier(.4,.1,.2,1), height .55s cubic-bezier(.4,.1,.2,1),
              opacity .35s ease, filter .45s ease, box-shadow .35s ease;
}
.win .bar {
  display: flex; gap: 6px; align-items: center; white-space: nowrap;
  padding: 0 5px; height: 14px; font: 600 8px/14px ui-monospace, Menlo, monospace;
  background: #1b2230; color: var(--ink); border-bottom: 1px solid var(--edge);
}
.win .bar .dot { width: 5px; height: 5px; border-radius: 50%; flex: none; }
.win .bar .ttl { overflow: hidden; text-overflow: ellipsis; }
.win .bar .rng { margin-left: auto; color: var(--dim); font-weight: 400; }
.win pre {
  margin: 0; padding: 1px 5px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #b9c2d0; white-space: pre; overflow: hidden;
}
.win.focused { box-shadow: 0 0 0 1.5px var(--accent), 0 8px 30px rgba(0,0,0,.5); border-color: var(--accent); }
/* Repainted this turn = the part of the prompt that could not be reused. */
.win.repainted .bar { background: #3a2a17; }
.win.repainted .bar .paint { color: var(--warm); }
.win .paint { color: #4b5568; }
.win.repainted { border-color: #6b4a20; }
.win.pinned .bar::after { content: "PIN"; color: var(--warm); font-size: 7px; }
/* Off-screen: still on the strip, contributing nothing to the prompt. */
.win.offscreen { opacity: .3; filter: grayscale(1) blur(.4px); }
.win.offscreen pre { visibility: hidden; }
.win .ghost {
  position: absolute; inset: 14px 0 0 0; display: none;
  align-items: center; justify-content: center; color: var(--dim);
  font: 600 8px ui-monospace, Menlo, monospace; letter-spacing: .08em;
}
.win.offscreen .ghost { display: flex; }
.win.entering { opacity: 0; transform: translateY(14px) scale(.97); }
.win.leaving { opacity: 0; }

/* The context frame: everything inside it is in this turn's prompt. */
#frame {
  position: absolute; top: 8px; bottom: 8px; pointer-events: none;
  border: 1px solid rgba(110,168,255,.5); border-radius: 8px;
  box-shadow: 0 0 0 100vmax rgba(10,13,18,.55);
  transition: left .55s cubic-bezier(.4,.1,.2,1), right .55s cubic-bezier(.4,.1,.2,1);
}
#frame::before {
  content: "IN CONTEXT"; position: absolute; top: -7px; left: 10px; padding: 0 6px;
  background: var(--bg); color: var(--accent); font: 600 8px/14px ui-monospace, Menlo, monospace;
  letter-spacing: .12em;
}

/* -- transport ------------------------------------------------------------- */
#transport {
  display: flex; align-items: center; gap: 12px; padding: 10px 22px;
  border-top: 1px solid var(--edge); border-bottom: 1px solid var(--edge); background: #11151c;
}
button {
  background: #1c2331; color: var(--ink); border: 1px solid var(--edge); border-radius: 5px;
  padding: 5px 11px; font: 12px ui-sans-serif, sans-serif; cursor: pointer;
}
button:hover { border-color: var(--accent); color: #fff; }
#pos { font: 12px ui-monospace, Menlo, monospace; color: var(--dim); min-width: 92px; }
input[type=range] { flex: 1; accent-color: var(--accent); }

/* -- token timeline -------------------------------------------------------- */
#tokens { display: flex; align-items: flex-end; gap: 2px; height: 54px; padding: 8px 22px; }
#tokens .col { flex: 1; min-width: 3px; cursor: pointer; display: flex; flex-direction: column; justify-content: flex-end; }
#tokens .col .reused { background: #2f5aa0; }
#tokens .col .fresh { background: var(--warm); border-radius: 1px 1px 0 0; }
#tokens .col .sys { background: #2a3446; }
#tokens .col.on .fresh { background: #fff; }
#tokens .col:hover .fresh { background: var(--good); }

/* -- caption --------------------------------------------------------------- */
#caption { padding: 12px 22px 26px; border-top: 1px solid var(--edge); }
#caption .step { color: var(--accent); font: 600 12px ui-monospace, Menlo, monospace; }
#caption .say { margin: 6px 0 0; color: var(--ink); }
#caption ul { margin: 8px 0 0; padding: 0; list-style: none; }
#caption li { padding: 2px 0; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--dim); }
#caption li b { color: var(--warm); font-weight: 600; }
#caption li span { color: #93a0b4; }
.legend { color: var(--dim); font-size: 11px; padding: 0 22px 18px; }
.legend i { font-style: normal; color: var(--accent); }
`;

const SCRIPT = String.raw`
const APP_COLOR = {
  chat: "#6ea8ff", shell: "#7ee0a8", editor: "#ffb454",
  notes: "#d99bff", web: "#74d8e6", journal: "#9aa6bb",
};
const PX_COL = 4.6, PX_ROW = 8.6, BAR = 14, GAP = 16, PEEK = 96;

const stage = document.getElementById("stage");
const camera = document.getElementById("camera");
const strip = document.getElementById("strip");
const frameEl = document.getElementById("frame");
const slider = document.getElementById("slider");
const pos = document.getElementById("pos");
const caption = document.getElementById("caption");
const tokensEl = document.getElementById("tokens");
const playBtn = document.getElementById("play");

const els = new Map();
let index = 0, timer = null;

/** Strip coordinates for one frame: every window gets an x and a size. */
function geometry(frame) {
  let x = 0;
  const boxes = new Map();
  for (const w of frame.windows) {
    const width = Math.max(90, w.cols * PX_COL);
    const height = BAR + Math.max(1, w.rows) * PX_ROW + 4;
    boxes.set(w.id, { x, width, height, w });
    x += width + GAP;
  }
  return boxes;
}

function viewportSpan(frame, boxes) {
  const cols = frame.windows.slice(frame.viewport.left, frame.viewport.left + frame.viewport.slots);
  if (!cols.length) return { x0: 0, x1: Math.max(200, stage.clientWidth) };
  const first = boxes.get(cols[0].id), last = boxes.get(cols[cols.length - 1].id);
  return { x0: first.x, x1: last.x + last.width };
}

function draw(i) {
  index = Math.max(0, Math.min(FRAMES.length - 1, i));
  const frame = FRAMES[index];
  const boxes = geometry(frame);
  const span = viewportSpan(frame, boxes);

  // Fit the viewport to the stage, leaving a little room so the neighbours peek in.
  const usable = Math.max(240, stage.clientWidth - PEEK * 2);
  const scale = Math.max(0.28, Math.min(1.5, usable / Math.max(1, span.x1 - span.x0)));
  const innerH = stage.clientHeight / scale;

  camera.style.transform = "scale(" + scale + ")";
  strip.style.transform = "translateX(" + (-span.x0 + PEEK / scale) + "px)";
  frameEl.style.left = PEEK + "px";
  frameEl.style.right = PEEK + "px";

  const seen = new Set();
  for (const w of frame.windows) {
    seen.add(w.id);
    const box = boxes.get(w.id);
    let el = els.get(w.id);
    if (!el) {
      el = document.createElement("div");
      el.className = "win entering";
      el.innerHTML = '<div class="bar"><span class="dot"></span><span class="ttl"></span>'
        + '<span class="rng"></span><span class="paint"></span></div>'
        + '<pre></pre><div class="ghost">NOT IN CONTEXT</div>';
      strip.appendChild(el);
      els.set(w.id, el);
      // Let the entering styles land before transitioning them away.
      requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove("entering")));
    }
    const repainted = (frame.damaged || []).indexOf(w.id) >= 0;
    el.classList.remove("leaving");
    el.classList.toggle("offscreen", !w.onScreen);
    el.classList.toggle("focused", !!w.focused);
    el.classList.toggle("pinned", !!w.pinned);
    el.classList.toggle("repainted", repainted && w.onScreen);
    el.querySelector(".paint").textContent = w.onScreen ? (repainted ? "REPAINT" : "CACHED") : "";
    el.style.left = box.x + "px";
    el.style.width = box.width + "px";
    el.style.height = box.height + "px";
    el.style.top = Math.max(0, (innerH - box.height) / 2) + "px";
    const color = APP_COLOR[w.app] || "#9aa6bb";
    el.querySelector(".dot").style.background = color;
    el.querySelector(".ttl").textContent = w.id + " " + w.app + (w.title ? " · " + w.title : "");
    el.querySelector(".ttl").style.color = color;
    el.querySelector(".rng").textContent = w.buffered ? w.from + "-" + w.to + "/" + w.buffered : "empty";
    const pre = el.querySelector("pre");
    pre.style.fontSize = (PX_ROW * 0.82).toFixed(2) + "px";
    pre.style.lineHeight = PX_ROW + "px";
    pre.textContent = w.lines.join("\n");
  }
  for (const [id, el] of els) {
    if (seen.has(id)) continue;
    el.classList.add("leaving");
    setTimeout(() => { el.remove(); els.delete(id); }, 400);
  }

  slider.value = String(index);
  pos.textContent = "step " + frame.step + " / " + FRAMES[FRAMES.length - 1].step;
  renderCaption(frame);
  for (const col of tokensEl.children) col.classList.toggle("on", Number(col.dataset.i) === index);
}

function renderCaption(frame) {
  const bits = [];
  bits.push('<span class="step">step ' + frame.step + '</span> '
    + '<span style="color:var(--dim)">screen ~' + frame.promptTokens + ' tok'
    + ' + system ~' + frame.systemTokens + ' tok'
    + ' · prefix reused ~' + (frame.reusablePrefixTokens || 0) + ' tok ('
    + Math.round((frame.reusablePrefixShare || 0) * 100) + '%)'
    + (frame.usage ? ' · billed in=' + frame.usage.input + ' (cache ' + frame.usage.cacheRead + ') out=' + frame.usage.output : '')
    + '</span>');
  if (frame.text && frame.text.trim()) bits.push('<p class="say">' + esc(frame.text.trim()) + '</p>');
  if (frame.actions && frame.actions.length) {
    bits.push('<ul>' + frame.actions.map(a =>
      '<li><b>' + esc(a.name) + '</b> ' + esc(compact(a.arguments)) + '<br><span>→ ' + esc(a.note) + '</span></li>'
    ).join("") + '</ul>');
  } else {
    bits.push('<ul><li><span>(final state)</span></li></ul>');
  }
  caption.innerHTML = bits.join("");
}

function compact(args) {
  const s = JSON.stringify(args || {});
  return s.length > 220 ? s.slice(0, 219) + "…" : s;
}
function esc(s) {
  return String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
}

function buildTokenTimeline() {
  const max = Math.max(...FRAMES.map(f => f.promptTokens + f.systemTokens), 1);
  FRAMES.forEach((f, i) => {
    const col = document.createElement("div");
    col.className = "col";
    col.dataset.i = String(i);
    const reused = Math.min(f.promptTokens, f.reusablePrefixTokens || 0);
    col.title = "step " + f.step + " · screen ~" + f.promptTokens + " tok ("
      + reused + " reused from the previous screen) · system ~" + f.systemTokens;
    // Stacked bottom-up: static system prefix, then the reused screen prefix,
    // then the only part that actually had to be re-read.
    const fresh = document.createElement("div");
    fresh.className = "fresh";
    fresh.style.height = ((f.promptTokens - reused) / max * 38) + "px";
    const keep = document.createElement("div");
    keep.className = "reused";
    keep.style.height = (reused / max * 38) + "px";
    const sys = document.createElement("div");
    sys.className = "sys";
    sys.style.height = (f.systemTokens / max * 38) + "px";
    col.appendChild(fresh); col.appendChild(keep); col.appendChild(sys);
    col.onclick = () => { stop(); draw(i); };
    tokensEl.appendChild(col);
  });
}

function stop() { if (timer) { clearInterval(timer); timer = null; playBtn.textContent = "▶ play"; } }
function play() {
  if (timer) return stop();
  playBtn.textContent = "❚❚ pause";
  timer = setInterval(() => {
    if (index >= FRAMES.length - 1) return stop();
    draw(index + 1);
  }, 1700);
}

slider.max = String(FRAMES.length - 1);
slider.oninput = () => { stop(); draw(Number(slider.value)); };
playBtn.onclick = play;
document.getElementById("prev").onclick = () => { stop(); draw(index - 1); };
document.getElementById("next").onclick = () => { stop(); draw(index + 1); };
document.getElementById("first").onclick = () => { stop(); draw(0); };
document.getElementById("last").onclick = () => { stop(); draw(FRAMES.length - 1); };
addEventListener("keydown", e => {
  if (e.key === "ArrowLeft") { stop(); draw(index - 1); }
  else if (e.key === "ArrowRight") { stop(); draw(index + 1); }
  else if (e.key === " ") { e.preventDefault(); play(); }
});
addEventListener("resize", () => draw(index));

buildTokenTimeline();
draw(0);
`;

export function renderTraceHtml(meta: TraceMeta, frames: Frame[]): string {
	const last = frames.at(-1);
	const peak = Math.max(0, ...frames.map((f) => f.promptTokens));
	const cost = frames.reduce((sum, f) => sum + (f.usage?.cost ?? 0), 0);
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>viewport · ${meta.name} · trajectory</title>
<style>${STYLE}</style>
</head><body>
<header>
  <h1>viewport · ${meta.name}</h1>
  <span class="meta"><code>${meta.config.provider}/${meta.config.model ?? "-"}</code></span>
  <span class="meta">${frames.length} frame(s) · ${last?.step ?? 0} step(s)</span>
  <span class="meta">peak screen ~${peak} tok${cost ? ` · $${cost.toFixed(4)}` : ""}</span>
  <span class="meta">paint ${meta.config.order ?? "stable"}</span>
</header>

<div id="stage">
  <div id="camera"><div id="strip"></div></div>
  <div id="frame"></div>
</div>

<div id="transport">
  <button id="first">⏮</button>
  <button id="prev">◀</button>
  <button id="play">▶ play</button>
  <button id="next">▶</button>
  <button id="last">⏭</button>
  <span id="pos"></span>
  <input id="slider" type="range" min="0" value="0" step="1">
</div>

<div id="tokens"></div>

<div id="caption"></div>
<p class="legend">
  Each box is a window on the strip, sized by its actual <i>rows</i> × <i>cols</i>.
  The lit frame is the viewport — everything inside it is in this turn's prompt; dimmed windows
  still exist, with their full scrollback, and cost nothing.
  <i>CACHED</i> / <i>REPAINT</i> on a title bar is damage tracking: painting order puts the
  unchanged windows first so they stay a byte-identical prefix, and only the repainted tail has
  to be re-read. Bars above, bottom to top: static system prefix, reused screen prefix, fresh
  tokens. ← / → to step, space to play.
</p>

<script>const FRAMES = ${embed(frames)};</script>
<script>${SCRIPT}</script>
</body></html>
`;
}
