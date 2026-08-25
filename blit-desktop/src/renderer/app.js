/** The page: a rail of chats, a conversation, and the agent's screen.
 *
 * There is no local model of the session here. Every state arrives whole from
 * the main process and this file's whole job is to make the DOM look like it,
 * cheaply enough that a window the agent did not touch keeps its scroll
 * position — which is the only reason any of this is a patch rather than an
 * innerHTML assignment.
 *
 * The screen is read-only, deliberately. Nothing on it can be driven from here:
 * the windows belong to the agent, and this is the pane you watch it work in.
 */

import { body, h } from "./apps.js";

const $ = (id) => document.getElementById(id);

let state = null;
/** The keys of the chats that are working right now. */
let working = new Set();
let active = null;
/** window id → { el, sig, bodyBox } */
const cards = new Map();
/** turn or note id → element. The conversation is patched by key, like the cards. */
const said = new Map();
/** Completed frame being shown, or null for the live workspace. */
let viewing = null;
/** Inspect payload for `viewing`, when it is a completed step. */
let replay = null;
/** The `replay` object last painted onto the screen, so a live tick does not re-stringify it. */
let frozen = null;
/** The inspector overlay's last payload, when it is open. */
let inspecting = null;
/** Latest `selectFrame` call; in-flight inspects for an older click are dropped. */
let pick = 0;

/* -- the frame: columns you can drag, panes you can put away --------------- */

/**
 * The chat list folds; the conversation and the screen do not. Those two are
 * the app — one is the half you are in and the other is the half you are
 * watching — and a pane you can lose the whole point of the app behind is a
 * setting nobody wants twice. The widths are yours.
 */
// The key is versioned so a changed default reaches somebody who already has a
// width remembered — this is the only way a default is ever seen twice.
const LAYOUT = "blit.layout.v2";
const layout = { rail: 244, conversation: null, noRail: false, ...stored() };

/**
 * How wide the conversation is.
 *
 * `null` means "half of what is left", which is the default and follows the
 * window as it resizes; dragging the divider replaces it with a number, and
 * from then on the width is the reader's rather than the layout's.
 */
function conversationWidth() {
	if (layout.conversation !== null) return layout.conversation;
	const rail = layout.noRail ? 0 : layout.rail;
	return Math.max(300, Math.round((window.innerWidth - rail) / 2));
}

function stored() {
	try {
		return JSON.parse(localStorage.getItem(LAYOUT) ?? "{}");
	} catch {
		return {}; // a file:// origin without storage is not a reason to fail to draw
	}
}

function applyLayout(remember = true) {
	const root = document.documentElement;
	root.style.setProperty("--rail", `${layout.rail}px`);
	root.style.setProperty("--conversation", `${conversationWidth()}px`);
	document.body.classList.toggle("no-rail", layout.noRail);
	$("toggle-rail").classList.toggle("off", layout.noRail);
	if (!remember) return;
	try {
		localStorage.setItem(LAYOUT, JSON.stringify(layout));
	} catch {
		// Nothing to do about it, and nothing depends on it.
	}
}

function draggable(grip, key, min, max) {
	grip.addEventListener("pointerdown", (event) => {
		event.preventDefault();
		const startX = event.clientX;
		const startWidth = key === "conversation" ? conversationWidth() : layout[key];
		grip.classList.add("dragging");
		const move = (moved) => {
			layout[key] = Math.max(min, Math.min(max, startWidth + moved.clientX - startX));
			applyLayout(false);
		};
		const up = () => {
			grip.classList.remove("dragging");
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
			applyLayout();
		};
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
	});
}

draggable($("grip-rail"), "rail", 168, 420);
draggable($("grip-chat"), "conversation", 300, 1200);
// Half of what is left stays half of what is left, until somebody says otherwise.
window.addEventListener("resize", () => {
	if (layout.conversation === null) applyLayout(false);
});

const toggleRail = () => {
	layout.noRail = !layout.noRail;
	applyLayout();
};
$("toggle-rail").addEventListener("click", toggleRail);
applyLayout(false);

/* -- the rail -------------------------------------------------------------- */

async function drawRail() {
	const data = await window.blit.chats();
	working = new Set(data.working);
	const box = $("chats");
	const where = box.scrollTop;
	box.replaceChildren();
	for (const project of data.projects) {
		box.append(
			h(
				"div",
				{ class: "group" },
				h(
					"div",
					{ class: "group-head" },
					h("span", { class: "where", title: project.workdir }, shortPath(project.workdir)),
					h("button", {
							class: "plus icon",
							title: "new chat here",
							"aria-label": "new chat here",
							html: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.7v8.6M3.7 8h8.6"/></svg>',
							onclick: () => openSetup({ workdir: project.workdir }),
						}),
				),
				project.sessions.map((session) => chatRow(project.workdir, session)),
			),
		);
	}
	box.scrollTop = where;
	mark();
}

