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

import { useEffect, useState } from "react";
import { SIZES, short, useShelf } from "../state.ts";
import { Button } from "../ui/Button.tsx";
import { Chip } from "../ui/Checkbox.tsx";
import { Modal } from "../ui/Dialog.tsx";
import { Field, Fields, Textarea } from "../ui/Field.tsx";
import { ModelPicker, type Picked } from "../ui/ModelPicker.tsx";
import { Select } from "../ui/Select.tsx";
import type { Saved } from "./keys.ts";

/** `{ workdir }` to start a chat there, `{ session }` to change the one on screen. */
export type Target = { workdir: string } | { session: BlitSession };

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
	onStart: (workdir: string, choice: BlitConfigPatch) => void;
	/** Open the settings on a provider's key, and come back here afterwards. */
	onSettings: (focus?: string) => void;
}) {
	const shelf = useShelf();
	const [picked, setPicked] = useState<Picked | null>(null);
	const [context, setContext] = useState(64_000);
	const [thinking, setThinking] = useState("medium");
	const [apps, setApps] = useState<Set<string>>(new Set());
	const [accounts, setAccounts] = useState<Record<string, string>>({});
	const [instructions, setInstructions] = useState("");
	const [slack, setSlack] = useState<BlitSlackAccount[]>([]);
	const [error, setError] = useState("");
	const editing = target && "session" in target ? target.session : null;

	// Each opening starts from the chat being edited, or from the defaults.
	useEffect(() => {
		if (!target || !shelf) return;
		const first = shelf.providers[0];
		const base = editing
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
					provider: shelf.suggested?.provider ?? first?.id,
					model: shelf.suggested?.model ?? first?.models[0]?.id,
					context: shelf.context,
					thinking: shelf.defaults.thinking,
					apps: shelf.defaults.apps,
					accounts: {},
					instructions: "",
				};
		const provider = prefer?.provider ?? base.provider;
		const model = prefer
			? (prefer.model ?? shelf.providers.find((entry) => entry.id === provider)?.models[0]?.id)
			: base.model;
		setPicked(provider && model ? { provider, model } : null);
		setContext(base.context);
		setThinking(base.thinking);
		setApps(new Set(base.apps));
		setAccounts({ ...base.accounts });
		setInstructions(base.instructions ?? "");
		setError("");
		void window.blit.slackAccounts().then(setSlack);
	}, [target, shelf, prefer, editing]);

	const model = shelf?.providers
		.find((provider) => provider.id === picked?.provider)
		?.models.find((entry) => entry.id === picked?.model);
	const ceiling = model?.context || Infinity;
	const sizes = SIZES.filter((size) => size <= ceiling);
	if (!sizes.includes(context)) sizes.push(context);

	const submit = async () => {
		if (!target) return;
		const choice: BlitConfigPatch = {
			provider: picked?.provider,
			model: picked?.model,
			contextBudget: context,
			thinking,
			apps: [...apps],
			accounts,
			instructions,
		};
		if ("workdir" in target) {
			onStart(target.workdir, choice);
			return;
		}
		const result = await window.blit.configure(choice);
		if (!result.ok) {
			setError(result.error ?? "that could not be applied");
			return;
		}
		onClose();
	};

	return (
		<Modal
			open={target !== null}
			onClose={onClose}
			title={
				target && "workdir" in target ? `New chat in ${target.workdir.replace(/^\/Users\/[^/]+/, "~")}` : "This chat"
			}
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
					"this model has no reasoning setting"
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
						items={(shelf?.thinking ?? []).map((level) => ({ value: level, label: level }))}
					/>
				</Field>
				<Field label="Apps">
					<div className="chips">
						{shelf?.apps.map((app) => (
							<Chip
								key={app.id}
								label={app.id}
								title={app.summary}
								checked={app.required || apps.has(app.id)}
								disabled={app.required}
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
				{shelf?.apps
					.filter((app) => app.account && apps.has(app.id))
					.map((app) => (
						<Field label={`${app.id} as`} key={app.id}>
							<Select
								value={accounts[app.id] ?? ""}
								onChange={(value) => {
									const next = { ...accounts };
									if (value) next[app.id] = value;
									else delete next[app.id];
									setAccounts(next);
								}}
								items={[
									{ value: "", label: slack.length ? "none" : "none — add one in Settings › Accounts" },
									...slack.map((account) => ({ value: account.id, label: account.id })),
								]}
							/>
						</Field>
					))}
				<Field label="Instructions" htmlFor="setup-instructions">
					<Textarea
						id="setup-instructions"
						rows={2}
						value={instructions}
						placeholder="anything the agent should be told every turn"
						onChange={(event) => setInstructions(event.target.value)}
					/>
				</Field>
			</Fields>
		</Modal>
	);
}
