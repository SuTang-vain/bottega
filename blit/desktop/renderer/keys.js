/** Which providers this machine can talk to, and which accounts it holds.
 *
 * This exists because the model picker could only ever show providers that
 * were already configured, and a provider missing from a list reads as one the
 * app does not support. It supported all of them; nobody had been asked for the
 * key. So the key is asked for in the place its absence is noticed — from the
 * picker, from an empty app that has no provider at all — and kept where every
 * other credential is.
 *
 * No key is ever held here. The page is told which providers are configured,
 * from where, and enough of each key to tell two apart; the main process keeps
 * the rest. The rows are drawn into whatever pane asks for them; the pane says
 * how to redraw itself and what to do when a key changes what is true.
 */

import { h } from "./apps.js";
import { dropShelf, SIZES, short } from "./dom.js";

/** @type {BlitKey[]} */
let keyList = [];
/**
 * The Slack workspaces this machine has a token for.
 * @type {BlitSlackAccount[]}
 */
let slackList = [];
/**
 * The protocols an endpoint can speak. Asked for once.
 * @type {BlitApi[] | null}
 */
let apis = null;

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
 * The workspace whose removal has been asked for once, or null.
 * @type {string | null}
 */
let dropping = null;
/** Whatever the last paste answered with. */
let slackNote = "";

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
 * The endpoint being described, or null when the pane is showing its rows.
 * @type {EndpointDraft | null}
 */
let adding = null;

/**
 * The provider a key was just saved for. A picker that sent somebody here to
 * get a key comes back pointed at it: the point of typing the key was to use
 * that provider.
 * @type {{ provider: string, model: string | null } | null}
 */
let saved = null;

/** How the pane showing these rows redraws itself. */
let redraw = () => {};
/**
 * What the page does when a key changes what the app can talk to.
 * @type {(keyed: boolean) => void}
 */
let changed = () => {};

/** @param {{ draw: () => void, changed: (keyed: boolean) => void }} pane */
export function attachKeys(pane) {
	redraw = pane.draw;
	changed = pane.changed;
}

/**
 * Ask the main process what is configured. `focus` opens a provider's row for
 * typing, for the caller who already knows which key is missing.
 * @param {string} [focus]
 */
export async function loadKeys(focus) {
	typing = focus ?? null;
	typingService = null;
	forgetting = null;
	dropping = null;
	keyNote = "";
	slackNote = "";
	try {
		[keyList, slackList] = await Promise.all([window.blit.keys(), window.blit.slackAccounts()]);
		apis ??= (await window.blit.apis?.()) ?? null;
	} catch (error) {
		console.error("keys:", error);
		const why = error instanceof Error ? error.message : String(error);
		keyNote = /No handler registered/.test(why)
			? "this window is newer than the app running it — quit and reopen Blit"
			: `${why} — quit and reopen Blit`;
	}
}

export function anyKey() {
	return keyList.some((entry) => entry.source);
}

/** The provider a key was saved for since the last time anybody asked, if any. */
export function takeSaved() {
	const answer = saved;
	saved = null;
	return answer;
}

/** The note the pane's footer shows while an endpoint is being described, else nothing. */
export function endpointNote() {
	return adding ? { text: adding.note, error: Boolean(adding.note && !adding.note.startsWith("found")) } : null;
}

export function isAdding() {
	return adding !== null;
}

/** Open the endpoint form, or put it away. */
export function toggleAdding() {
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
	redraw();
}

/**
 * The providers by name, then the endpoints this machine was told about.
 *
 * Two groups because they are two different kinds of thing: one list is what
 * this app knows how to reach and only wants a key for, the other is somebody's
 * own machine — and only the second can be taken away again.
 */
export function providerRows() {
	if (adding) return endpointForm(adding);
	const known = keyList.filter((entry) => !entry.custom);
	const custom = keyList.filter((entry) => entry.custom);
	return [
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
	];
}

/**
 * The Slack workspaces this machine can speak into.
 *
 * The name is not asked for. A person pasting a bot token has no idea what to
 * call it, and a name they invent will not match what Slack calls the workspace;
 * `auth.test` answers with the team, so the paste verifies the token and names
 * the account in one round trip. A token that does not work is refused here
 * rather than found out on the agent's first `list`, three screens later.
 */