function chatRow(workdir, session) {
	const key = `${workdir}::${session.id}`;
	return h(
		"button",
		{
			class: "chat-row",
			"data-key": key,
			title: `${session.id} · ${session.model}`,
			onclick: () => open({ workdir, session: session.id }),
			oncontextmenu: async (event) => {
				event.preventDefault();
				const { deleted } = await window.blit.chatMenu({
					workdir,
					session: session.id,
					title: session.opening,
				});
				if (deleted) await drawRail();
			},
		},
		h("span", { class: "dot" }),
		h("span", { class: "what" }, session.opening || "New chat"),
		h("span", { class: "when" }, when(session.at)),
	);
}

/** Which row is on screen, and which are working. */
function mark() {
	for (const row of document.querySelectorAll(".chat-row")) {
		row.classList.toggle("on", row.dataset.key === active);
		row.classList.toggle("busy", working.has(row.dataset.key));
	}
}

/** `~/…/scratchpad/basket`: the end of a path is the part that identifies it. */
function shortPath(path) {
	const home = path.replace(/^\/Users\/[^/]+/, "~");
	const parts = home.split("/").filter(Boolean);
	if (parts.length <= 3) return home;
	return `${home.startsWith("~") ? "~" : ""}/…/${parts.slice(-2).join("/")}`;
}

function when(at) {
	if (!at) return "";
	const days = (Date.now() - at) / 86400000;
	if (days < 1) return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
	if (days < 7) return `${Math.floor(days)}d`;
	return new Date(at).toLocaleDateString([], { month: "numeric", day: "numeric" });
}

async function open(what) {
	const error = $("error");
	error.hidden = true;
	const result = await window.blit.open(what);
	if (!result.ok) {
		error.textContent = result.error;
		error.hidden = false;
		return;
	}
	$("nothing").hidden = true;
	document.body.classList.remove("empty");
	// The panes are cleared by `draw()`, when it notices it is looking at a
	// different chat than the one on screen — not here. Opening a chat that is
	// already running answers with its state *synchronously*, and that state can
	// reach the page before this function resumes: clearing here then wiped what
	// had just been drawn, and an idle chat never sends another, so it stayed
	// blank until something happened to it.
	$("input").focus();
}

/* -- what the chat is talking to ------------------------------------------- */

/**
 * Model, context size and reasoning effort — for a chat about to exist, or for
 * one that already does.
 *
 * The second half is the interesting one. Changing the context size of a running
 * chat is meaningless in a transcript harness: the history is the context, and
 * shrinking the budget can only mean throwing some of it away. Here the screen
 * is drawn from the apps every turn, so a new budget is simply a different
 * projection of the same state — nothing is lost and nothing has to be rebuilt.
 */
const SIZES = [16_000, 32_000, 64_000, 128_000, 200_000, 256_000, 512_000, 1_000_000];
let shelf = null;
/** `{ workdir }` when the dialog is starting a chat, null when it is editing one. */
let starting = null;
let selectedModel = "::";
let visibleModels = [];
let activeModel = -1;

