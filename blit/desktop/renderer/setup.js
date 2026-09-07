/** The chat sheet: what a chat is about — for one about to exist, or one that already does.
 *
 * The second half is the interesting one. Changing the context size of a
 * running chat is meaningless in a transcript harness: the history is the
 * context, and shrinking the budget can only mean throwing some of it away.
 * Here the screen is drawn from the apps every turn, so a new budget is simply
 * a different projection of the same state — nothing is lost and nothing has
 * to be rebuilt. The same goes for the apps: one that leaves takes its windows,
 * one that arrives opens its first, and the agent sees the difference on its
 * next screen.
 */

import { h } from "./apps.js";
import { $, loadShelf, SIZES, shelfNow, short } from "./dom.js";
import { modelPicker } from "./picker.js";
import { openSettings } from "./settings.js";

/**
 * `{ workdir }` when the sheet is starting a chat, `{ session }` when it is
 * editing one, null when it is closed.
 * @type {{ workdir: string } | { session: BlitSession } | null}
 */
let target = null;
/** The apps ticked, and the account chosen for each app that takes one. */
let chosen = new Set();
/** @type {Record<string, string>} */
let accounts = {};
/** @type {BlitSlackAccount[]} */
let slackList = [];
/** How the page opens a chat. Given once, by the page. */
let open = async (/** @type {BlitOpenRequest} */ _what) => {};

const contextField = $("setup-context", HTMLSelectElement);
const thinkingField = $("setup-thinking", HTMLSelectElement);
const instructionsField = $("setup-instructions", HTMLTextAreaElement);
const picker = modelPicker({
	input: $("setup-model", HTMLInputElement),
	toggle: $("setup-model-toggle"),
	list: $("setup-model-list"),
	onChoose: (_provider, model) => {
		fillSizes(Number(contextField.value), model);
		note(model);
	},
	// Not a model: a provider with no key. Ask for the key instead, and come
	// back here with that provider chosen once it is saved.
	onWant: (want) => {
		const was = target;
		closeSetup();
		void openSettings("providers", { focus: want.id, back: (saved) => void openSetup(was, saved ?? undefined) });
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

/** @param {BlitModel | null | undefined} model */
function note(model) {
	$("setup-note").textContent = model && !model.reasoning ? "this model has no reasoning setting" : "";
}

/**
 * The apps, as chips you tick. The conversation cannot be unticked: a chat
 * nobody can talk to is not a chat. An app that takes an account grows a field
 * for it below, the moment it is ticked.
 */
function drawApps() {
	const shelf = shelfNow();
	if (!shelf) return;
	$("setup-apps").replaceChildren(
		...shelf.apps.map((app) => {
			const on = app.required || chosen.has(app.id);
			return h(
				"label",
				{ class: `chip-box${on ? " on" : ""}`, title: app.summary },
				h("input", {
					type: "checkbox",
					checked: on,
					disabled: app.required,
					onchange: (event) => {
						if (!(event.target instanceof HTMLInputElement)) return;
						if (event.target.checked) chosen.add(app.id);
						else chosen.delete(app.id);
						drawApps();
					},
				}),
				app.id,
			);
		}),
	);
	$("setup-accounts").replaceChildren(
		...shelf.apps
			.filter((app) => app.account && chosen.has(app.id))
			.map((app) =>
				h(
					"div",
					{ class: "field" },
					h("label", {}, `${app.id} as`),
					h(
						"select",
						{
							onchange: (event) => {
								if (!(event.target instanceof HTMLSelectElement)) return;
								if (event.target.value) accounts[app.id] = event.target.value;
								else delete accounts[app.id];
							},
						},
						h("option", { value: "" }, slackList.length ? "none" : "none — add one in Settings › Accounts"),
						...slackList.map((account) =>
							h("option", { value: account.id, selected: accounts[app.id] === account.id }, account.id),
						),
					),
				),
			),
	);
}

/**
 * Open the sheet, optionally on a provider the caller has in mind.
 *
 * `prefer` is what a key just added answers with: the point of typing a key was
 * to use that provider, so the picker comes back with it selected rather than
 * with whatever was selected before it existed.
 *
 * @param {{ workdir: string } | { session: BlitSession } | null} what
 * @param {{ provider?: string, model?: string | null }} [prefer]
 */
export async function openSetup(what, prefer) {
	if (!what) return;
	target = what;
	const shelf = await loadShelf();
	slackList = await window.blit.slackAccounts();
	const editing = "session" in what ? what.session : null;
	const config = {
		...(editing
			? {
					provider: editing.provider,
					model: editing.model,
					context: editing.contextBudget ?? shelf.context,
					thinking: editing.thinking ?? "off",
					apps: editing.apps,
					accounts: editing.accounts,
					instructions: editing.instructions,
				}
			: {
					provider: shelf.suggested?.provider,
					model: shelf.suggested?.model,
					context: shelf.context,
					thinking: shelf.defaults.thinking,
					apps: shelf.defaults.apps,
					accounts: {},
					instructions: "",
				}),
		...prefer,
	};
	const model = picker.set(config.provider, config.model);
	thinkingField.replaceChildren(
		...shelf.thinking.map((level) => h("option", { value: level, selected: level === config.thinking }, level)),
	);
	fillSizes(config.context, model ?? undefined);
	note(model);
	chosen = new Set(config.apps);
	accounts = { ...config.accounts };
	instructionsField.value = config.instructions ?? "";
	drawApps();

	$("setup-title").textContent = "workdir" in what ? `New chat in ${shortPath(what.workdir)}` : "This chat";
	$("setup-go").textContent = editing ? "Apply" : "Start";
	$("setup-error").hidden = true;
	$("setup").hidden = false;
}

/** @param {string} path */
function shortPath(path) {
	return path.replace(/^\/Users\/[^/]+/, "~");
}

/** Put the sheet away. Answers whether it was up, so Esc knows if it did anything. */
export function closeSetup() {
	if (!target) return false;
	picker.close();
	target = null;
	$("setup").hidden = true;
	return true;
}

async function submit() {
	if (!target) return;
	const [provider, , model] = picker.picked();
	const choice = {
		provider,
		model,
		contextBudget: Number(contextField.value),
		thinking: thinkingField.value,
		apps: [...chosen],
		accounts,
		instructions: instructionsField.value,
	};
	if ("workdir" in target) {
		const { workdir } = target;
		closeSetup();
		await open({ workdir, choice });
		return;
	}
	const result = await window.blit.configure(choice);
	if (!result.ok) {
		$("setup-error").textContent = result.error ?? "that could not be applied";
		$("setup-error").hidden = false;
		return;
	}
	closeSetup();
}

/** @param {{ open: typeof open }} page */
export function initSetup(page) {
	open = page.open;
	$("setup-close").addEventListener("click", () => closeSetup());
	$("setup-go").addEventListener("click", () => void submit());
	$("setup-settings").addEventListener("click", () => {
		const was = target;
		closeSetup();
		void openSettings("providers", { back: (saved) => void openSetup(was, saved ?? undefined) });
	});
}
