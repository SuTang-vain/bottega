/** The settings page: everything about this machine, in four panes.
 *
 * Providers — the keys, and the endpoints of your own. Accounts — what the
 * apps that speak as somebody hold. New chats — what a chat starts with when
 * nobody chose otherwise. Apps — which of them a new chat gets. The first two
 * are secrets and the second two are preferences, and they go to two different
 * files; the page does not say so, because to a person they are all settings.
 *
 * Reached from the gear in the rail, from ⌘,, from the empty state, and from
 * the picker in the chat sheet — where a provider with no key sends you here to
 * type it, and Done brings you back with that provider chosen.
 */

import { h } from "./apps.js";
import { $, dropShelf, loadShelf, SIZES, shelfNow, short } from "./dom.js";
import * as keys from "./keys.js";
import { modelPicker } from "./picker.js";

const SECTIONS = /** @type {const} */ ([
	["providers", "Providers"],
	["accounts", "Accounts"],
	["defaults", "New chats"],
	["apps", "Apps"],
]);
/** @typedef {(typeof SECTIONS)[number][0]} Section */

/** @type {Section} */
let section = "providers";
/**
 * What to do after Done, when the page was opened from somewhere that wants
 * to carry on — the chat sheet, with the provider a key was just added for.
 * @type {((saved: { provider: string, model: string | null } | null) => void) | null}
 */
let after = null;
/** Whether the page is up. Kept here so Esc can ask without reading the DOM. */
let shown = false;
/** What the footer says about the last defaults write. */
let savedNote = "";

const contextField = $("settings-context", HTMLSelectElement);
const thinkingField = $("settings-thinking", HTMLSelectElement);
const picker = modelPicker({
	input: $("settings-model", HTMLInputElement),
	toggle: $("settings-model-toggle"),
	list: $("settings-model-list"),
	onChoose: (provider, model) => {
		fillSizes(Number(contextField.value), model);
		void saveDefaults({ provider: provider.id, model: model.id });
	},
	onWant: (want) => {
		section = "providers";
		void keys.loadKeys(want.id).then(draw);
	},
});

/**
 * Only the sizes this model can actually hold.
 * @param {number} current
 * @param {BlitModel | undefined} model
 */
function fillSizes(current, model) {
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
 * Write a change to what new chats start with, and redraw from what is now true.
 * @param {BlitDefaultsPatch} patch
 */
async function saveDefaults(patch) {
	await window.blit.setDefaults(patch);
	dropShelf();
	await loadShelf();
	savedNote = "saved";
	draw();
}

/** The New chats pane, from the catalog: the picker, the effort, the size. */
function fillDefaults() {
	const shelf = shelfNow();
	if (!shelf) return;
	const model = picker.set(shelf.suggested?.provider, shelf.suggested?.model);
	thinkingField.replaceChildren(
		...shelf.thinking.map((level) => h("option", { value: level, selected: level === shelf.defaults.thinking }, level)),
	);
	fillSizes(shelf.context, model ?? undefined);
	$("settings-defaults-note").textContent = model?.reasoning === false ? "this model has no reasoning setting" : "";
}

/** The Apps pane: every app this build has, and whether a new chat starts with it. */
function appRows() {
	const shelf = shelfNow();
	if (!shelf) return [];
	const on = new Set(shelf.defaults.apps);
	return shelf.apps.map((app) =>
		h(
			"label",
			{ class: "key-row app-row" },
			h("span", { class: "key-name" }, app.id),
			h("span", { class: "key-what dim" }, app.summary),
			h(
				"span",
				{ class: "key-do" },
				h("input", {
					type: "checkbox",
					checked: app.required || on.has(app.id),
					disabled: app.required,
					title: app.required ? "every chat has one" : "on for new chats",
					onchange: (event) => {
						if (!(event.target instanceof HTMLInputElement)) return;
						if (event.target.checked) on.add(app.id);
						else on.delete(app.id);
						void saveDefaults({ apps: shelf.apps.map((entry) => entry.id).filter((id) => on.has(id)) });
					},
				}),
			),
		),
	);
}

function draw() {
	for (const button of $("settings-nav").querySelectorAll("button")) {
		button.classList.toggle("active", button.dataset.section === section);
	}
	const rows = $("settings-rows");
	const defaults = $("settings-defaults");
	defaults.hidden = section !== "defaults";
	rows.hidden = section === "defaults";
	if (section === "providers") rows.replaceChildren(...keys.providerRows());
	else if (section === "accounts") rows.replaceChildren(...keys.accountRows());
	else if (section === "apps") rows.replaceChildren(...appRows());
	else fillDefaults();

	const adding = section === "providers" && keys.isAdding();
	const add = $("settings-add");
	add.hidden = section !== "providers";
	add.textContent = adding ? "Cancel" : "Add an endpoint…";
	$("settings-done").textContent = adding ? "Add endpoint" : "Done";
	const note = $("settings-note");
	const endpoint = keys.endpointNote();
	note.classList.toggle("error", Boolean(endpoint?.error));
	if (endpoint) note.textContent = endpoint.text;
	else if (section === "providers" || section === "accounts")
		note.replaceChildren(
			"Keys go to ",
			h("code", {}, "~/.blit/.env"),
			" — the ",
			h("code", {}, "blit"),
			" command reads them too.",
		);
	else note.replaceChildren(savedNote || "Kept in ", ...(savedNote ? [] : [h("code", {}, "~/.blit/settings.json")]));
	savedNote = "";
	if (section === "providers" || section === "accounts") rows.querySelector("input")?.focus();
}

/**
 * @param {Section} [which]
 * @param {{ focus?: string, back?: typeof after }} [how] `focus` opens that provider's row for a key
 */
export async function openSettings(which = "providers", how = {}) {
	section = which;
	after = how.back ?? null;
	shown = true;
	$("settings").hidden = false;
	await Promise.all([keys.loadKeys(how.focus), loadShelf()]);
	draw();
}

/** Put the page away. Answers whether it was up, so Esc knows if it did anything. */
export function closeSettings() {
	if (!shown) return false;
	shown = false;
	picker.close(false);
	$("settings").hidden = true;
	const then = after;
	after = null;
	then?.(keys.takeSaved());
	return true;
}

/** @param {{ keyed: (any: boolean) => void }} page */
export function initSettings(page) {
	keys.attachKeys({ draw, changed: page.keyed });
	$("settings-nav").replaceChildren(
		...SECTIONS.map(([id, label]) =>
			h(
				"button",
				{
					class: "ghost",
					"data-section": id,
					onclick: () => {
						section = id;
						draw();
					},
				},
				label,
			),
		),
	);
	$("settings-add").addEventListener("click", () => keys.toggleAdding());
	$("settings-done").addEventListener("click", () => {
		if (keys.isAdding()) void keys.submitEndpoint();
		else closeSettings();
	});
	$("settings-close").addEventListener("click", () => closeSettings());
	thinkingField.addEventListener("change", () => void saveDefaults({ thinking: thinkingField.value }));
	contextField.addEventListener("change", () => void saveDefaults({ context: Number(contextField.value) }));
}
