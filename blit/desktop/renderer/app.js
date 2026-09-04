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

/**
 * An element of the page, by id.
 *
 * Every id asked for here is in `index.html`, so a miss is a broken page and not
 * a state to handle. `kind` is the element's own class, for the few whose API
 * goes beyond `HTMLElement` — a field's `value`, a form's `requestSubmit`.
 *
 * @template {HTMLElement} [T=HTMLElement]
 * @param {string} id
 * @param {new () => T} [kind]
 * @returns {T}
 */
function $(id, kind) {
	const el = document.getElementById(id);
	if (!(el instanceof (kind ?? HTMLElement))) throw new Error(`#${id} is not on the page`);
	return /** @type {T} */ (el);
}

/** @type {BlitState | null} */
let state = null;
/**
 * The keys of the chats that are working right now.
 * @type {Set<string>}
 */
let working = new Set();
/** @type {string | null} */
let active = null;
/**
 * One card on the screen: the pieces `update()` writes into, and `sig`, a JSON
 * of everything that would change the body — so a live tick rebuilds only the
 * windows that changed.
 * @typedef {{
 *   el: HTMLElement,
 *   bodyBox: HTMLElement,
 *   title: HTMLElement,
 *   holding: HTMLElement,
 *   lock: HTMLElement,
 *   cost: HTMLElement,
 *   edge: HTMLElement,
 *   sig: string | null,
 * }} Card
 */
/**
 * window id → card
 * @type {Map<string, Card>}
 */
const cards = new Map();
/**
 * turn or note id → element. The conversation is patched by key, like the cards.
 * @type {Map<string, HTMLElement>}
 */
const said = new Map();
/**
 * Completed frame being shown, or null for the live workspace.
 * @type {number | null}
 */
let viewing = null;
/**
 * Inspect payload for `viewing`, when it is a completed step.
 * @type {BlitInspect | null}
 */
let replay = null;
/**
 * The `replay` object last painted onto the screen, so a live tick does not re-stringify it.
 * @type {BlitInspect | null}
 */
let frozen = null;
/**
 * The inspector overlay's last payload, when it is open.
 * @type {BlitInspect | null}
 */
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
/** @typedef {{ rail: number, conversation: number | null, noRail: boolean }} Layout */
/** @type {Layout} */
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

/**
 * Whatever of the layout was remembered. Trusted as written: it is this page's
 * own JSON, and a field it does not have falls back to the default beside it.
 * @returns {Partial<Layout>}
 */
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

/**
 * @param {HTMLElement} grip
 * @param {"rail" | "conversation"} key
 * @param {number} min
 * @param {number} max
 */