export function accountRows() {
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
								return redraw();
							}
							dropping = null;
							slackNote = "";
							slackList = (await window.blit.removeSlackAccount(account.id)).accounts;
							redraw();
						},
					},
					dropping === account.id ? "Really remove" : "Remove",
				),
			),
		),
	);
	const paste = h("input", {
		type: "password",
		class: "key-input",
		placeholder: "xoxb-… — a bot token; the workspace names itself",
		autocomplete: "off",
		spellcheck: "false",
		onkeydown: async (event) => {
			if (event.key !== "Enter") return;
			const token = paste.value.trim();
			if (!token) return;
			slackNote = "checking…";
			redraw();
			const result = await window.blit.addSlackAccount(token);
			slackNote = result.ok ? `added ${result.team} as ${result.id}` : result.error;
			if (result.ok) slackList = result.accounts;
			redraw();
		},
	});
	return [
		h("div", { class: "key-heading" }, "slack workspaces"),
		...rows,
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
	];
}

/**
 * Which of a brand's endpoints its key is for.
 *
 * A select rather than two rows, because they are not two providers to a person:
 * they are one company with a mainland-China service and an international one,
 * and you have an account with exactly one of them. Shown while typing the key —
 * the moment the answer is known — and afterwards on any brand that has more
 * than one, so a wrong guess is one click to fix rather than a re-typed key.
 *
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
		redraw();
	};
	const removal = h(
		"button",
		{
			class: forgetting === entry.id ? "warn" : "ghost",
			onclick: () => {
				if (forgetting !== entry.id) {
					forgetting = entry.id;
					redraw();
				} else forget(entry);
			},
		},
		forgetting === entry.id ? (entry.custom ? "Really remove it" : "Really remove") : "Remove",
	);
	const said = entry.custom
		? `${entry.source ? `${entry.hint} · ` : "no key · "}${entry.api ?? ""} · ${entry.baseUrl ?? ""}`
		: entry.hint || "no key";
	const site = entry.console;
	const parts =
		typing === entry.id
			? typingRow(entry)
			: entry.source === "env"
				? [
						h("span", { class: "key-what dim" }, `${entry.hint} · from ${entry.env} in the environment`),
						entry.custom ? h("span", { class: "key-do" }, removal) : null,
					]
				: entry.source === "file"
					? [
							h(
								"span",
								{ class: entry.custom ? "key-what dim" : "key-what mono", title: said },
								said,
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
			event.stopPropagation();
			if (event.key === "Enter") save(entry, field.value, typingService);
			if (event.key === "Escape") {
				typing = null;
				keyNote = "";
				redraw();
			}
		},
	});
	return [
		h(
			"span",
			{ class: "key-what" },
			serviceChoice(entry, (service) => {
				typingService = service;
			}),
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
						redraw();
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
 * that is stale: the catalog the pickers are drawn from, and the empty state's
 * claim that nothing can answer.
 *
 * @param {BlitKeysResult} result
 */
function keysChanged(result) {
	keyList = result.keys;
	keyNote = result.ok ? "" : result.error;
	dropShelf();
	changed(anyKey());
	return result.ok;
}

/**
 * @param {BlitKey} entry
 * @param {string} service
 */
async function pickService(entry, service) {
	keysChanged(await window.blit.setService(entry.id, service));
	redraw();
}

/**
 * @param {BlitKey} entry
 * @param {string} value
 * @param {string | null} service
 */
async function save(entry, value, service) {
	if (keysChanged(await window.blit.setKey(entry.id, value, service ?? entry.service))) {
		typing = null;
		saved = { provider: entry.service ?? entry.id, model: entry.model };
	}
	redraw();
}

/** @param {BlitKey} entry */
async function forget(entry) {
	keysChanged(entry.custom ? await window.blit.removeProvider(entry.id) : await window.blit.removeKey(entry.id));
	forgetting = null;
	redraw();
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
		h("div", { class: "key-heading" }, "an endpoint of your own"),
		row(
			"Name",
			h(
				"span",
				{ class: "key-what" },
				h("input", { class: "key-input prose", value: draft.name, placeholder: "my proxy", oninput: set("name") }),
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
							redraw(); // the URL hint belongs to the protocol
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
 * was asked for, not to whatever the pane is showing by the time it arrives.
 */
async function probe() {
	const draft = adding;
	if (!draft) return;
	draft.busy = true;
	draft.note = "";
	redraw();
	const result = await window.blit.probeModels({ api: draft.api, baseUrl: draft.baseUrl, key: draft.key });
	draft.busy = false;
	if (result.ok) {
		draft.models = result.models.join("\n");
		draft.note = `found ${result.models.length} model(s)`;
	} else draft.note = result.error;
	redraw();
}

/** Add the endpoint the form describes. Stays on the form, saying why, when it cannot. */
export async function submitEndpoint() {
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
	keysChanged(result);
	if (!result.ok) {
		draft.note = result.error;
		redraw();
		return;
	}
	const added = keyList.find((entry) => entry.custom && entry.name === draft.name.trim());
	if (added) saved = { provider: added.id, model: added.model };
	adding = null;
	redraw();
}