const short = (n) => (n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1000)}k`);
const modelValue = (provider, model) => `${provider.id}::${model.id}`;

function modelChoice(value = selectedModel) {
	const [providerId, modelId] = value.split("::");
	const provider = shelf?.providers.find((entry) => entry.id === providerId);
	const model = provider?.models.find((entry) => entry.id === modelId);
	return provider && model ? { provider, model } : null;
}

function closeModelMenu(restore = true) {
	$("setup-model-list").hidden = true;
	$("setup-model").setAttribute("aria-expanded", "false");
	$("setup-model").removeAttribute("aria-activedescendant");
	if (restore) $("setup-model").value = modelChoice()?.model.id ?? "";
	activeModel = -1;
}

function activateModel(index) {
	const options = $("setup-model-list").querySelectorAll('[role="option"]');
	if (!options.length) return;
	activeModel = (index + options.length) % options.length;
	options.forEach((option, at) => option.classList.toggle("active", at === activeModel));
	const active = options[activeModel];
	$("setup-model").setAttribute("aria-activedescendant", active.id);
	active.scrollIntoView({ block: "nearest" });
}

function showModelMenu(query = "") {
	const needle = query.trim().toLowerCase();
	visibleModels = [];
	const groups = [];
	for (const provider of shelf?.providers ?? []) {
		const models = provider.models.filter((model) =>
			`${provider.id} ${provider.name} ${model.id}`.toLowerCase().includes(needle),
		);
		if (!models.length) continue;
		const options = models.map((model) => {
			const choice = { provider, model };
			const index = visibleModels.push(choice) - 1;
			return h(
				"button",
				{
					id: `setup-model-option-${index}`,
					type: "button",
					role: "option",
					"aria-selected": modelValue(provider, model) === selectedModel,
					onmousedown: (event) => event.preventDefault(),
					onclick: () => chooseModel(choice),
				},
				h(
					"span",
					{ class: "model-check", "aria-hidden": "true" },
					modelValue(provider, model) === selectedModel ? "✓" : "",
				),
				h("span", { class: "model-name" }, model.id),
				h(
					"span",
					{ class: "model-meta" },
					`${model.context ? short(model.context) : "unknown context"}${model.reasoning ? " · reasoning" : ""}`,
				),
			);
		});
		groups.push(
			h(
				"div",
				{ class: "combobox-group", role: "group", "aria-label": provider.name },
				h("div", { class: "combobox-heading" }, provider.name),
				options,
			),
		);
	}
	if (!groups.length) groups.push(h("div", { class: "combobox-empty" }, "No matching models"));
	$("setup-model-list").replaceChildren(...groups);
	$("setup-model-list").hidden = false;
	$("setup-model").setAttribute("aria-expanded", "true");
	activeModel = -1;
}

function chooseModel(choice) {
	selectedModel = modelValue(choice.provider, choice.model);
	$("setup-model").value = choice.model.id;
	closeModelMenu(false);
	fillSizes(Number($("setup-context").value));
	$("setup-note").textContent = choice.model.reasoning ? "" : "this model has no reasoning setting";
}

async function openSetup(what) {
	starting = what ?? null;
	shelf ??= await window.blit.catalog();
	closeModelMenu(false);
	const config = starting
		? { provider: shelf.suggested?.provider, model: shelf.suggested?.model, context: shelf.context, thinking: "medium" }
		: {
				provider: state.session.provider,
				model: state.session.model,
				context: state.session.contextBudget ?? shelf.context,
				thinking: state.session.thinking ?? "off",
			};

	selectedModel = `${config.provider ?? ""}::${config.model ?? ""}`;
	const initial = modelChoice() ?? {
		provider: shelf.providers[0],
		model: shelf.providers[0]?.models[0],
	};
	if (initial.provider && initial.model) {
		selectedModel = modelValue(initial.provider, initial.model);
		$("setup-model").value = initial.model.id;
	}
	$("setup-thinking").replaceChildren(
		...shelf.thinking.map((level) => h("option", { value: level, selected: level === config.thinking }, level)),
	);
	fillSizes(config.context);
	$("setup-note").textContent = initial.model?.reasoning ? "" : "this model has no reasoning setting";

	$("setup-title").textContent = starting ? `New chat in ${shortPath(starting.workdir)}` : "This chat";
	$("setup-go").textContent = starting ? "Start" : "Apply";
	$("setup").hidden = false;
}

/** Only the sizes this model can actually hold. */
function fillSizes(current) {
	const [, model] = pickedModel();
	const ceiling = model?.context || Infinity;
	const offered = SIZES.filter((size) => size <= ceiling);
	if (current && !offered.includes(current)) offered.push(current);
	$("setup-context").replaceChildren(
		...offered
			.sort((a, b) => a - b)
			.map((size) => h("option", { value: size, selected: size === current }, `${short(size)} tokens`)),
	);
}

function pickedModel() {
	const [provider, id] = selectedModel.split("::");
	const found = shelf?.providers.find((entry) => entry.id === provider);
	return [provider, found?.models.find((model) => model.id === id), id];
}

$("setup-model").addEventListener("focus", (event) => {
	event.target.select();
	showModelMenu();
});
$("setup-model").addEventListener("input", (event) => showModelMenu(event.target.value));
$("setup-model").addEventListener("keydown", (event) => {
	if (event.key === "ArrowDown" || event.key === "ArrowUp") {
		event.preventDefault();
		if ($("setup-model-list").hidden) showModelMenu();
		activateModel(activeModel + (event.key === "ArrowDown" ? 1 : -1));
	} else if (event.key === "Enter" && activeModel >= 0) {
		event.preventDefault();
		chooseModel(visibleModels[activeModel]);
	} else if (event.key === "Escape" && !$("setup-model-list").hidden) {
		event.preventDefault();
		event.stopPropagation();
		closeModelMenu();
	} else if (event.key === "Tab") {
		closeModelMenu();
	}
});
$("setup-model-toggle").addEventListener("click", () => {
	if ($("setup-model-list").hidden) {
		$("setup-model").focus();
		showModelMenu();
	} else {
		closeModelMenu();
	}
});
document.addEventListener("pointerdown", (event) => {
	if (!event.target.closest(".combobox")) closeModelMenu();
});

$("setup-close").addEventListener("click", () => {
	closeModelMenu();
	$("setup").hidden = true;
});

$("setup-go").addEventListener("click", async () => {
	const [provider, , id] = pickedModel();
	const choice = {
		provider,
		model: id,
		contextBudget: Number($("setup-context").value),
		thinking: $("setup-thinking").value,
	};
	closeModelMenu();
	$("setup").hidden = true;
	if (starting) await open({ workdir: starting.workdir, choice });
	else await window.blit.configure(choice);
});

$("chat-config").addEventListener("click", () => state && openSetup());

$("pick").addEventListener("click", async () => {
	const picked = await window.blit.pickFolder();
	if (picked) await open({ workdir: picked.workdir, session: picked.sessions[0]?.id });
});

/* -- the state ------------------------------------------------------------- */

window.blit.onState((next) => {
	state = next;
	document.body.classList.toggle("empty", !state);
	if (!state) {
		$("nothing").hidden = false;
		return;
	}
	active = state.key;
	working = new Set(state.working);
	draw();
});

window.blit.onWorking((keys) => {
	working = new Set(keys);
	mark();
});

/** Which chat the panes currently hold, so a switch is noticed here and only here. */
let drawn = null;

function draw() {
	const { session, screen, windows: liveWindows } = state;
	if (state.key !== drawn) {
		drawn = state.key;
		pick += 1;
		viewing = null;
		replay = null;
		frozen = null;
		inspecting = null;
		document.body.classList.remove("scrubbing");
		$("doc").hidden = true;
		fillStrip($("doc-steps"), [], null);
		// A different chat is a different everything: nothing carries over.
		cards.clear();
		said.clear();
		$("screen").replaceChildren();
		$("turns").replaceChildren();
	}
	const liveTurns = liveWindows.find((win) => win.app === "chat")?.data.turns ?? [];
	// Named from the live conversation, even while the column is showing a frame:
	// the title is which chat this is, not which step you are looking at.
	const opening = liveTurns.find((turn) => turn.who === "user");
	$("chat-title").textContent = (opening?.text ?? "New chat").replace(/\s+/g, " ").slice(0, 60);
	$("chat-title").title = session.id;
	$("chat-workdir").textContent = session.workdir.replace(/^\/Users\/[^/]+/, "~");
	$("chat-workdir").title = session.workdir;
	// One line, one control: the model, what it is allowed to read, and how hard
	// it is allowed to think are a single choice about this chat.
	$("chat-config").textContent = [
		session.model,
		session.contextBudget ? `${tokens(session.contextBudget)} ctx` : null,
		`reasoning ${session.thinking ?? "off"}`,
	]
		.filter(Boolean)
		.join("  ·  ");
	const replayed = viewing != null && replay?.windows;
	const windows = replayed ? replay.windows : liveWindows;
	const shown = replayed && replay.screenView ? replay.screenView : screen;
	// What the screen costs now, and what the chat has cost so far. The cache
	// figure is the one worth the width: it is the difference between a turn that
	// costs cents and one that costs a fraction of one.
	$("screen-cost").textContent = [
		`${tokens(shown.used)} / ${tokens(shown.budget)} tok`,
		viewing != null ? `viewing step ${viewing}` : `step ${session.step}`,
		state.spending ? `cache ${Math.round(state.spending.cached * 100)}%` : null,
		state.spending ? `$${state.spending.cost.toFixed(3)}` : null,
	]
		.filter(Boolean)
		.join(" · ");
	const chatData = replayed ? replay.windows.find((win) => win.app === "chat")?.data : null;
	const turns = Array.isArray(chatData?.turns)
		? chatData.turns
		: viewing != null
			? turnsAt(liveTurns, viewing)
			: liveTurns;
	drawFrameStrips();
	// A message appeared: this chat may have just got its name, and it may have
	// moved within its project. Nothing else redraws the rail — a list that
	// reshuffles itself while you read it is worse than one that is out of date.
	if (drawChat(turns)) drawRail();
	// The cards are the selected frame, and a live tick must not rebuild them:
	// each one is a JSON of its lines.
	if (!replayed || frozen !== replay) {
		frozen = replayed ? replay : null;
		drawMeter(windows, shown);
		drawScreen(windows, viewing ?? session.step);
	}
	mark();
	if (state.doc && !inspecting) {
		fillStrip($("doc-steps"), [], null);
		showDoc(state.doc.title, state.doc.body);
	}
}

function tokens(n) {
	return n >= 10000 ? `${(n / 1000).toFixed(0)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

/** The prompt, to scale: one segment per window, width in tokens. */
function drawMeter(windows, screen) {
	const meter = $("meter");
	meter.replaceChildren();
	for (const win of windows.filter((w) => w.onScreen && w.view.cost > 0)) {
		meter.append(
			h("div", {
				class: "seg",
				style: `flex: ${win.view.cost} 0 0; background: var(--${win.app})`,
				title: `${win.id} ${win.app} ${win.title} · ~${tokens(win.view.cost)} tok`,
				onclick: () => cards.get(win.id)?.el.scrollIntoView({ behavior: "smooth", block: "center" }),
			}),
		);
	}
	const free = Math.max(0, screen.budget - screen.used);
	// Not to scale with the rest: a 200k budget with 9k on it would draw every
	// window as a hairline. The free space is a hint, not a measurement.
	if (free > 0) meter.append(h("div", { class: "free", title: `${tokens(free)} tok unspent` }));
}

/**
 * The conversation, patched by key.
 *
 * It used to be three counters — messages shown, notes shown, messages last
 * seen — which is a second model of the conversation kept beside the real one,
 * and it was wrong in two ways at once: the counters were indices into a feed
 * that gets trimmed, so a long chat re-showed old asides and swallowed new
 * ones; and whether to clear them depended on the order two IPC messages
 * happened to arrive in. Everything here has a stable id, so use it.
 *
 * Returns whether anything was said that the rail should know about.
 */
function drawChat(turns) {
	const box = $("turns");
	const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;

	// The agent's asides sort to where they happened — `after` is how many turns
	// had been said at the time — so a later message cannot push one down.
	const notes = state.feed.filter(
		(item) => item.kind === "note" && (viewing == null || item.after <= turns.length),
	);
	const entries = [
		...turns.map((turn, index) => ({ id: turn.id, at: index + 1, turn })),
		...notes.map((note) => ({ id: note.id, at: note.after + 0.5, note })),
	].sort((a, b) => a.at - b.at);

	let spoke = false;
	let previous = null;
	for (const entry of entries) {
		let el = said.get(entry.id);
		if (!el) {
			el = entry.note
				? h("div", { class: "turn note" }, entry.note.note)
				: entry.turn.who === "user"
					? h("div", { class: "turn user" }, entry.turn.text)
					: h("div", { class: "turn agent", html: entry.turn.html ?? "" });
			said.set(entry.id, el);
			spoke ||= Boolean(entry.turn);
		}
		// `after` puts a node before ones already on screen only when an aside
		// arrives late; the common case moves nothing.
		if (previous ? previous.nextSibling !== el : box.firstChild !== el) {
			box.insertBefore(el, previous ? previous.nextSibling : box.firstChild);
		}
		previous = el;
	}
	for (const [id, el] of said) {
		if (entries.some((entry) => entry.id === id)) continue;
		el.remove();
		said.delete(id);
	}

	drawBusy();
	if (atBottom) box.scrollTop = box.scrollHeight;
	return spoke;
}

/**
 * What it is doing, in its own terms.
 *
 * blit reports the model's own state in one word — `thinking`, `writing`,
 * `calling` — where "calling" means it is writing the arguments of a tool call.
 * That is the truth during the request and it is jargon, so it is said in words
 * and the character count comes along as the sign of life. The moment there is
 * an actual action it takes over: a person watching wants `sh  pytest -q`, not
 * a verb about a request.
 */
/**
 * What it is doing, said the way a person would say it.
 *
 * blit reports two states, and only two: a tool call that has a name, or the
 * model producing text nobody will read. So there is no "calling" and no
 * "acting" here either — writing out `sh pytest -q` and running it are one
 * wait, and the longer half is the writing. The verb names the work, not the
 * mechanism.
 */
const SAYS = {
	sh: (a) => ["Running", a.command],
	read: (a) => ["Reading", a.path],
	write: (a) => ["Writing", a.path],
	edit: (a) => ["Editing", a.path],
	ls: (a) => ["Browsing", a.path ?? "the working directory"],
	glob: (a) => ["Looking for", a.glob ?? a.pattern],
	grep: (a) => ["Searching for", a.pattern],
	think: () => ["Thinking", ""],
	chat_send: () => ["Sending a reply", ""],
	chat_find: (a) => ["Searching the conversation for", a.query],
	note_add: (a) => ["Noting", a.text],
	note_update: () => ["Rewriting a note", ""],
	note_remove: () => ["Dropping a note", ""],
	task_add: (a) => ["Planning", a.text],
	task_update: (a) => ["Marking a task", a.status],
	scroll_window: () => ["Scrolling a window", ""],
	resize: () => ["Resizing a window", ""],
	close: () => ["Closing a window", ""],
	focus: () => ["Focusing a window", ""],
};

function saying(busy) {
	if (busy.action) {
		const say = SAYS[busy.action];
		const [verb, detail] = say ? say(busy.arguments ?? {}) : [busy.action, ""];
		return [verb, String(detail ?? "").replace(/\s+/g, " ").trim()];
	}
	// Nothing named yet: it is producing text for itself. The character count is
	// the only sign of life there is, so it is the only thing worth saying.
	return ["Thinking", busy.text?.match(/· ([\d.]+k? chars)$/)?.[1] ?? ""];
}

function drawBusy() {
	const line = $("doing");
	if (!state.busy || viewing != null) {
		line.hidden = true;
		return;
	}
	const [verb, detail] = saying(state.busy);
	line.replaceChildren(
		...[
			h("span", { class: "pulse" }),
			h("span", { class: "act" }, h("span", { class: "tool" }, verb), detail ? h("span", { class: "dim" }, detail) : null),
			h("button", { class: "ghost stop", onclick: () => window.blit.interrupt() }, "stop"),
			// `replaceChildren` is a DOM method, not `h`: it stringifies whatever it
			// is handed, so a `null` in this list becomes the word "null" on screen.
		].filter(Boolean),
	);
	line.hidden = false;
}

// Links are rendered without an `href`, so nothing navigates by accident; the
// click is caught here and handed to the browser.
$("turns").addEventListener("click", (event) => {
	const link = event.target.closest("a[data-url]");
	if (link) window.blit.openExternal(link.dataset.url);
});

/* -- the screen ------------------------------------------------------------ */

/** Everything about a window that would change what is drawn. */
function signature(win) {
	return JSON.stringify([win.title, win.status, win.view, win.collapsed, win.onScreen, win.data]);
}

function drawScreen(windows, step) {
	const screen = $("screen");
	const seen = new Set();

	for (const win of windows) {
		seen.add(win.id);
		let card = cards.get(win.id);
		if (!card) {
			card = build(win);
			cards.set(win.id, card);
		}
		update(card, win, step);
	}

	for (const [id, card] of cards) {
		if (seen.has(id)) continue;
		card.el.remove();
		cards.delete(id);
	}

	// Paint order is the prompt's order, so it is the page's order too — that is
	// the one thing this view shows that the text screen also shows, and they
	// should agree.
	const wanted = windows.map((win) => cards.get(win.id).el);
	const current = [...screen.children];
	if (wanted.length !== current.length || wanted.some((el, i) => current[i] !== el)) {
		screen.replaceChildren(...wanted);
	}
}

function build(win) {
	const app = h("span", { class: "app" }, win.app);
	const title = h("span", { class: "title" });
	const holding = h("span", { class: "holding" });
	const lock = h("span", {
		class: "lock",
		title: "locked — the agent cannot close this one",
		html: '<svg viewBox="0 0 12 12" aria-hidden="true"><rect x="2.4" y="5.3" width="7.2" height="5.2" rx="1.3"/><path d="M4.1 5.3V3.9a1.9 1.9 0 0 1 3.8 0v1.4"/></svg>',
	});
	const cost = h("span", { class: "cost" });
	const bodyBox = h("div", { class: "body" });
	const edge = h("div", { class: "edge" });
	// A window shows all of itself. It is a window, not a viewport onto one: the
	// agent's own screen has no scrollbar, and a card that hides half its content
	// behind an inner scroll is this app inventing a limit the harness does not
	// have. The column scrolls; the cards do not. The title bar folds one away
	// when it is in the road.
	const header = h(
		"header",
		{
			title: "click to fold",
			onclick: () => el.classList.toggle("shut"),
		},
		app,
		title,
		holding,
		lock,
		cost,
	);
	const el = h("article", { class: "win", style: `--app: var(--${win.app}, var(--ink3))` }, header, bodyBox, edge);
	return { el, bodyBox, title, holding, lock, cost, edge, sig: null };
}

function update(card, win, step) {
	card.title.textContent = win.title;
	card.holding.textContent = win.title === win.status ? "" : win.status;
	card.el.classList.toggle("locked", win.locked);
	card.cost.textContent = win.onScreen
		? `~${tokens(win.view.cost)}${win.fixed ? ` / ${tokens(win.fixed)} pinned` : ` / ${tokens(win.budget)}`} tok`
		: "off screen";
	card.el.classList.toggle("offscreen", !win.onScreen);
	card.el.classList.toggle("fresh", win.changedAt === step && step > 0);
	const edge = edgeText(win);
	card.edge.textContent = edge ?? "";
	card.edge.hidden = edge === null;

	const sig = signature(win);
	if (sig === card.sig) return;
	card.sig = sig;
	card.bodyBox.replaceChildren(body(win));
}

/**
 * What the window is holding versus what of it reached the model.
 *
 * This line is the app's reason to exist. In a transcript there is nothing to
 * say here — everything ever read is in the context, forever. Here a window is
 * a view with a price, and the difference between what it holds and what it can
 * afford to show is a thing the agent is silently living with.
 *
 * Null when there is nothing to say — a window whose whole content is in the
 * prompt is the ordinary case, and a line under every card repeating it is a
 * line nobody reads, which is how the one that matters gets missed.
 */
function edgeText(win) {
	if (!win.onScreen) return "in the workspace, not in this turn's prompt";
	if (win.collapsed) return `stood down to one line — ${win.view.total} line(s) behind it`;
	const shown = Math.max(0, win.view.to - win.view.from + 1);
	if (shown >= win.view.total) return null;
	return `${shown} of ${win.view.total} line(s) in the prompt · lines ${win.view.from}–${win.view.to}`;
}

/* -- the pager ------------------------------------------------------------- */

/**
 * Cut a system prompt on its `# ` headings. The line before the first heading
 * is a lede, not a section: one sentence, not worth a fold of its own.
 */
function byHeading(text) {
	const parts = [];
	let title = null;
	let buf = [];
	const flush = () => {
		const body = buf.join("\n").replace(/^\n+/, "").replace(/\n+$/, "");
		if (title || body) parts.push({ title, body });
		buf = [];
	};
	for (const line of text.split("\n")) {
		const heading = /^# (.+)$/.exec(line);
		if (heading) {
			flush();
			title = heading[0];
		} else buf.push(line);
	}
	flush();
	return parts;
}

function fold(part) {
	if (!part.title) return h("p", { class: "doc-lede" }, part.body);
	return h(
		"details",
		{ class: "doc-fold", open: Boolean(part.open) },
		h("summary", {}, part.title),
		h("pre", part.wrap ? { class: "wrap" } : {}, part.body),
	);
}

function showDoc(title, content) {
	$("doc-title").textContent = title;
	const box = $("doc-scroll");
	box.replaceChildren();
	if (typeof content === "string") {
		box.append(h("pre", {}, content));
	} else {
		for (const role of content) {
			box.append(
				h(
					"section",
					{ class: role.break ? "doc-role break" : "doc-role" },
					h("h2", {}, role.name),
					...(role.body
						? [h("pre", role.wrap ? { class: "wrap" } : {}, role.body)]
						: role.parts.map(fold)),
				),
			);
		}
	}
	$("doc").hidden = false;
}

function closeDoc() {
	$("doc").hidden = true;
	inspecting = null;
	fillStrip($("doc-steps"), [], null);
}

$("doc-close").addEventListener("click", closeDoc);

function frameSteps() {
	return state?.steps ?? replay?.steps ?? [];
}

/**
 * The conversation as that frame found it.
 *
 * A frame is captured before the step's actions run, and both the user line
 * that triggered the step and the agent replies that step produces are stamped
 * with `workspace.step` *before* it increments — which is `frame.step - 1`.
 * Keep the user line (it was already in the prompt); drop this step's agent
 * replies (they had not been said yet).
 */
function turnsAt(turns, step) {
	const at = step - 1;
	return turns.filter((turn) => turn.step < at || (turn.step === at && turn.who === "user"));
}

function fillStrip(bar, steps, selected) {
	if (!bar) return;
	const sig = `${(steps ?? []).join("\0")}\n${selected ?? ""}`;
	if (bar.dataset.sig === sig) return;
	bar.dataset.sig = sig;
	if (!steps?.length) {
		bar.hidden = true;
		bar.replaceChildren();
		return;
	}
	bar.hidden = false;
	bar.replaceChildren(
		...steps.map((n) =>
			h(
				"button",
				{
					class: selected === n ? "doc-step on" : "doc-step",
					title: `step ${n}`,
					onclick: () => selectFrame(n),
				},
				String(n),
			),
		),
		h(
			"button",
			{
				class: selected == null ? "doc-step on live" : "doc-step live",
				title: "the live screen",
				onclick: () => selectFrame(null),
			},
			"now",
		),
	);
	bar.querySelector(".on")?.scrollIntoView({ inline: "center", block: "nearest" });
}

function drawFrameStrips() {
	const steps = frameSteps();
	fillStrip($("frames"), steps, viewing);
	if (!$("doc").hidden && inspecting) fillStrip($("doc-steps"), steps, viewing);
}

function inspectRoles(view) {
	const roles = [
		{ name: "system prompt", parts: byHeading(view.system) },
		{ name: "input", body: view.screen },
	];
	const out = view.output;
	if (out) {
		roles.push({
			name: "output",
			break: true,
			parts: [
				{ title: "# thinking", body: out.thinking || "(none)", open: true, wrap: true },
				{ title: "# text", body: out.text || "(none)", open: true, wrap: true },
				{
					title: "# calls",
					body: out.calls.length
						? out.calls.map((call) => `${call.name}(${JSON.stringify(call.arguments, null, 2)})`).join("\n\n")
						: "(none)",
					open: true,
					wrap: true,
				},
			],
		});
	} else {
		roles.push({ name: "output", body: "(no output yet)", break: true });
	}
	return roles;
}

function showInspect(view) {
	inspecting = view;
	const title = view.live
		? "as the model saw it · now"
		: view.pending && view.step === view.steps.at(-1)
			? `as the model saw it · step ${view.step} (this step still writing)`
			: `as the model saw it · step ${view.step}`;
	showDoc(title, inspectRoles(view));
	drawFrameStrips();
}

async function selectFrame(step) {
	const mine = ++pick;
	viewing = step;
	document.body.classList.toggle("scrubbing", step != null);
	if (step == null) {
		replay = null;
		if (state) draw();
		else drawFrameStrips();
	} else {
		drawFrameStrips();
	}
	const view = await window.blit.inspect(step);
	if (mine !== pick) return;
	if (step == null) {
		if (!$("doc").hidden && view) showInspect(view);
		return;
	}
	if (!view || view.live) return;
	replay = view;
	if (state) draw();
	if (!$("doc").hidden) showInspect(view);
}

async function openInspect() {
	const mine = pick;
	const view = await window.blit.inspect(viewing);
	if (mine !== pick || !view) return;
	showInspect(view);
}

$("show-screen").addEventListener("click", () => openInspect());

/* -- typing --------------------------------------------------------------- */

const input = $("input");

function grow() {
	input.style.height = "auto";
	input.style.height = `${Math.min(180, input.scrollHeight)}px`;
}

input.addEventListener("input", grow);
input.addEventListener("keydown", (event) => {
	// The return that commits a composition belongs to the input method, not to
	// us: typing pinyin and pressing enter to accept the characters would
	// otherwise send the message mid-word. `isComposing` is true on that event;
	// `keyCode === 229` is what a browser reports for a keypress the IME has
	// swallowed, and between them they cover every input method.
	if (event.isComposing || event.keyCode === 229) return;
	if (event.key === "Enter" && !event.shiftKey) {
		event.preventDefault();
		$("composer").requestSubmit();
	}
});

$("composer").addEventListener("submit", (event) => {
	event.preventDefault();
	const text = input.value.trim();
	if (!text) return;
	pick += 1;
	viewing = null;
	replay = null;
	document.body.classList.remove("scrubbing");
	if (state) draw();
	window.blit.send(text);
	input.value = "";
	grow();
});

document.addEventListener("keydown", (event) => {
	// ⌘\, as an editor folds its sidebar.
	if ((event.metaKey || event.ctrlKey) && (event.key === "\\" || event.code === "Backslash")) {
		event.preventDefault();
		toggleRail();
		return;
	}
	if (
		(event.key === "ArrowLeft" || event.key === "ArrowRight") &&
		!event.target.closest("textarea, input, select")
	) {
		const steps = frameSteps();
		if (steps.length) {
			event.preventDefault();
			if (viewing == null) {
				if (event.key === "ArrowLeft") selectFrame(steps.at(-1));
			} else {
				const at = Math.max(0, steps.indexOf(viewing));
				if (event.key === "ArrowLeft") {
					if (at > 0) selectFrame(steps[at - 1]);
				} else if (at < steps.length - 1) selectFrame(steps[at + 1]);
				else selectFrame(null);
			}
			return;
		}
	}
	if (event.key !== "Escape") return;
	if (!$("setup").hidden) {
		closeModelMenu();
		$("setup").hidden = true;
		return;
	}
	if (!$("doc").hidden) {
		closeDoc();
		return;
	}
	// Esc is stop, as it is in the terminal front end.
	if (state?.busy) window.blit.interrupt();
});

drawRail();