function draggable(grip, key, min, max) {
	grip.addEventListener("pointerdown", (event) => {
		event.preventDefault();
		const startX = event.clientX;
		const startWidth = key === "conversation" ? conversationWidth() : layout[key];
		grip.classList.add("dragging");
		/** @param {PointerEvent} moved */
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
	$("no-keys").hidden = data.keyed;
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

/**
 * @param {string} workdir
 * @param {BlitChatSummary} session
 */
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
		if (!(row instanceof HTMLElement)) continue;
		const key = row.dataset.key ?? "";
		row.classList.toggle("on", key === active);
		row.classList.toggle("busy", working.has(key));
	}
}

/**
 * `~/…/scratchpad/basket`: the end of a path is the part that identifies it.
 * @param {string} path
 */
function shortPath(path) {
	const home = path.replace(/^\/Users\/[^/]+/, "~");
	const parts = home.split("/").filter(Boolean);
	if (parts.length <= 3) return home;
	return `${home.startsWith("~") ? "~" : ""}/…/${parts.slice(-2).join("/")}`;
}

/** @param {number} at */
function when(at) {
	if (!at) return "";
	const days = (Date.now() - at) / 86400000;
	if (days < 1) return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
	if (days < 7) return `${Math.floor(days)}d`;
	return new Date(at).toLocaleDateString([], { month: "numeric", day: "numeric" });
}

/** @param {BlitOpenRequest} what */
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
/** @type {BlitCatalog | null} */
let shelf = null;
/**
 * `{ workdir }` when the dialog is starting a chat, null when it is editing one.
 * @type {{ workdir: string } | null}
 */
let starting = null;
let selectedModel = "::";
/**
 * A row of the picker: a model there is a key for, or a provider there is not —
 * choosing the second asks for the key.
 * @typedef {{ provider: BlitProvider, model: BlitModel } | { want: { id: string, name: string } }} ModelOption
 */
/** @type {ModelOption[]} */
let visibleModels = [];
let activeModel = -1;

// The dialog's fields, by their own classes: what is typed and chosen in them
// is read back, and `HTMLElement` has no `value`.
const modelField = $("setup-model", HTMLInputElement);
const contextField = $("setup-context", HTMLSelectElement);
const thinkingField = $("setup-thinking", HTMLSelectElement);
const slackField = $("setup-slack", HTMLSelectElement);

/** @param {number} n */
const short = (n) => (n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1000)}k`);
/**
 * @param {BlitProvider} provider
 * @param {BlitModel} model
 */
const modelValue = (provider, model) => `${provider.id}::${model.id}`;

function modelChoice(value = selectedModel) {
	const [providerId, modelId] = value.split("::");
	const provider = shelf?.providers.find((entry) => entry.id === providerId);
	const model = provider?.models.find((entry) => entry.id === modelId);
	return provider && model ? { provider, model } : null;
}

function closeModelMenu(restore = true) {
	$("setup-model-list").hidden = true;
	modelField.setAttribute("aria-expanded", "false");
	modelField.removeAttribute("aria-activedescendant");
	if (restore) modelField.value = modelChoice()?.model.id ?? "";
	activeModel = -1;
}

/** @param {number} index — into the options shown; wraps at either end */
function activateModel(index) {
	const options = $("setup-model-list").querySelectorAll('[role="option"]');
	if (!options.length) return;
	activeModel = (index + options.length) % options.length;
	options.forEach((option, at) => {
		option.classList.toggle("active", at === activeModel);
	});
	const active = options[activeModel];
	if (!active) return;
	modelField.setAttribute("aria-activedescendant", active.id);
	active.scrollIntoView({ block: "nearest" });
}

function showModelMenu(query = "") {
	const needle = query.trim().toLowerCase();
	visibleModels = [];
	/** @type {HTMLElement[]} */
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
	// The offered providers there is no key for, at the end of the same list. A
	// provider that is simply absent reads as one blit cannot talk to, and the
	// only thing ever missing was a key nobody was asked for. They are options
	// like any other so the keyboard can reach them; what choosing one does is
	// ask for the key.
	const wants = (shelf?.wants ?? []).filter((provider) =>
		`${provider.id} ${provider.name}`.toLowerCase().includes(needle),
	);
	if (wants.length) {
		groups.push(
			h(
				"div",
				{ class: "combobox-group", role: "group", "aria-label": "needs a key" },
				h("div", { class: "combobox-heading" }, "needs a key"),
				wants.map((provider) => {
					const index = visibleModels.push({ want: provider }) - 1;
					return h(
						"button",
						{
							id: `setup-model-option-${index}`,
							type: "button",
							role: "option",
							"aria-selected": "false",
							onmousedown: (event) => event.preventDefault(),
							onclick: () => chooseModel({ want: provider }),
						},
						h("span", { class: "model-check", "aria-hidden": "true" }, ""),
						h("span", { class: "model-name" }, provider.name),
						h("span", { class: "model-meta" }, "add a key…"),
					);
				}),
			),
		);
	}
	if (!groups.length) groups.push(h("div", { class: "combobox-empty" }, "No matching models"));
	$("setup-model-list").replaceChildren(...groups);
	$("setup-model-list").hidden = false;
	modelField.setAttribute("aria-expanded", "true");
	activeModel = -1;
}

/** @param {ModelOption} choice */
function chooseModel(choice) {
	// Not a model: a provider with no key. Ask for the key instead, and leave the
	// picker as it was — `openKeys` brings it back when the key is saved.
	if ("want" in choice) {
		closeModelMenu();
		openKeys(choice.want.id);
		return;
	}
	selectedModel = modelValue(choice.provider, choice.model);
	modelField.value = choice.model.id;
	closeModelMenu(false);
	fillSizes(Number(contextField.value));
	$("setup-note").textContent = choice.model.reasoning ? "" : "this model has no reasoning setting";
}

/**
 * Open the dialog, optionally on a provider the caller has in mind.
 *
 * `prefer` is what a key just added answers with: the point of typing a key was
 * to use that provider, so the picker comes back with it selected rather than
 * with whatever was selected before it existed.
 *
 * @param {{ workdir: string } | null} [what]
 * @param {{ provider?: string, model?: string | null }} [prefer]
 */
async function openSetup(what, prefer) {
	starting = what ?? null;
	shelf ??= await window.blit.catalog();
	closeModelMenu(false);
	// A chat being edited is the one on screen; a chat being started has none yet.
	const editing = starting ? null : state;
	const config = {
		...(editing
			? {
					provider: editing.session.provider,
					model: editing.session.model,
					context: editing.session.contextBudget ?? shelf.context,
					thinking: editing.session.thinking ?? "off",
				}
			: {
					provider: shelf.suggested?.provider,
					model: shelf.suggested?.model,
					context: shelf.context,
					thinking: "medium",
				}),
		// A key that was just added answers with the provider it was added for:
		// the point of typing it was to use that one, so the picker opens on it
		// rather than on whatever was chosen before it could exist.
		...prefer,
	};

	selectedModel = `${config.provider ?? ""}::${config.model ?? ""}`;
	const initial = modelChoice() ?? {
		provider: shelf.providers[0],
		model: shelf.providers[0]?.models[0],
	};
	if (initial.provider && initial.model) {
		selectedModel = modelValue(initial.provider, initial.model);
		modelField.value = initial.model.id;
	}
	thinkingField.replaceChildren(
		...shelf.thinking.map((level) => h("option", { value: level, selected: level === config.thinking }, level)),
	);
	fillSizes(config.context);
	$("setup-note").textContent = initial.model?.reasoning ? "" : "this model has no reasoning setting";

	// Only on a new chat. Which Slack an agent is only makes sense at the moment
	// a session is made — its open windows are views of that account, and swapping
	// it underneath them would leave the screen showing another workspace's
	// channels by their ids.
	$("setup-slack-field").hidden = !starting;
	if (starting) void fillSlack();

	$("setup-title").textContent = starting ? `New chat in ${shortPath(starting.workdir)}` : "This chat";
	$("setup-go").textContent = starting ? "Start" : "Apply";
	$("setup").hidden = false;
}

/**
 * Which Slack accounts a new chat can be pointed at.
 *
 * Discovered, not listed: an account exists exactly when somebody has put a
 * token under its name, so the only honest answer is what the store holds. When
 * it holds nothing the field says so and sends you where you can fix it, rather
 * than offering an empty menu.
 */
async function fillSlack() {
	slackList = await window.blit.slackAccounts();
	slackField.replaceChildren(
		h("option", { value: "" }, slackList.length ? "none" : "none — add one in API keys…"),
		...slackList.map((account) => h("option", { value: account.id }, account.id)),
	);
	slackField.disabled = false;
}

/**
 * Only the sizes this model can actually hold.
 * @param {number} current
 */
function fillSizes(current) {
	const [, model] = pickedModel();
	const ceiling = model?.context || Infinity;
	const offered = SIZES.filter((size) => size <= ceiling);
	if (current && !offered.includes(current)) offered.push(current);
	contextField.replaceChildren(
		...offered
			.sort((a, b) => a - b)
			.map((size) => h("option", { value: size, selected: size === current }, `${short(size)} tokens`)),
	);
}

/**
 * The provider id, the model (when the shelf has it) and the model id, as picked.
 * @returns {[string | undefined, BlitModel | undefined, string | undefined]}
 */
function pickedModel() {
	const [provider, id] = selectedModel.split("::");
	const found = shelf?.providers.find((entry) => entry.id === provider);
	return [provider, found?.models.find((model) => model.id === id), id];
}

modelField.addEventListener("focus", () => {
	modelField.select();
	showModelMenu();
});
modelField.addEventListener("input", () => showModelMenu(modelField.value));
modelField.addEventListener("keydown", (event) => {
	if (event.key === "ArrowDown" || event.key === "ArrowUp") {
		event.preventDefault();
		if ($("setup-model-list").hidden) showModelMenu();
		activateModel(activeModel + (event.key === "ArrowDown" ? 1 : -1));
	} else if (event.key === "Enter" && activeModel >= 0) {
		event.preventDefault();
		const choice = visibleModels[activeModel];
		if (choice) chooseModel(choice);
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
		modelField.focus();
		showModelMenu();
	} else {
		closeModelMenu();
	}
});
document.addEventListener("pointerdown", (event) => {
	if (!(event.target instanceof Element && event.target.closest(".combobox"))) closeModelMenu();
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
		contextBudget: Number(contextField.value),
		thinking: thinkingField.value,
		// Only a new chat carries one, and only if one was picked: choosing an
		// account is what turns the app on, because an app with no account behind
		// it is a capability the agent finds out it does not have by using it.
		...(starting && slackField.value ? { slack: slackField.value } : {}),
	};
	closeModelMenu();
	$("setup").hidden = true;
	if (starting) await open({ workdir: starting.workdir, choice });
	else await window.blit.configure(choice);
});

$("chat-config").addEventListener("click", () => state && openSetup());

/* -- keys: which providers this machine can talk to ------------------------ */

/**
 * The panel exists because the model picker could only ever show providers that
 * were already configured, and a provider that is missing from a list reads as
 * one the app does not support. It supported all of them; nobody had been asked
 * for the key. So the key is asked for in the place its absence is noticed —
 * from the picker, and from an empty app that has no provider at all.
 *
 * No key is ever held here. The page is told which providers are configured,
 * from where, and enough of each key to tell two apart; the main process keeps
 * the rest.
 */
/** @type {BlitKey[]} */
let keyList = [];
/**
 * The Slack workspaces this machine has a token for.
 * @type {BlitSlackAccount[]}
 */
let slackList = [];
/**
 * The workspace whose removal has been asked for once, or null.
 * @type {string | null}
 */
let dropping = null;
/** Whatever the last paste answered with, shown in the panel. */
let slackNote = "";
/**
 * The provider whose row is open for typing, or null.
 * @type {string | null}
 */
let typing = null;
/**
 * The service that row's key is for, once somebody picks one.
 * @type {string | null}
 */
let typingService = null;
/**
 * The provider whose Remove has been pressed once.
 * @type {string | null}
 */
let forgetting = null;
/** Whatever the last write had to say — a rejected key, mostly. */
let keyNote = "";
/**
 * An endpoint as the form holds it: every field a string while it is being
 * typed, plus what the last probe said and whether one is in flight.
 * @typedef {{
 *   name: string,
 *   api: string,
 *   baseUrl: string,
 *   key: string,
 *   models: string,
 *   context: number,
 *   reasoning: boolean,
 *   note: string,
 *   busy: boolean,
 * }} EndpointDraft
 */
/**
 * The endpoint being described, or null when the panel is showing its rows.
 * @type {EndpointDraft | null}
 */
let adding = null;
/**
 * The protocols an endpoint can speak. Asked for once.
 * @type {BlitApi[] | null}
 */
let apis = null;
/** Was the model picker underneath when this opened? Then it is where we go back to. */
let cameFromSetup = false;

/** @param {string} [focus] the provider whose row opens for typing */
async function openKeys(focus) {
	cameFromSetup = !$("setup").hidden;
	typing = focus ?? null;
	forgetting = null;
	adding = null;
	keyNote = "";
	// Shown first, and filled second.
	//
	// A page can be newer than the process it talks to: the packaged app does not
	// watch its sources, so a window left open across an edit has this file's
	// latest and the main process's oldest. Every call below is then a verb that
	// does not exist yet, and asking for them *before* revealing the panel turned
	// that into a button that does nothing — the one failure a person cannot
	// report, because there is nothing to report.
	$("keys").hidden = false;
	try {
		keyList = await window.blit.keys();
		slackList = await window.blit.slackAccounts();
		// Only the endpoint form needs these, so a main process too old to answer
		// costs that form its protocol list and nothing else.
		apis ??= (await window.blit.apis?.()) ?? null;
	} catch (error) {
		console.error("keys:", error);
		const why = error instanceof Error ? error.message : String(error);
		// The common case said plainly. "No handler registered for 'blit:keys'" is
		// true and useless; what it means is that this window has outlived the
		// process it is talking to, and the fix is not in this dialog.
		keyNote = /No handler registered/.test(why)
			? "this window is newer than the app running it — quit and reopen Blit"
			: `${why} — quit and reopen Blit`;
	}
	drawKeys();
}

function closeKeys() {
	$("keys").hidden = true;
	typing = null;
	forgetting = null;
	// The picker was left with a "needs a key" row selected; whether or not a key
	// was added, it should be showing a model again.
	if (cameFromSetup && !$("setup").hidden) openSetup(starting);
	cameFromSetup = false;
}

function drawKeys() {
	$("key-rows").replaceChildren(...(adding ? endpointForm(adding) : keyRows()));
	// The footer is the dialog's decision, in both of its states: what else you
	// could do on the left, what this button will do on the right, and why it
	// might not work between them. The rows only ever act on themselves.
	$("keys-add").textContent = adding ? "Cancel" : "Add an endpoint…";
	$("keys-go").textContent = adding ? "Add endpoint" : "Done";
	const note = $("keys-note");
	note.classList.toggle("error", Boolean(adding?.note && !adding.note.startsWith("found")));
	if (adding) note.textContent = adding.note;
	else
		note.replaceChildren(
			"Saved to ",
			h("code", {}, "~/.blit/.env"),
			" — the ",
			h("code", {}, "blit"),
			" command reads it too.",
		);
	$("key-rows").querySelector("input")?.focus();
}

/**
 * The providers by name, then the endpoints this machine was told about.
 *
 * Two groups because they are two different kinds of thing: one list is what
 * this app knows how to reach and only wants a key for, the other is somebody's
 * own machine — and only the second can be taken away again.
 */
function keyRows() {
	const known = keyList.filter((entry) => !entry.custom);
	const custom = keyList.filter((entry) => entry.custom);
	return [
		// Whatever went wrong reaching the main process, said in the panel rather
		// than only in a console nobody has open.
		...(keyNote && !typing
			? [
					h(
						"div",
						{ class: "key-row" },
						h("span", { class: "key-name" }),
						h("span", { class: "key-what error" }, keyNote),
					),
				]
			: []),
		...known.map(keyRow),
		...(custom.length ? [h("div", { class: "key-heading" }, "your endpoints"), ...custom.map(keyRow)] : []),
		h("div", { class: "key-heading" }, "slack workspaces"),
		...slackRows(),
	];
}

/**
 * The Slack workspaces this machine can speak into.
 *
 * In the key panel because that is what they are — a credential this machine
 * holds, kept in the same `~/.blit/.env` under the same permissions — and
 * because this is where somebody looks when a new chat's Slack menu is empty.
 *
 * The name is not asked for. A person pasting a bot token has no idea what to
 * call it, and a name they invent will not match what Slack calls the workspace;
 * `auth.test` answers with the team, so the paste verifies the token and names
 * the account in one round trip. A token that does not work is refused here
 * rather than found out on the agent's first `list`, three screens later.
 */
function slackRows() {
	const rows = slackList.map((account) =>
		h(
			"div",
			{ class: "key-row" },
			h("span", { class: "key-name" }, account.id),
			h("span", { class: "key-what dim", title: account.env }, `bot token · ${account.env}`),
			h(
				"span",
				{ class: "key-do" },
				h(
					"button",
					{
						class: dropping === account.id ? "warn" : "ghost",
						onclick: async () => {
							if (dropping !== account.id) {
								dropping = account.id;
								return drawKeys();
							}
							dropping = null;
							slackNote = "";
							slackList = (await window.blit.removeSlackAccount(account.id)).accounts;
							drawKeys();
						},
					},
					dropping === account.id ? "Really remove" : "Remove",
				),
			),
		),
	);
	const paste = h("input", {
		type: "password",
		placeholder: "xoxb-… — a bot token; the workspace names itself",
		autocomplete: "off",
		spellcheck: "false",
		onkeydown: async (event) => {
			if (event.key !== "Enter") return;
			const token = paste.value.trim();
			if (!token) return;
			slackNote = "checking…";
			drawKeys();
			const result = await window.blit.addSlackAccount(token);
			slackNote = result.ok ? `added ${result.team} as ${result.id}` : result.error;
			if (result.ok) slackList = result.accounts;
			drawKeys();
		},
	});
	rows.push(
		h(
			"div",
			{ class: "key-row" },
			h("span", { class: "key-name" }, "add one"),
			h("span", { class: "key-what" }, paste),
			h(
				"span",
				{ class: "key-do" },
				slackNote ? h("span", { class: slackNote.startsWith("added") ? "dim" : "error" }, slackNote) : null,
			),
		),
	);
	return rows;
}

/**
 * Which of a brand's endpoints its key is for.
 *
 * A select rather than two rows, because they are not two providers to a person:
 * they are one company with a mainland-China service and an international one,
 * and you have an account with exactly one of them. Shown while typing the key —
 * the moment the answer is known — and afterwards on any brand that has more
 * than one, so a wrong guess is one click to fix rather than a re-typed key.
 */
/**
 * @param {BlitKey} entry
 * @param {(service: string) => void} onPick
 */
function serviceChoice(entry, onPick) {
	if (!entry.services || entry.services.length < 2) return null;
	return h(
		"select",
		{
			class: "key-input service",
			onchange: (event) => {
				if (event.target instanceof HTMLSelectElement) onPick(event.target.value);
			},
		},
		entry.services.map((service) =>
			h(
				"option",
				{ value: service.id, selected: service.id === entry.service },
				`${service.where}${service.host ? ` · ${service.host}` : ""}`,
			),
		),
	);
}

/** @param {BlitKey} entry */
function keyRow(entry) {
	const edit = () => {
		typing = entry.id;
		typingService = entry.service;
		forgetting = null;
		keyNote = "";
		drawKeys();
	};
	// Two presses, because neither of these can be undone: a key is usually shown
	// once by whoever issued it, and an endpoint takes its key with it.
	const removal = h(
		"button",
		{
			class: forgetting === entry.id ? "warn" : "ghost",
			onclick: () => {
				if (forgetting !== entry.id) {
					forgetting = entry.id;
					drawKeys();
				} else forget(entry);
			},
		},
		forgetting === entry.id ? (entry.custom ? "Really remove it" : "Really remove") : "Remove",
	);
	// An endpoint is described by where it is and what it speaks; a provider this
	// app already knows needs no describing, so its row says only which key it
	// has. Both say it in the same column.
	const said = entry.custom
		? `${entry.source ? `${entry.hint} · ` : "no key · "}${entry.api ?? ""} · ${entry.baseUrl ?? ""}`
		: entry.hint || "no key";
	// Where a key is issued, when the provider has somewhere to send you.
	const site = entry.console;
	const parts =
		typing === entry.id
			? typingRow(entry)
			: entry.source === "env"
				? [
						// The one state this panel cannot edit. `loadKeys` uses `??=`, so a
						// variable exported in the shell wins over the file at every launch,
						// and a Replace button here would write a line that never gets read.
						h("span", { class: "key-what dim" }, `${entry.hint} · from ${entry.env} in the environment`),
						entry.custom ? h("span", { class: "key-do" }, removal) : null,
					]
				: entry.source === "file"
					? [
							// The row is one line and a URL is not: what does not fit is
							// still worth being able to read.
							h(
								"span",
								{ class: entry.custom ? "key-what dim" : "key-what mono", title: said },
								said,
								// A configured brand with more than one endpoint keeps its
								// chooser: the key does not say which service it is for, so
								// this is the only place the answer can be corrected.
								serviceChoice(entry, (service) => pickService(entry, service)),
							),
							h("span", { class: "key-do" }, h("button", { class: "ghost", onclick: edit }, "Replace"), removal),
						]
					: [
							h("span", { class: "key-what dim" }, said),
							h(
								"span",
								{ class: "key-do" },
								site
									? h("button", { class: "ghost", onclick: () => window.blit.openExternal(site) }, "Get one ↗")
									: null,
								h("button", { onclick: edit }, "Add key"),
								entry.custom ? removal : null,
							),
						];
	return h(
		"div",
		{ class: `key-row${typing === entry.id ? " open" : ""}` },
		h("span", { class: "key-name" }, entry.name),
		...parts,
		typing === entry.id && keyNote ? h("span", { class: "key-note error" }, keyNote) : null,
	);
}

/** @param {BlitKey} entry */
function typingRow(entry) {
	const field = h("input", {
		type: "password",
		class: "key-input mono",
		placeholder: entry.env,
		spellcheck: "false",
		autocomplete: "off",
		onkeydown: (event) => {
			// Escape belongs to the field it is typed in: it should abandon the key,
			// not the panel behind it.
			event.stopPropagation();
			if (event.key === "Enter") save(entry, field.value, typingService);
			if (event.key === "Escape") {
				typing = null;
				keyNote = "";
				drawKeys();
			}
		},
	});
	return [
		h(
			"span",
			{ class: "key-what" },
			serviceChoice(entry, (service) => (typingService = service)),
			field,
		),
		h(
			"span",
			{ class: "key-do" },
			h(
				"button",
				{
					class: "ghost",
					onclick: () => {
						typing = null;
						keyNote = "";
						drawKeys();
					},
				},
				"Cancel",
			),
			h("button", { onclick: () => save(entry, field.value, typingService) }, "Save"),
		),
	];
}

/**
 * A saved key changes what the app can talk to, so everything that describes
 * that is stale: the shelf the picker is drawn from, and the empty state's
 * claim that nothing can answer.
 *
 * @param {BlitKeysResult} result
 */
async function keysChanged(result) {
	keyList = result.keys;
	keyNote = result.ok ? "" : result.error;
	shelf = null;
	$("no-keys").hidden = keyList.some((entry) => entry.source);
	return result.ok;
}

/**
 * @param {BlitKey} entry
 * @param {string} service
 */
async function pickService(entry, service) {
	await keysChanged(await window.blit.setService(entry.id, service));
	drawKeys();
}

/**
 * @param {BlitKey} entry
 * @param {string} value
 * @param {string | null} service
 */
async function save(entry, value, service) {
	if (!(await keysChanged(await window.blit.setKey(entry.id, value, service ?? entry.service)))) {
		drawKeys();
		return;
	}
	typing = null;
	// The reason anybody typed this was to use that provider, so hand the picker
	// back with it chosen — not with whatever was chosen before it could be.
	if (cameFromSetup) {
		cameFromSetup = false;
		$("keys").hidden = true;
		await openSetup(starting, { provider: entry.service ?? entry.id, model: entry.model });
		return;
	}
	drawKeys();
}

/** @param {BlitKey} entry */
async function forget(entry) {
	// An endpoint is not a key: taking its key away would leave a provider in the
	// picker that cannot answer. Remove the whole definition, key included.
	await keysChanged(entry.custom ? await window.blit.removeProvider(entry.id) : await window.blit.removeKey(entry.id));
	forgetting = null;
	drawKeys();
}

/* -- an endpoint of your own ----------------------------------------------- */

/**
 * Everything pi cannot guess about a machine on your network, asked for once.
 *
 * The protocol is a choice and not a detection, because a URL does not say what
 * it speaks and guessing wrong fails at the first turn with a parse error. The
 * context window is asked for because the screen is sized from it: a wrong
 * number is not a cosmetic mistake, it is a prompt that overflows.
 */
const CONTEXTS = [8_000, ...SIZES];

/** @param {EndpointDraft} draft */
function endpointForm(draft) {
	const shape = apis?.find((entry) => entry.id === draft.api) ?? apis?.[0];
	/**
	 * Keep a typed field's text as it is typed.
	 * @param {"name" | "baseUrl" | "key" | "models"} key
	 * @returns {(event: Event) => void}
	 */
	const set = (key) => (event) => {
		const field = event.target;
		if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) draft[key] = field.value;
	};
	/**
	 * @param {string} label
	 * @param {...HTMLElement} rest
	 */
	const row = (label, ...rest) => h("div", { class: "key-row" }, h("span", { class: "key-name" }, label), ...rest);

	const models = h("textarea", {
		class: "key-input models",
		rows: 4,
		spellcheck: "false",
		placeholder: "one model id per line",
		oninput: set("models"),
	});
	models.value = draft.models;

	return [
		row(
			"Name",
			// The one field here holding prose rather than a machine string.
			h(
				"span",
				{ class: "key-what" },
				h("input", {
					class: "key-input prose",
					value: draft.name,
					placeholder: "my proxy",
					oninput: set("name"),
				}),
			),
		),
		row(
			"Speaks",
			h(
				"span",
				{ class: "key-what" },
				h(
					"select",
					{
						class: "key-input",
						onchange: (event) => {
							if (!(event.target instanceof HTMLSelectElement)) return;
							draft.api = event.target.value;
							drawKeys(); // the URL hint belongs to the protocol
						},
					},
					(apis ?? []).map((entry) => h("option", { value: entry.id, selected: entry.id === draft.api }, entry.label)),
				),
			),
		),
		row(
			"URL",
			h(
				"span",
				{ class: "key-what" },
				h("input", {
					class: "key-input",
					value: draft.baseUrl,
					placeholder: shape?.hint ?? "https://host/v1",
					oninput: set("baseUrl"),
				}),
			),
		),
		row(
			"Key",
			h(
				"span",
				{ class: "key-what" },
				h("input", {
					class: "key-input",
					type: "password",
					value: draft.key,
					placeholder: "the endpoint's API key",
					autocomplete: "off",
					oninput: set("key"),
				}),
			),
		),
		row(
			"Models",
			h("span", { class: "key-what" }, models),
			h(
				"span",
				{ class: "key-do" },
				// Offered, not required: a gateway may not implement the models
				// endpoint, and three ids are quicker to type than to debug.
				h("button", { class: "ghost", disabled: draft.busy, onclick: probe }, draft.busy ? "Asking…" : "Fetch"),
			),
		),
		row(
			"Context",
			h(
				"span",
				{ class: "key-what" },
				h(
					"select",
					{
						class: "key-input",
						onchange: (event) => {
							if (event.target instanceof HTMLSelectElement) draft.context = Number(event.target.value);
						},
					},
					CONTEXTS.map((size) =>
						h("option", { value: size, selected: size === draft.context }, `${short(size)} tokens`),
					),
				),
			),
		),
		row(
			"Reasoning",
			h(
				"span",
				{ class: "key-what" },
				h(
					"label",
					{ class: "key-check" },
					h("input", {
						type: "checkbox",
						checked: draft.reasoning,
						onchange: (event) => {
							if (event.target instanceof HTMLInputElement) draft.reasoning = event.target.checked;
						},
					}),
					"these models think",
				),
			),
		),
	];
}

/**
 * Ask the endpoint what it serves, and fill the list in with the answer.
 *
 * The draft is held for the round trip: Cancel can put the form away while the
 * endpoint is still being asked, and the answer then belongs to the draft it
 * was asked for, not to whatever the panel is showing by the time it arrives.
 */
async function probe() {
	const draft = adding;
	if (!draft) return;
	draft.busy = true;
	draft.note = "";
	drawKeys();
	const result = await window.blit.probeModels({ api: draft.api, baseUrl: draft.baseUrl, key: draft.key });
	draft.busy = false;
	if (result.ok) {
		draft.models = result.models.join("\n");
		draft.note = `found ${result.models.length} model(s)`;
	} else draft.note = result.error;
	drawKeys();
}

async function addEndpoint() {
	// Held across the write, as `probe()` holds it across its question.
	const draft = adding;
	if (!draft) return;
	const result = await window.blit.addProvider({
		name: draft.name,
		api: draft.api,
		baseUrl: draft.baseUrl,
		key: draft.key,
		models: draft.models
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter(Boolean),
		context: draft.context,
		reasoning: draft.reasoning,
	});
	await keysChanged(result);
	if (!result.ok) {
		draft.note = result.error;
		drawKeys();
		return;
	}
	// Straight back to the picker when that is where this started, on the endpoint
	// that was just described — it is the reason anybody filled a form in, and its
	// first model is the one it named first.
	const added = keyList.find((entry) => entry.custom && entry.name === draft.name.trim());
	adding = null;
	if (cameFromSetup && added) {
		cameFromSetup = false;
		$("keys").hidden = true;
		await openSetup(starting, { provider: added.id, model: added.model });
		return;
	}
	drawKeys();
}

$("keys-add").addEventListener("click", () => {
	adding = adding
		? null
		: {
				name: "",
				api: apis?.[0]?.id ?? "openai-completions",
				baseUrl: "",
				key: "",
				models: "",
				context: 128_000,
				reasoning: false,
				note: "",
				busy: false,
			};
	keyNote = "";
	drawKeys();
});

$("keys-go").addEventListener("click", () => (adding ? addEndpoint() : closeKeys()));

$("keys-close").addEventListener("click", closeKeys);
$("setup-keys").addEventListener("click", () => openKeys());
$("no-keys-go").addEventListener("click", () => openKeys());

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

/**
 * Which chat the panes currently hold, so a switch is noticed here and only here.
 * @type {string | null}
 */
let drawn = null;

/**
 * The conversation a set of windows carries, when its chat window has one.
 * @param {BlitWindow[] | null | undefined} windows
 * @returns {BlitTurn[] | null}
 */
function turnsOf(windows) {
	const data = windows?.find((win) => win.app === "chat")?.data;
	return data && "turns" in data ? data.turns : null;
}

function draw() {
	// Only ever called with a state to draw; the guard is for the checker.
	if (!state) return;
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
	const liveTurns = turnsOf(liveWindows) ?? [];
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
	// The frame being scrubbed to, once its inspect has arrived; `viewing` alone
	// is not enough, because the click that set it may still be in flight.
	const frame = viewing != null && replay?.windows ? replay : null;
	const windows = frame?.windows ?? liveWindows;
	const shown = frame?.screenView ?? screen;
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
	const turns = turnsOf(frame?.windows) ?? (viewing != null ? turnsAt(liveTurns, viewing) : liveTurns);
	drawFrameStrips();
	// A message appeared: this chat may have just got its name, and it may have
	// moved within its project. Nothing else redraws the rail — a list that
	// reshuffles itself while you read it is worse than one that is out of date.
	if (drawChat(state, turns)) drawRail();
	// The cards are the selected frame, and a live tick must not rebuild them:
	// each one is a JSON of its lines.
	if (!frame || frozen !== frame) {
		frozen = frame;
		drawMeter(windows, shown);
		drawScreen(windows, viewing ?? session.step);
	}
	mark();
	if (state.doc && !inspecting) {
		fillStrip($("doc-steps"), [], null);
		showDoc(state.doc.title, state.doc.body);
	}
}

/** @param {number} n */
function tokens(n) {
	return n >= 10000 ? `${(n / 1000).toFixed(0)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

/**
 * The prompt, to scale: one segment per window, width in tokens.
 * @param {BlitWindow[]} windows
 * @param {BlitScreen} screen
 */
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
 *
 * @param {BlitState} now — the state being drawn
 * @param {BlitTurn[]} turns — the conversation as of the step being looked at
 */
function drawChat(now, turns) {
	const box = $("turns");
	const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;

	// The agent's asides sort to where they happened — `after` is how many turns
	// had been said at the time — so a later message cannot push one down.
	const notes = now.feed
		.filter((item) => item.kind === "note")
		.filter((item) => viewing == null || item.after <= turns.length);
	const entries = [
		...turns.map((turn, index) => ({ id: turn.id, at: index + 1, turn, note: null })),
		...notes.map((note) => ({ id: note.id, at: note.after + 0.5, turn: null, note })),
	].sort((a, b) => a.at - b.at);

	let spoke = false;
	/** @type {HTMLElement | null} */
	let previous = null;
	for (const entry of entries) {
		let el = said.get(entry.id);
		if (!el) {
			el = entry.turn
				? entry.turn.who === "user"
					? h("div", { class: "turn user" }, entry.turn.text)
					: h("div", { class: "turn agent", html: entry.turn.html ?? "" })
				: h("div", { class: "turn note" }, entry.note.note);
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

	drawBusy(now.busy);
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
 *
 * Each takes the call's arguments as the model wrote them, and says a verb and
 * the one detail worth the width.
 * @type {Record<string, (a: Record<string, unknown>) => [string, unknown]>}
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
	// One action for every app now, so the label has to read the verb rather than
	// the tool name. `post` to the person is a reply; `post` to a channel says
	// which channel; anything else is named as the app plus what was asked of it.
	app: (a) => {
		const input = String(a.input ?? "").trim();
		const [verb, ...rest] = input.split(/\s+/);
		const detail = rest.join(" ");
		if (verb === "post")
			return a.app === "chat" ? ["Sending a reply", ""] : [`Posting in ${a.app}`, detail.split(/\s+/)[0] ?? ""];
		if (verb === "find") return ["Searching for", detail];
		if (verb === "open") return [`Opening in ${a.app}`, detail];
		return [`${a.app}: ${verb || "…"}`, detail];
	},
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

/**
 * @param {BlitDoing} busy
 * @returns {[string, string]} — the verb, and the detail
 */
function saying(busy) {
	if (busy.action) {
		const say = SAYS[busy.action];
		const [verb, detail] = say ? say(busy.arguments ?? {}) : [busy.action, ""];
		return [
			verb,
			String(detail ?? "")
				.replace(/\s+/g, " ")
				.trim(),
		];
	}
	// Nothing named yet: it is producing text for itself. The character count is
	// the only sign of life there is, so it is the only thing worth saying.
	return ["Thinking", busy.text?.match(/· ([\d.]+k? chars)$/)?.[1] ?? ""];
}

/** @param {BlitDoing | null} busy */
function drawBusy(busy) {
	const line = $("doing");
	if (!busy || viewing != null) {
		line.hidden = true;
		return;
	}
	const [verb, detail] = saying(busy);
	line.replaceChildren(
		...[
			h("span", { class: "pulse" }),
			h(
				"span",
				{ class: "act" },
				h("span", { class: "tool" }, verb),
				detail ? h("span", { class: "dim" }, detail) : null,
			),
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
	const link = event.target instanceof Element ? event.target.closest("a[data-url]") : null;
	const url = link?.getAttribute("data-url");
	if (url) window.blit.openExternal(url);
});

/* -- the screen ------------------------------------------------------------ */

/**
 * Everything about a window that would change what is drawn.
 * @param {BlitWindow} win
 */
function signature(win) {
	return JSON.stringify([win.title, win.status, win.view, win.collapsed, win.onScreen, win.data]);
}

/**
 * @param {BlitWindow[]} windows
 * @param {number} step — the one being looked at, so a window it changed reads as fresh
 */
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
	const wanted = windows.flatMap((win) => cards.get(win.id)?.el ?? []);
	const current = [...screen.children];
	if (wanted.length !== current.length || wanted.some((el, i) => current[i] !== el)) {
		screen.replaceChildren(...wanted);
	}
}

/**
 * @param {BlitWindow} win
 * @returns {Card}
 */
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

/**
 * @param {Card} card
 * @param {BlitWindow} win
 * @param {number} step
 */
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
 *
 * @param {BlitWindow} win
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
 * One fold of a document: a heading and what was under it, or a lede with no
 * heading. `open` and `wrap` are the inspector's, for output worth reading whole.
 * @typedef {{ title: string | null, body: string, open?: boolean, wrap?: boolean }} Part
 */
/**
 * One role of a request, drawn as a section: either a body shown whole, or a
 * list of parts each folded on its heading.
 * @typedef {{ name: string, break?: boolean } & ({ body: string, parts?: undefined } | { parts: Part[], body?: undefined })} Role
 */

/**
 * Cut a system prompt on its `# ` headings. The line before the first heading
 * is a lede, not a section: one sentence, not worth a fold of its own.
 * @param {string} text
 */
function byHeading(text) {
	/** @type {Part[]} */
	const parts = [];
	/** @type {string | null} */
	let title = null;
	/** @type {string[]} */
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

/** @param {Part} part */
function fold(part) {
	if (!part.title) return h("p", { class: "doc-lede" }, part.body);
	return h(
		"details",
		{ class: "doc-fold", open: Boolean(part.open) },
		h("summary", {}, part.title),
		h("pre", part.wrap ? { class: "wrap" } : {}, part.body),
	);
}

/**
 * @param {string} title
 * @param {string | Role[]} content — one body, or a request by role
 */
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
					...(role.parts ? role.parts.map(fold) : [h("pre", {}, role.body)]),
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
 *
 * @param {BlitTurn[]} turns
 * @param {number} step
 */
function turnsAt(turns, step) {
	const at = step - 1;
	return turns.filter((turn) => turn.step < at || (turn.step === at && turn.who === "user"));
}

/**
 * The strip of steps, one button each and `now` for the live screen.
 * @param {HTMLElement} bar
 * @param {number[]} steps
 * @param {number | null} selected
 */
function fillStrip(bar, steps, selected) {
	const sig = `${steps.join("\0")}\n${selected ?? ""}`;
	if (bar.dataset.sig === sig) return;
	bar.dataset.sig = sig;
	if (!steps.length) {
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

/** @param {BlitInspect} view */
function inspectRoles(view) {
	/** @type {Role[]} */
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

/** @param {BlitInspect} view */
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

/** @param {number | null} step — a recorded step, or null for the live screen */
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

const input = $("input", HTMLTextAreaElement);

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
		$("composer", HTMLFormElement).requestSubmit();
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
	const inField = event.target instanceof Element && event.target.closest("textarea, input, select");
	if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && !inField) {
		const steps = frameSteps();
		if (steps.length) {
			event.preventDefault();
			if (viewing == null) {
				const last = steps.at(-1);
				if (event.key === "ArrowLeft" && last !== undefined) selectFrame(last);
			} else {
				const at = Math.max(0, steps.indexOf(viewing));
				const before = steps[at - 1];
				const after = steps[at + 1];
				if (event.key === "ArrowLeft") {
					if (before !== undefined) selectFrame(before);
				} else if (after !== undefined) selectFrame(after);
				else selectFrame(null);
			}
			return;
		}
	}
	if (event.key !== "Escape") return;
	if (!$("keys").hidden) {
		closeKeys();
		return;
	}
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
