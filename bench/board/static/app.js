/* The board's page: hash routes over one JSON snapshot of the runs, refreshed while it is open.
   Routes: #/ (overview) · #/runs · #/run/<id> · #/compare · #/compare/<group id> · #/series/<series id> · #/trial/<id> */

const API = `${location.pathname.replace(/\/$/, "")}/api/`;
let B = null; // the board snapshot
let timer = null;

// ── helpers ───────────────────────────────────────────────────────────────────
const esc = (s) =>
	String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const fmtDur = (t) => {
	if (t == null) return "";
	t = Math.round(t);
	const h = Math.floor(t / 3600),
		m = Math.floor((t % 3600) / 60),
		s = t % 60;
	return h ? `${h}h${String(m).padStart(2, "0")}m` : `${m}m${String(s).padStart(2, "0")}s`;
};
const fmtUsd = (c) => (c == null ? "" : `$${c.toFixed(c < 1 ? 3 : 2)}`);
const cost = (t) => (t.est_cost_usd != null ? t.est_cost_usd : t.cost_usd); // tokens at list price; the harness's own figure as a fallback
const fmtTime = (t) => (t ? `${new Date(t * 1000).toISOString().slice(11, 16)} UTC` : "");
const fmtDate = (t) => (t ? new Date(t * 1000).toISOString().slice(5, 16).replace("T", " ") : "");
const med = (a) => {
	a = a.filter((x) => x != null).sort((x, y) => x - y);
	if (!a.length) return null;
	const m = Math.floor(a.length / 2);
	return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const sum = (a) => a.reduce((x, y) => x + (y || 0), 0);
const short = (s) => (s || "").split("/").pop().replace(/@.*$/, "");
const benchName = (b) =>
	({ "terminal-bench/terminal-bench@4.0.0": "Terminal-Bench 4.0", "aider/aider-polyglot": "Aider polyglot" })[b] || b;
const taskShort = (t) => t.replace(/^[^/]+\//, "").replace(/^polyglot_/, "");
const SYMBOL = { pass: "✓", fail: "✗", error: "!", running: "⋯" };
const link = (href, text, cls = "") => `<a href="${href}" class="${cls}">${text}</a>`;

function trialsOf(runId) {
	return B.trials.filter((t) => t.run === runId);
}
function byTask(runId) {
	const m = {};
	for (const t of trialsOf(runId)) m[t.task] = t;
	return m;
}
function counts(runId, tasks) {
	const m = byTask(runId);
	const c = { pass: 0, fail: 0, error: 0, running: 0, none: 0, total: tasks.length };
	for (const k of tasks) {
		const t = m[k];
		if (!t) c.none++;
		else c[t.status]++;
	}
	c.done = c.pass + c.fail + c.error;
	return c;
}
function track(c) {
	const w = (k) => (c.total ? (100 * c[k]) / c.total : 0);
	return `<div class="track" title="${c.pass} passed · ${c.fail} failed · ${c.error} errors · ${c.running} running"><i class="p" style="width:${w("pass")}%"></i><i class="f" style="width:${w("fail")}%"></i><i class="e" style="width:${w("error")}%"></i><i class="r" style="width:${w("running")}%"></i></div>`;
}
function chip(t, extra = true) {
	if (!t) return `<span class="na">–</span>`;
	const bits = extra
		? [fmtDur(t.wall_s), fmtUsd(cost(t)), t.steps != null ? `${t.steps} st` : ""].filter(Boolean).join(" · ")
		: "";
	return `<a class="chip ${t.status}" href="#/trial/${encodeURIComponent(t.id)}" title="${esc(t.detail)}">${SYMBOL[t.status]}${bits ? ` <small>${bits}</small>` : ""}</a>`;
}
function runPill(r) {
	const s = r.kept ? r.status : "discarded";
	return `<span class="pill ${s}">${s}</span>`;
}

// ── arms: runs merged by harness label, over a task list ─────────────────────
// A comparison's unit is the harness, not the job: over a series the same harness ran once per chunk.
function arms(runIds, _tasks) {
	const byLabel = {};
	for (const id of runIds) {
		const r = B.runs[id];
		if (!r?.kept) continue;
		byLabel[r.agent] ??= { label: r.agent, runs: [], map: {} };
		byLabel[r.agent].runs.push(id);
	}
	for (const a of Object.values(byLabel))
		for (const id of a.runs)
			for (const t of trialsOf(id)) if (!a.map[t.task] || t.status !== "running") a.map[t.task] = t;
	const order = ["bottega@brief", "bottega@problem", "bottega@r2", "bottega", "pi", "claude-code"];
	return Object.values(byLabel).sort(
		(x, y) => ((order.indexOf(x.label) + 99) % 99) - ((order.indexOf(y.label) + 99) % 99),
	);
}
// The tasks a comparison stands on: every harness finished, none of them by a harness error —
// an install that failed in one image says nothing about the harness's ability on that task.
function common(armList, tasks) {
	return tasks.filter((k) =>
		armList.every((a) => a.map[k] && a.map[k].status !== "running" && a.map[k].status !== "error"),
	);
}

function summaryTable(armList, tasks, { deltas = true } = {}) {
	const c = common(armList, tasks);
	let base = null;
	let h = `<div class="wrap"><table><thead><tr><th>harness</th><th>solve rate</th><th></th><th class="num">solved</th><th class="num">attempted</th><th class="num">running</th><th class="num">errors</th><th class="num">median wall</th><th class="num">median agent time</th><th class="num">median $/trial</th><th class="num">total $</th><th class="num">median steps</th></tr></thead><tbody>`;
	for (const a of armList) {
		const all = Object.values(a.map),
			done = all.filter((t) => t.status !== "running");
		const solved = c.filter((k) => a.map[k].status === "pass").length,
			rate = c.length ? (100 * solved) / c.length : null;
		if (base == null) base = rate;
		const d =
			deltas && base != null && rate != null && a !== armList[0]
				? `<span class="delta ${rate >= base ? "up" : "down"}">${rate >= base ? "+" : ""}${(rate - base).toFixed(0)}</span>`
				: "";
		h += `<tr><td><b>${esc(a.label)}</b><div class="dim small">${a.runs.map((id) => link(`#/run/${encodeURIComponent(id)}`, id.slice(0, 11))).join(" ")}</div></td><td><span class="rate">${rate == null ? "–" : `${rate.toFixed(0)}%`}</span>${d}</td><td><span class="bar"><i style="width:${rate || 0}%"></i></span></td><td class="num pass">${solved}/${c.length}</td><td class="num">${done.length}</td><td class="num run">${all.length - done.length || ""}</td><td class="num err">${done.filter((t) => t.status === "error").length || ""}</td><td class="num">${fmtDur(med(done.map((t) => t.wall_s)))}</td><td class="num">${fmtDur(med(done.map((t) => t.agent_s)))}</td><td class="num">${fmtUsd(med(done.map(cost)))}</td><td class="num">${fmtUsd(sum(done.map(cost)))}</td><td class="num">${med(done.map((t) => t.steps)) ?? ""}</td></tr>`;
	}
	return (
		h +
		`</tbody></table></div><div class="legend">rate on the ${c.length} tasks every harness finished without a harness error; deltas against ${esc(armList[0]?.label || "")}; $ is tokens at list price, the same arithmetic for every harness</div>`
	);
}

function agreement(armList, tasks) {
	const c = common(armList, tasks);
	if (armList.length < 2 || !c.length) return "";
	let h = `<h3>Agreement</h3><div class="wrap"><table><thead><tr><th>pair</th><th class="num">both pass</th><th class="num">only first</th><th class="num">only second</th><th class="num">neither</th></tr></thead><tbody>`;
	for (let i = 0; i < armList.length; i++)
		for (let j = i + 1; j < armList.length; j++) {
			const A = armList[i],
				Bm = armList[j];
			let bb = 0,
				ab = 0,
				ba = 0,
				nn = 0;
			for (const k of c) {
				const x = A.map[k].status === "pass",
					y = Bm.map[k].status === "pass";
				if (x && y) bb++;
				else if (x) ab++;
				else if (y) ba++;
				else nn++;
			}
			h += `<tr><td>${esc(A.label)} vs ${esc(Bm.label)}</td><td class="num pass">${bb}</td><td class="num">${ab}</td><td class="num">${ba}</td><td class="num fail">${nn}</td></tr>`;
		}
	return `${h}</tbody></table></div>`;
}

function matrix(armList, tasks, { onlyDiff = false } = {}) {
	let h = `<div class="wrap"><table><thead><tr><th>task</th><th>category</th>${armList.map((a) => `<th>${esc(a.label)} <span class="pass">${Object.values(a.map).filter((t) => t.status === "pass").length}✓</span></th>`).join("")}</tr></thead><tbody>`;
	for (const k of tasks) {
		const cells = armList.map((a) => a.map[k]);
		if (onlyDiff && new Set(cells.map((t) => (t ? t.status : "none"))).size < 2) continue;
		const task = B.tasks[k] || {};
		h += `<tr><td class="mono">${esc(taskShort(k))}</td><td class="dim small">${esc(task.category || task.language || "")}${task.expert_hours ? ` · ${task.expert_hours}h` : ""}</td>${cells.map((t) => `<td>${chip(t)}</td>`).join("")}</tr>`;
	}
	return `${h}</tbody></table></div>`;
}

// ── views ─────────────────────────────────────────────────────────────────────
function overview() {
	const runs = Object.values(B.runs).sort((a, b) => (b.started || 0) - (a.started || 0));
	const live = runs.filter((r) => r.status === "running" && r.kept);
	let h = `<h1>Overview</h1><div class="sub">${esc(B.status.now)} · every number is read off the job directories on each refresh</div>`;
	// now
	h += `<div class="grid2" style="margin-top:16px"><div class="card">`;
	if (!live.length) h += `<div class="dim small">nothing running</div><div class="big">idle</div>`;
	else {
		const groups = {};
		for (const r of live) {
			groups[r.group] ??= [];
			groups[r.group].push(r);
		}
		for (const [gid, rs] of Object.entries(groups)) {
			const g = B.groups[gid] || { tasks: rs[0].tasks, name: gid };
			const armList = arms(g.runs || rs.map((r) => r.id), g.tasks);
			const t0 = Math.min(...rs.map((r) => r.started || Infinity));
			const done = armList.flatMap((a) => Object.values(a.map)).filter((t) => t.status !== "running");
			const m = med(done.map((t) => t.wall_s));
			const left = Math.max(
				...armList.map((a) => g.tasks.length - Object.values(a.map).filter((t) => t.status !== "running").length),
			);
			const conc = rs[0].concurrency || 1;
			const eta = m ? Math.ceil(left / conc) * m : null;
			h += `<div class="dim small">now running</div><div class="big">${link(`#/compare/${encodeURIComponent(gid)}`, esc(g.name))}</div><div class="dim small">${benchName(g.benchmark || rs[0].benchmark)} · ${esc(rs[0].model)} · ${g.tasks.length} tasks × ${armList.length} harnesses · started ${fmtTime(t0)} · ${fmtDur(Date.now() / 1000 - t0)} in${eta ? ` · roughly ${fmtDur(eta)} to go` : ""}</div>`;
			for (const a of armList) {
				const c = counts(a.runs[0], g.tasks);
				h += `<div class="armrow"><div>${link(`#/run/${encodeURIComponent(a.runs[0])}`, esc(a.label))}</div>${track(c)}<div class="mono dim">${c.done}/${c.total}${c.running ? ` · ${c.running} running` : ""} · <span class="pass">${c.pass} ✓</span></div></div>`;
			}
		}
	}
	h += `</div><div class="card"><div class="dim small">the campaign</div>`;
	const kept = runs.filter((r) => r.kept);
	const trials = B.trials.filter((t) => B.runs[t.run]?.kept);
	const graded = trials.filter((t) => t.status !== "running");
	h += `<div class="stats">${[
		["runs", `${kept.filter((r) => r.status !== "running").length}/${kept.length}`],
		["trials graded", graded.length],
		["running", trials.length - graded.length],
		["agent spend at list price", fmtUsd(sum(graded.map(cost)))],
	]
		.map(([k, v]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`)
		.join("")}</div>`;
	const notes = B.notes.campaign || {};
	h += `<div class="kv">${Object.entries(notes)
		.map(([k, v]) => `<div class="k">${esc(k)}</div><div>${esc(v)}</div>`)
		.join(
			"",
		)}${B.status.text ? `<div class="k">host</div><div class="mono">${esc(B.status.text)}</div>` : ""}${B.status.load != null ? `<div class="k">load</div><div>${B.status.load}</div>` : ""}</div></div></div>`;
	// series scoreboards
	h += `<h2>Scoreboard</h2><div class="legend">One table per benchmark and model, every chunk run so far merged per harness. Rates count only tasks every harness has finished.</div>`;
	const order = Object.values(B.series).sort((a, b) => (a.benchmark + a.model).localeCompare(b.benchmark + b.model));
	for (const s of order) {
		const tasks = [...new Set(s.runs.flatMap((id) => B.runs[id].tasks))];
		const armList = arms(s.runs, tasks);
		if (!armList.length) continue;
		h +=
			`<h3>${link(`#/series/${encodeURIComponent(s.id)}`, `${benchName(s.benchmark)} · ${esc(s.model)}`)} <span class="dim small">· ${tasks.length} tasks in ${s.groups.length} group${s.groups.length > 1 ? "s" : ""}</span></h3>` +
			summaryTable(armList, tasks);
	}
	// history: every run incl. discarded
	h += `<h2>Runs, newest first</h2>${runsTable(runs)}`;
	return h;
}

function runsTable(runs) {
	let h = `<div class="wrap"><table><thead><tr><th>run</th><th>harness</th><th>benchmark</th><th>model</th><th class="num">tasks</th><th>status</th><th>progress</th><th class="num">passed</th><th class="num">$</th><th>started</th><th class="num">took</th><th>note</th></tr></thead><tbody>`;
	for (const r of runs) {
		const c = counts(r.id, r.tasks);
		const ts = trialsOf(r.id);
		const end = r.finished || Math.max(...ts.map((t) => t.finished || 0), 0) || null;
		h += `<tr><td class="mono">${link(`#/run/${encodeURIComponent(r.id)}`, esc(r.id))}</td><td><b>${esc(r.agent)}</b></td><td>${benchName(r.benchmark)}</td><td class="small">${esc(short(r.model))}</td><td class="num">${r.tasks.length}</td><td>${runPill(r)}</td><td>${track(c)}</td><td class="num pass">${c.pass}/${c.done}</td><td class="num">${fmtUsd(sum(ts.map(cost)))}</td><td class="small">${fmtDate(r.started)}</td><td class="num small">${r.started && end ? fmtDur(end - r.started) : r.started ? fmtDur(Date.now() / 1000 - r.started) : ""}</td><td class="small dim" style="white-space:normal;min-width:320px">${esc(r.note)}</td></tr>`;
	}
	return `${h}</tbody></table></div>`;
}

function runsView() {
	const runs = Object.values(B.runs).sort((a, b) => (b.started || 0) - (a.started || 0));
	return (
		`<h1>Runs</h1><div class="sub">${runs.length} job directories · a run is one harness configuration on one model over one task set</div><div style="height:12px"></div>` +
		runsTable(runs)
	);
}

function runView(id) {
	const r = B.runs[id];
	if (!r) return `<h1>no such run</h1>`;
	const ts = trialsOf(id).sort((a, b) => a.task.localeCompare(b.task));
	const c = counts(id, r.tasks);
	const g = B.groups[r.group];
	let h = `<h1 class="mono">${esc(r.id)}</h1><div class="sub">${runPill(r)} ${esc(r.agent)} on ${esc(r.model)} · ${benchName(r.benchmark)} · ${r.tasks.length} tasks${g ? ` · ${link(`#/compare/${encodeURIComponent(r.group)}`, "compare with the other harnesses")}` : ""}</div>`;
	h += `<div class="grid2" style="margin-top:16px"><div class="card"><div class="stats">${[
		["passed", `${c.pass}/${c.done}`],
		["running", c.running],
		["errors", c.error],
		["cost at list price", fmtUsd(sum(ts.map(cost)))],
		["median wall", fmtDur(med(ts.map((t) => t.wall_s)))],
	]
		.map(([k, v]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`)
		.join("")}</div><div style="margin-top:12px">${track(c)}</div></div>`;
	h += `<div class="card"><div class="kv"><div class="k">agent class</div><div class="mono">${esc(r.agent_class)}</div><div class="k">kwargs</div><div class="mono">${esc(JSON.stringify(r.agent_kwargs))}</div><div class="k">concurrency</div><div>${r.concurrency ?? ""}</div><div class="k">timeouts ×</div><div>${r.timeout_multiplier ?? ""}</div><div class="k">started</div><div>${fmtDate(r.started)}</div>${r.note ? `<div class="k">note</div><div>${esc(r.note)}</div>` : ""}</div></div></div>`;
	h += `<h2>Trials</h2><div class="wrap"><table><thead><tr><th>task</th><th>category</th><th>status</th><th>detail</th><th class="num">wall</th><th class="num">agent</th><th class="num">steps</th><th class="num">in tok</th><th class="num">out tok</th><th class="num">$</th></tr></thead><tbody>`;
	for (const t of ts) {
		const task = B.tasks[t.task] || {};
		h += `<tr><td class="mono">${link(`#/trial/${encodeURIComponent(t.id)}`, esc(taskShort(t.task)))}</td><td class="dim small">${esc(task.category || task.language || "")}</td><td>${chip(t, false)}</td><td class="small dim" style="white-space:normal;max-width:380px">${esc(t.detail)}</td><td class="num">${fmtDur(t.wall_s)}</td><td class="num">${fmtDur(t.agent_s)}</td><td class="num">${t.steps ?? ""}</td><td class="num">${t.input_tokens ?? ""}</td><td class="num">${t.output_tokens ?? ""}</td><td class="num">${fmtUsd(cost(t))}</td></tr>`;
	}
	return `${h}</tbody></table></div>`;
}

let onlyDiff = false;
function compareIndex() {
	let h = `<h1>Compare</h1><div class="sub">A group is the runs that share a benchmark, a model and the exact same task set — the arms of one comparison. A series merges every group of one benchmark and model.</div>`;
	h += `<h2>Series</h2><div class="cardlist">`;
	for (const s of Object.values(B.series)) {
		const tasks = [...new Set(s.runs.flatMap((id) => B.runs[id].tasks))];
		const a = arms(s.runs, tasks);
		h += `<div class="card"><b>${link(`#/series/${encodeURIComponent(s.id)}`, `${benchName(s.benchmark)} · ${esc(s.model)}`)}</b><div class="dim small">${tasks.length} tasks · ${s.groups.length} groups · ${a.map((x) => esc(x.label)).join(", ")}</div></div>`;
	}
	h += `</div><h2>Groups</h2><div class="cardlist">`;
	for (const g of Object.values(B.groups)) {
		const a = arms(g.runs, g.tasks);
		const c = common(a, g.tasks);
		h += `<div class="card"><b>${link(`#/compare/${encodeURIComponent(g.id)}`, esc(g.name))}</b><div class="dim small">${g.tasks.length} tasks · ${a.map((x) => `${esc(x.label)} ${x.map ? c.filter((k) => x.map[k].status === "pass").length : 0}/${c.length}`).join(" · ")}</div></div>`;
	}
	return `${h}</div>`;
}
function compareView(kind, id) {
	const src = kind === "series" ? B.series[id] : B.groups[id];
	if (!src) return `<h1>no such ${kind}</h1>`;
	const tasks = kind === "series" ? [...new Set(src.runs.flatMap((r) => B.runs[r].tasks))] : src.tasks;
	const armList = arms(src.runs, tasks);
	let h = `<h1>${esc(src.name || `${benchName(src.benchmark)} · ${src.model}`)}</h1><div class="sub">${benchName(src.benchmark)} · ${esc(src.model)} · ${tasks.length} tasks · ${armList.length} harnesses${kind === "series" ? ` · ${src.groups.length} groups` : ""}</div><div style="height:12px"></div>`;
	h += summaryTable(armList, tasks) + agreement(armList, tasks);
	h +=
		`<h3>Every task</h3><div class="controls"><label><input type="checkbox" id="onlydiff" ${onlyDiff ? "checked" : ""}> only tasks where the harnesses disagree</label><span>✓ pass · ✗ fail · ! harness error · ⋯ running · wall · $ · steps — click a chip for the trial</span></div>` +
		matrix(armList, tasks, { onlyDiff });
	return h;
}

async function trialView(id) {
	const main = document.getElementById("main");
	main.innerHTML = `<div class="dim">loading trial…</div>`;
	const r = await fetch(`${API}trial/${id}`, { cache: "no-store" });
	const d = await r.json();
	if (d.error) {
		main.innerHTML = `<h1>${esc(d.error)}</h1>`;
		return;
	}
	const t = d.trial,
		run = d.run,
		task = d.task || {};
	const tot = (t.setup_s || 0) + (t.agent_s || 0) + (t.verifier_s || 0);
	let h = `<h1 class="mono">${esc(taskShort(t.task))}</h1><div class="sub">${chip(t, false)} ${esc(run.agent)} on ${esc(run.model)} · run ${link(`#/run/${encodeURIComponent(run.id)}`, esc(run.id))} · ${task.category ? `${esc(task.category)} · ` : ""}${task.difficulty ? `${esc(task.difficulty)} · ` : ""}${task.expert_hours ? `${task.expert_hours} expert hours · ` : ""}${esc(t.detail)}</div>`;
	h += `<div class="grid2" style="margin-top:16px"><div class="card"><div class="stats">${[
		["wall", fmtDur(t.wall_s)],
		["agent", fmtDur(t.agent_s)],
		["verifier", fmtDur(t.verifier_s)],
		["steps", t.steps ?? "–"],
		["cost at list price", fmtUsd(cost(t)) || "–"],
	]
		.map(([k, v]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`)
		.join("")}</div>`;
	if (tot)
		h += `<div class="timing" title="setup ${fmtDur(t.setup_s)} · agent ${fmtDur(t.agent_s)} · verifier ${fmtDur(t.verifier_s)}"><i class="s" style="width:${(100 * (t.setup_s || 0)) / tot}%"></i><i class="a" style="width:${(100 * (t.agent_s || 0)) / tot}%"></i><i class="v" style="width:${(100 * (t.verifier_s || 0)) / tot}%"></i></div><div class="dim small">grey setup · blue agent · gold verifier</div>`;
	h += `</div><div class="card"><div class="kv"><div class="k">input tokens</div><div>${t.input_tokens ?? ""} <span class="dim small">(${t.cache_tokens ?? 0} from cache)</span></div><div class="k">output tokens</div><div>${t.output_tokens ?? ""}</div><div class="k">outcome</div><div>${esc(t.outcome)}</div><div class="k">reward</div><div>${t.reward ?? "–"}</div><div class="k">cost the harness reported</div><div>${fmtUsd(t.cost_usd) || "–"}</div><div class="k">started</div><div>${fmtDate(t.started)}</div><div class="k">directory</div><div class="mono small">${esc(t.dir)}</div></div></div></div>`;
	h += `<div class="tabs"><button class="active" data-tab="transcript">transcript (${d.transcript.length})</button><button data-tab="verifier">verifier</button><button data-tab="result">result.json</button></div>`;
	h +=
		`<div id="tab-transcript">` +
		(d.transcript
			.map((e) => {
				if (e.kind === "call")
					return `<div class="ev call"><span class="name">${esc(e.name)}</span>${e.step != null ? ` <span class="dim small">step ${e.step}</span>` : ""}${e.args ? `<pre>${esc(typeof e.args === "string" ? e.args : JSON.stringify(e.args, null, 1))}</pre>` : ""}${e.result ? `<div class="dim small">→ ${esc(e.result)}</div>` : ""}</div>`;
				return `<div class="ev ${e.kind}">${e.kind === "think" ? "<span class='dim small'>thinking · </span>" : e.kind === "user" ? "<span class='dim small'>user · </span>" : ""}${esc(e.text).replace(/\n/g, "<br>")}</div>`;
			})
			.join("") || `<div class="dim">no transcript found</div>`) +
		`</div>`;
	h += `<div id="tab-verifier" hidden><pre>${esc(d.verifier)}</pre></div><div id="tab-result" hidden><pre>${esc(JSON.stringify(d.result, null, 2))}</pre></div>`;
	main.innerHTML = h;
	for (const b of main.querySelectorAll(".tabs button")) {
		b.onclick = () => {
			for (const x of main.querySelectorAll(".tabs button")) x.classList.toggle("active", x === b);
			for (const k of ["transcript", "verifier", "result"])
				document.getElementById(`tab-${k}`).hidden = k !== b.dataset.tab;
		};
	}
}

// ── router ────────────────────────────────────────────────────────────────────
function route() {
	const h = location.hash.replace(/^#\/?/, "");
	const [a, ...rest] = h.split("/");
	return { view: a || "overview", id: decodeURIComponent(rest.join("/")) };
}
async function render() {
	const { view, id } = route();
	for (const a of document.querySelectorAll("nav a")) {
		a.classList.toggle(
			"active",
			a.dataset.route ===
				(view === "run" || view === "runs" ? "runs" : view === "series" || view === "compare" ? "compare" : "overview"),
		);
	}
	if (view === "trial") {
		clearInterval(timer);
		timer = null;
		if (!B) await load();
		return trialView(id);
	}
	if (!B) await load();
	const main = document.getElementById("main");
	const y = window.scrollY;
	main.innerHTML =
		view === "runs"
			? runsView()
			: view === "run"
				? runView(id)
				: view === "compare"
					? id
						? compareView("group", id)
						: compareIndex()
					: view === "series"
						? compareView("series", id)
						: overview();
	const od = document.getElementById("onlydiff");
	if (od)
		od.onchange = () => {
			onlyDiff = od.checked;
			render();
		};
	window.scrollTo(0, y);
	if (!timer)
		timer = setInterval(async () => {
			await load();
			if (route().view !== "trial") render();
		}, 15000);
}
async function load() {
	try {
		const r = await fetch(`${API}board`, { cache: "no-store" });
		B = await r.json();
		document.getElementById("status").textContent =
			`${B.status.now} · ${B.trials.filter((t) => t.status === "running").length} trials running · refreshes every 15 s`;
	} catch (e) {
		document.getElementById("status").textContent = `refresh failed: ${e}`;
	}
}
window.addEventListener("hashchange", render);
render();
