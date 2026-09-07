/** The model picker: one filterable list of every model there is a key for, grouped by provider.
 *
 * Hand-rolled because a `select` cannot be typed into, and the list is long:
 * a person who knows the model's name should be able to type three letters of
 * it. The providers there is no key for sit at the end of the same list, so a
 * provider that is simply absent does not read as one blit cannot talk to —
 * choosing one asks for the key instead.
 */

import { h } from "./apps.js";
import { shelfNow, short } from "./dom.js";

/**
 * A row of the picker: a model there is a key for, or a provider there is not.
 * @typedef {{ provider: BlitProvider, model: BlitModel } | { want: { id: string, name: string } }} ModelOption
 */

/**
 * @param {{
 *   input: HTMLInputElement,
 *   toggle: HTMLElement,
 *   list: HTMLElement,
 *   onChoose: (provider: BlitProvider, model: BlitModel) => void,
 *   onWant: (want: { id: string, name: string }) => void,
 * }} parts
 */
export function modelPicker({ input, toggle, list, onChoose, onWant }) {
	let selected = "::";
	/** @type {ModelOption[]} */
	let visible = [];
	let active = -1;
	const prefix = `${list.id}-option-`;

	/**
	 * @param {BlitProvider} provider
	 * @param {BlitModel} model
	 */
	const value = (provider, model) => `${provider.id}::${model.id}`;

	function choice(at = selected) {
		const [providerId, modelId] = at.split("::");
		const provider = shelfNow()?.providers.find((entry) => entry.id === providerId);
		const model = provider?.models.find((entry) => entry.id === modelId);
		return provider && model ? { provider, model } : null;
	}

	function close(restore = true) {
		list.hidden = true;
		input.setAttribute("aria-expanded", "false");
		input.removeAttribute("aria-activedescendant");
		if (restore) input.value = choice()?.model.id ?? "";
		active = -1;
	}

	/** @param {number} index — into the options shown; wraps at either end */
	function activate(index) {
		const options = list.querySelectorAll('[role="option"]');
		if (!options.length) return;
		active = (index + options.length) % options.length;
		options.forEach((option, at) => {
			option.classList.toggle("active", at === active);
		});
		const current = options[active];
		if (!current) return;
		input.setAttribute("aria-activedescendant", current.id);
		current.scrollIntoView({ block: "nearest" });
	}

	/** @param {ModelOption} option */
	function pick(option) {
		if ("want" in option) {
			close();
			onWant(option.want);
			return;
		}
		selected = value(option.provider, option.model);
		input.value = option.model.id;
		close(false);
		onChoose(option.provider, option.model);
	}

	function show(query = "") {
		const needle = query.trim().toLowerCase();
		const shelf = shelfNow();
		visible = [];
		/** @type {HTMLElement[]} */
		const groups = [];
		for (const provider of shelf?.providers ?? []) {
			const models = provider.models.filter((model) =>
				`${provider.id} ${provider.name} ${model.id}`.toLowerCase().includes(needle),
			);
			if (!models.length) continue;
			const options = models.map((model) => {
				const option = { provider, model };
				const index = visible.push(option) - 1;
				const chosen = value(provider, model) === selected;
				return h(
					"button",
					{
						id: `${prefix}${index}`,
						type: "button",
						role: "option",
						"aria-selected": chosen,
						onmousedown: (event) => event.preventDefault(),
						onclick: () => pick(option),
					},
					h("span", { class: "model-check", "aria-hidden": "true" }, chosen ? "✓" : ""),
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
						const option = { want: provider };
						const index = visible.push(option) - 1;
						return h(
							"button",
							{
								id: `${prefix}${index}`,
								type: "button",
								role: "option",
								"aria-selected": "false",
								onmousedown: (event) => event.preventDefault(),
								onclick: () => pick(option),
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
		list.replaceChildren(...groups);
		list.hidden = false;
		input.setAttribute("aria-expanded", "true");
		active = -1;
	}

	input.addEventListener("focus", () => {
		input.select();
		show();
	});
	input.addEventListener("input", () => show(input.value));
	input.addEventListener("keydown", (event) => {
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			if (list.hidden) show();
			activate(active + (event.key === "ArrowDown" ? 1 : -1));
		} else if (event.key === "Enter" && active >= 0) {
			event.preventDefault();
			const option = visible[active];
			if (option) pick(option);
		} else if (event.key === "Escape" && !list.hidden) {
			event.preventDefault();
			event.stopPropagation();
			close();
		} else if (event.key === "Tab") {
			close();
		}
	});
	toggle.addEventListener("click", () => {
		if (list.hidden) {
			input.focus();
			show();
		} else close();
	});
	document.addEventListener("pointerdown", (event) => {
		if (!(event.target instanceof Element && event.target.closest(".combobox") === input.closest(".combobox"))) close();
	});

	return {
		/**
		 * Point the picker at a model. Unknown to the catalog, it falls back to
		 * the first model there is, so the field never shows an empty choice.
		 * @param {string | null | undefined} provider
		 * @param {string | null | undefined} model
		 */
		set(provider, model) {
			selected = `${provider ?? ""}::${model ?? ""}`;
			const shelf = shelfNow();
			const initial = choice() ?? {
				provider: shelf?.providers[0],
				model: shelf?.providers[0]?.models[0],
			};
			if (initial.provider && initial.model) {
				selected = value(initial.provider, initial.model);
				input.value = initial.model.id;
			} else input.value = "";
			close(false);
			return initial.model ?? null;
		},
		/**
		 * The provider id, the model (when the catalog has it) and the model id, as picked.
		 * @returns {[string | undefined, BlitModel | undefined, string | undefined]}
		 */
		picked() {
			const [provider, id] = selected.split("::");
			const found = shelfNow()?.providers.find((entry) => entry.id === provider);
			return [provider, found?.models.find((model) => model.id === id), id];
		},
		close,
	};
}
