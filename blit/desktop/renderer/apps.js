/** One renderer per app: the window's own contents, drawn as that app.
 *
 * blit's apps already hold their content as structure — a path and its regions,
 * a command and its exit code, a list of tasks. The prompt is a *rendering* of
 * that for a reader who can only take text. These are a second rendering, for a
 * reader who can take shape and colour, from the same structure. Neither is the
 * source of truth and neither parses the other.
 */

export const APPS = ["chat", "editor", "terminal", "files", "tasks", "notes", "journal"];

/**
 * An attribute value. `true` is the bare attribute; `false`, `null` and
 * `undefined` leave it off, so a conditional prop needs no wrapping.
 * @typedef {string | number | boolean | null | undefined} Attr
 */
/**
 * `onclick`, `onkeydown`, … — each typed by the event it will be handed.
 * @typedef {{ [K in keyof HTMLElementEventMap as `on${K}`]?: (event: HTMLElementEventMap[K]) => void }} Handlers
 */
/** @typedef {Handlers & { [attr: string]: Attr | ((event: never) => void) }} Props */
/**
 * What goes inside: nodes are appended, anything else is text, and the three
 * falsy non-values are skipped so a conditional child needs no wrapping either.
 * @typedef {Node | string | number | boolean | null | undefined} Child
 */

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Props} [props]
 * @param {...(Child | Child[])} children
 * @returns {HTMLElementTagNameMap[K]}
 */
export function h(tag, props = {}, ...children) {
	const node = document.createElement(tag);
	for (const [key, value] of Object.entries(props)) {
		if (value === null || value === undefined || value === false) continue;
		if (key === "class") node.className = String(value);
		else if (key === "html") node.innerHTML = String(value);
		else if (key.startsWith("on") && typeof value === "function") {
			node.addEventListener(key.slice(2), /** @type {EventListener} */ (value));
		} else node.setAttribute(key, value === true ? "" : String(value));
	}
	for (const child of children.flat()) {
		if (child === null || child === undefined || child === false) continue;
		node.append(child instanceof Node ? child : document.createTextNode(String(child)));
	}
	return node;
}

/**
 * Is buffer line `index` (0-based) in the slice that reached the model?
 * @param {BlitView} view
 * @param {number} index
 * @param {boolean} collapsed
 */
function inView(view, index, collapsed) {
	if (collapsed) return false;
	return index >= view.from - 1 && index < view.to;
}

/**
 * A file, with the parts the agent cannot currently see faded.
 *
 * The regions are what the agent asked for; the fade is what its budget could
 * afford. Both matter and they are different things: a window holding 400 lines
 * of which 40 are in the prompt is an agent working from a tenth of what it
 * thinks it opened, and no other agent GUI can show you that because no other
 * harness knows.
 *
 * @param {BlitWindow} win
 */
function editorBody(win) {
	const { regions } = /** @type {BlitEditorData} */ (win.data);
	/** @type {HTMLElement[]} */
	const rows = [];
	for (const region of regions) {
		if (region.gap > 0) rows.push(h("div", { class: "gap" }, `⋯ ${region.gap} line(s) not shown ⋯`));
		region.lines.forEach((line, i) => {
			const at = region.bufferFrom + i;
			rows.push(
				h(
					"div",
					{ class: inView(win.view, at, win.collapsed) ? "row" : "row out" },
					h("span", { class: "n" }, String(region.from + i + 1)),
					h("span", { class: "src" }, line === "" ? " " : line),
				),
			);
		});
		if (region.clipped) rows.push(h("div", { class: "gap" }, `⋯ ${region.clipped} more line(s) ⋯`));
	}
	if (!rows.length) rows.push(h("div", { class: "stub" }, "nothing open"));
	return h("div", { class: "code" }, rows);
}

/** @param {BlitWindow} win */
function terminalBody(win) {
	const { command, code, cwd, lines, dropped } = /** @type {BlitTerminalData} */ (win.data);
	// blit leads the buffer with the command when the title bar had to cut it
	// short. The card has room for the whole of it up there, so drop the repeat —
	// but keep the buffer index, which is what says whether a line is in context.
	const from = lines[0] === `$ ${command}` ? 1 : 0;
	const out = lines.slice(from).map((line, i) => {
		const at = dropped + from + i;
		return h("span", { class: inView(win.view, at, win.collapsed) ? "" : "out" }, `${line}\n`);
	});
	return h(
		"div",
		{ class: "term" },
		command
			? h(
					"div",
					{ class: "cmd" },
					h("span", { class: "sigil" }, "$"),
					h("span", { class: "line" }, command),
					code === null ? null : h("span", { class: code === 0 ? "code-ok" : "code-bad" }, `exit ${code}`),
				)
			: h("div", { class: "cmd" }, h("span", { class: "sigil" }, "·"), h("span", {}, cwd || "no command yet")),
		h("pre", {}, out.length ? out : "(no output)"),
	);
}

/** @param {BlitWindow} win */
function filesBody(win) {
	const { entries, mode, dropped } = /** @type {BlitFilesData} */ (win.data);
	const rows = entries.map((entry, i) => {
		const at = dropped + i;
		const cls = inView(win.view, at, win.collapsed) ? "row" : "row out";
		if (mode === "list") {
			return h(
				"div",
				{ class: cls },
				h("span", { class: "name" }, entry.name),
				h("span", { class: "meta" }, entry.meta),
			);
		}
		return h(
			"div",
			{ class: cls },
			h("span", { class: "where" }, `${entry.name}${entry.line ? `:${entry.line}` : ""}`),
			h("span", { class: "hit" }, (entry.text ?? "").trim()),
		);
	});
	return h("div", { class: "list" }, rows.length ? rows : h("div", { class: "stub" }, "nothing matched"));
}

