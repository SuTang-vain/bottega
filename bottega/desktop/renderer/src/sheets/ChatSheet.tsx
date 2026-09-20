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

import { Button } from "@bottega/ui/Button.tsx";
import { Chip } from "@bottega/ui/Checkbox.tsx";
import { Modal } from "@bottega/ui/Dialog.tsx";
import { Field, Fields } from "@bottega/ui/Field.tsx";
import { Select } from "@bottega/ui/Select.tsx";
import { useEffect, useRef, useState } from "react";
import { EFFORT, SIZES, short, tilde, useShelf } from "../state.ts";
import { ModelPicker, type Picked } from "../ui/ModelPicker.tsx";
import type { Saved } from "./keys.ts";

/** `{ workdir }` to start a chat there, `{ session }` to change the one on screen. */
export type Target = { workdir: string } | { session: BottegaSession };

/** What an app that cannot be added yet is waiting for: `Slack needs token — Settings › Apps`. */
const needs = (app: BottegaAppChoice) => `${app.label} needs ${app.missing.join(", ")} — Settings › Apps`;

export function ChatSheet({
	target,
	prefer,
	onClose,
	onStart,
	onSettings,
}: {
	target: Target | null;
	/** What a key just added answers with: the picker comes back pointed at that provider. */
	prefer: Saved | null;
	onClose: () => void;
	/** Start a chat; answers with what went wrong when it could not, so the sheet stays up and says so. */
	onStart: (workdir: string, choice: BottegaConfigPatch) => Promise<string | null>;
	/** Open the settings on a provider's key, and come back here afterwards. */
	onSettings: (focus?: string) => void;
}) {
	const shelf = useShelf();
	const [picked, setPicked] = useState<Picked | null>(null);
	const [context, setContext] = useState(64_000);
	const [thinking, setThinking] = useState("medium");
	const [apps, setApps] = useState<Set<string>>(new Set());
	const [error, setError] = useState("");
	const editing = target && "session" in target ? target.session : null;

	// Each opening starts from the chat being edited, or from the defaults —
	// and only each opening: the catalog is asked again whenever a key or a
	// default changes, and a form somebody is filling in must not start over
	// for that. The catalog is read through a ref so its arrival, not its
	// every refresh, is what the effect waits on.
	const held = useRef(shelf);
	held.current = shelf;
	const ready = shelf !== null;
	useEffect(() => {
		const shelf = held.current;
		if (!target || !ready || !shelf) return;
		const first = shelf.providers[0];
		const base = editing
			? {
					provider: editing.provider,
					model: editing.model,
					context: editing.contextBudget ?? shelf.context,
					thinking: editing.thinking ?? "off",
					apps: editing.apps,
				}
			: {
					provider: shelf.suggested?.provider ?? first?.id,
					model: shelf.suggested?.model ?? first?.models[0]?.id,
					context: shelf.context,
					thinking: shelf.defaults.thinking,
					apps: shelf.defaults.apps,
				};
		const provider = prefer?.provider ?? base.provider;
		const model = prefer
			? (prefer.model ?? shelf.providers.find((entry) => entry.id === provider)?.models[0]?.id)
			: base.model;
		setPicked(provider && model ? { provider, model } : null);
		setContext(base.context);
		setThinking(base.thinking);
		setApps(new Set(base.apps));
		setError("");
	}, [target, ready, prefer, editing]);

	const model = shelf?.providers
		.find((provider) => provider.id === picked?.provider)
		?.models.find((entry) => entry.id === picked?.model);
	const unready = shelf?.apps.filter((app) => app.missing.length) ?? [];
	const ceiling = model?.context || Infinity;
	const sizes = SIZES.filter((size) => size <= ceiling);
	if (!sizes.includes(context)) sizes.push(context);

	const submit = async () => {
		if (!target) return;
		const choice: BottegaConfigPatch = {
			provider: picked?.provider,
			model: picked?.model,
			contextBudget: context,
			thinking,
			apps: [...apps],
		};
		if ("workdir" in target) {
			const refused = await onStart(target.workdir, choice);
			if (refused) setError(refused);
			return;
		}
		const result = await window.bottega.configure(choice);
		if (!result.ok) {
			setError(result.error ?? "That could not be applied.");
			return;
		}
		onClose();
	};

	return (
		<Modal
			open={target !== null}
			onClose={onClose}
			title={target && "workdir" in target ? `New chat in ${tilde(target.workdir)}` : "This chat"}
			size="sheet"
			start={
				<Button kind="ghost" onClick={() => onSettings()}>
					Settings…
				</Button>
			}
			note={
				error ? (
					<span className="error">{error}</span>
				) : model && !model.reasoning ? (
					"This model has no reasoning setting."
				) : null
			}
			end={
				<>
					<Button kind="ghost" onClick={onClose}>
						Cancel
					</Button>
					<Button kind="primary" onClick={() => void submit()}>
						{editing ? "Apply" : "Start"}
					</Button>
				</>
			}
		>
			<Fields>
				<Field label="Model" htmlFor="setup-model">
					<ModelPicker
						id="setup-model"
						shelf={shelf}
						value={picked}
						onChoose={(next) => setPicked(next)}
						onWant={(want) => onSettings(want.id)}
					/>
				</Field>
				<Field label="Context" htmlFor="setup-context">
					<Select
						id="setup-context"
						value={context}
						onChange={setContext}
						items={sizes.sort((a, b) => a - b).map((size) => ({ value: size, label: `${short(size)} tokens` }))}
					/>
				</Field>
				<Field label="Reasoning" htmlFor="setup-thinking">
					<Select
						id="setup-thinking"
						value={thinking}
						onChange={setThinking}
						items={(shelf?.thinking ?? []).map((level) => ({ value: level, label: EFFORT[level] ?? level }))}
					/>
				</Field>
				{/* An app still missing a setting it needs is offered but cannot be
				    ticked, and the line under the chips says what it needs and where
				    to give it — a capability the agent would otherwise find out it
				    does not have by using it. */}
				<Field label="Apps" hint={unready.length ? unready.map(needs).join(" · ") : undefined}>
					<div className="chips">
						{shelf?.apps.map((app) => (
							<Chip
								key={app.id}
								label={app.label}
								title={app.missing.length ? needs(app) : app.about}
								checked={app.required || apps.has(app.id)}
								disabled={app.required || app.missing.length > 0}
								onChange={(on) => {
									const next = new Set(apps);
									if (on) next.add(app.id);
									else next.delete(app.id);
									setApps(next);
								}}
							/>
						))}
					</div>
				</Field>
			</Fields>
		</Modal>
	);
}