/** @type {Record<string, string>} */
const MARK = { todo: "☐", doing: "●", done: "☑", dropped: "⊗" };

/** @param {BlitWindow} win */
function tasksBody(win) {
	const { projects } = /** @type {BlitTasksData} */ (win.data);
	if (!projects.length) return h("div", { class: "stub" }, "no plan yet");
	return h(
		"div",
		{ class: "tasks" },
		projects.map((project) =>
			h(
				"div",
				{ class: "project" },
				project.name ? h("h4", {}, project.name) : null,
				project.tasks.map((task) =>
					h(
						"div",
						{ class: `task ${task.status}` },
						h("span", { class: "mark" }, MARK[task.status] ?? "☐"),
						h(
							"span",
							{ class: "what" },
							// The text is struck out when the task is done; the acceptance is
							// not, and it cannot be a descendant of what is — a decoration
							// propagates to everything inside it and nothing inside can undo it.
							h("span", { class: "text" }, task.text),
							task.acceptance ? h("span", { class: "acceptance" }, task.acceptance) : null,
							// How the check actually came out, which is a different claim from
							// what the check was — and was being labelled as if it were it.
							task.note ? h("span", { class: "outcome" }, task.note) : null,
						),
					),
				),
			),
		),
	);
}

/** @param {BlitWindow} win */
function notesBody(win) {
	const { notes } = /** @type {BlitNotesData} */ (win.data);
	if (!notes.length) return h("div", { class: "stub" }, "nothing noted yet");
	return h(
		"div",
		{ class: "notes" },
		notes.map((note) =>
			h(
				"div",
				{ class: "note-row" },
				h("span", { class: "id" }, note.id),
				h("span", {}, note.text, note.source ? h("span", { class: "src" }, `  — ${note.source}`) : null),
			),
		),
	);
}

/**
 * What it has done, grouped by step.
 *
 * The grouping is the point, and it is blit's own: everything in one step was
 * issued at once and could not inform anything else in it.
 *
 * @param {BlitWindow} win
 */
function journalBody(win) {
	const { entries } = /** @type {BlitJournalData} */ (win.data);
	if (!entries.length) return h("div", { class: "stub" }, "nothing done yet");
	// The step number is a column of its own and the operations hang off it,
	// indented — the shape blit's own `/journal` uses in the terminal. Everything
	// in one step was issued at once and could not inform anything else in it,
	// which is the fact this layout exists to make obvious.
	/** @type {{ step: number, ops: BlitJournalEntry[] }[]} */
	const steps = [];
	for (const entry of entries) {
		const last = steps[steps.length - 1];
		if (last?.step === entry.step) last.ops.push(entry);
		else steps.push({ step: entry.step, ops: [entry] });
	}
	return h(
		"div",
		{ class: "journal" },
		steps.map(({ step, ops }) =>
			h(
				"div",
				{ class: "step-group" },
				h("div", { class: "no" }, `s${step}`),
				h(
					"div",
					{ class: "ops" },
					ops.map((entry) =>
						h(
							"div",
							{ class: "op" },
							h("span", { class: "tool" }, entry.tool),
							h("span", { class: "what" }, args(entry.args) || entry.note.split("\n")[0]),
						),
					),
				),
			),
		),
	);
}

/** The stored arguments, for a person: `{"path":"a.py"}` is `a.py`. */
export const OBVIOUS = new Set(["command", "text", "path", "pattern", "target", "summary", "note"]);
/** @param {string} raw */
export function args(raw) {
	/** @type {unknown} */
	let parsed;
	try {
		parsed = JSON.parse(raw || "{}");
	} catch {
		return raw;
	}
	if (!parsed || typeof parsed !== "object") return String(raw);
	return Object.entries(parsed)
		.map(([key, value]) => {
			const text = typeof value === "string" ? value : JSON.stringify(value);
			const short = text.length > 90 ? `${text.slice(0, 90)}…` : text;
			return OBVIOUS.has(key) ? short : `${key}=${short}`;
		})
		.join("  ")
		.replace(/\n/g, " ⏎ ");
}

/**
 * Keyed by app. Each body reads `win.data` as its own app's shape: the wire
 * pairs `app` and `data` by convention rather than by a discriminant, and
 * `structured()` below is the runtime check that the pairing held before any
 * body is trusted with it.
 * @type {Record<string, (win: BlitWindow) => HTMLElement>}
 */
const BODIES = {
	editor: editorBody,
	terminal: terminalBody,
	files: filesBody,
	tasks: tasksBody,
	notes: notesBody,
	journal: journalBody,
	// The conversation is the left column. Drawing it twice would say the app has
	// two conversations; it has one window, and this is what it costs.
	chat: (win) => {
		const { turns } = /** @type {BlitChatData} */ (win.data);
		return h("div", { class: "stub" }, `${turns.length} message(s) — on the left`);
	},
};

/** @param {BlitWindow} win */
export function body(win) {
	const render = BODIES[win.app];
	if (render && structured(win)) return render(win);
	const lines = "lines" in win.data ? win.data.lines : [];
	return h("pre", { class: "plain" }, lines.join("\n"));
}

/** @param {BlitWindow} win */
function structured(win) {
	const data = win.data;
	switch (win.app) {
		case "editor":
			return "regions" in data && Array.isArray(data.regions);
		case "terminal":
			return "command" in data && Array.isArray(data.lines);
		case "files":
			return "entries" in data && Array.isArray(data.entries);
		case "tasks":
			return "projects" in data && Array.isArray(data.projects);
		case "notes":
			return "notes" in data && Array.isArray(data.notes);
		case "journal":
			return "entries" in data && Array.isArray(data.entries);
		case "chat":
			return "turns" in data && Array.isArray(data.turns);
		default:
			return false;
	}
}
