/** The settings page: everything about this machine, in four panes.
 *
 * Providers — the keys, and the endpoints of your own. Accounts — what the
 * apps that speak as somebody hold. New chats — what a chat starts with when
 * nobody chose otherwise. Apps — which of them a new chat gets. The first two
 * are secrets and the second two are preferences, and they go to two different
 * files; the page does not say so, because to a person they are all settings.
 */

import { Button } from "@umwelt/ui/Button.tsx";
import { Checkbox } from "@umwelt/ui/Checkbox.tsx";
import { Modal } from "@umwelt/ui/Dialog.tsx";
import { Field, Fields } from "@umwelt/ui/Field.tsx";
import { PaneHead, Row } from "@umwelt/ui/List.tsx";
import { Nav, Pane } from "@umwelt/ui/Nav.tsx";
import { Select } from "@umwelt/ui/Select.tsx";
import { useEffect, useState } from "react";
import { dropShelf, EFFORT, loadShelf, SIZES, short, useShelf } from "../state.ts";
import { ModelPicker } from "../ui/ModelPicker.tsx";
import { Accounts } from "./Accounts.tsx";
import type { Keys, Saved } from "./keys.ts";
import { Providers } from "./Providers.tsx";

export type Section = "providers" | "accounts" | "defaults" | "apps";
const SECTIONS: { id: Section; label: string; description: string }[] = [
	{ id: "providers", label: "Providers", description: "The services blit can talk to, and the keys it talks with." },
	{ id: "accounts", label: "Accounts", description: "Who the apps speak as. A chat picks one when it starts." },
	{
		id: "defaults",
		label: "New chats",
		description: "What a new chat starts with. Each chat can still be set on its own.",
	},
	{ id: "apps", label: "Apps", description: "Which apps a new chat has. Each chat can still add or drop one." },
];

/** How the page was opened: which pane, and whether a provider's row should be open for a key. */
export interface SettingsRequest {
	section: Section;
	focus?: string;
	/** Where to go afterwards — the chat sheet, with the provider a key was just added for. */
	back?: (saved: Saved | null) => void;
}

/** Write a change to what new chats start with, and make everything drawn from it stale. */
async function saveDefaults(patch: BlitDefaultsPatch) {
	await window.blit.setDefaults(patch);
	dropShelf();
	await loadShelf();
}

function NewChats({ shelf }: { shelf: BlitCatalog | null }) {
	const picked = shelf?.suggested?.model ? { provider: shelf.suggested.provider, model: shelf.suggested.model } : null;
	const model = shelf?.providers
		.find((provider) => provider.id === picked?.provider)
		?.models.find((entry) => entry.id === picked?.model);
	const ceiling = model?.context || Infinity;
	const sizes = SIZES.filter((size) => size <= ceiling);
	if (shelf && !sizes.includes(shelf.context)) sizes.push(shelf.context);
	return (
		<Fields>
			<Field label="Model" htmlFor="settings-model">
				<ModelPicker
					id="settings-model"
					shelf={shelf}
					value={picked}
					onChoose={(next) => void saveDefaults(next)}
					onWant={() => {}}
				/>
			</Field>
			<Field label="Context" htmlFor="settings-context">
				<Select
					id="settings-context"
					value={shelf?.context ?? null}
					onChange={(context) => void saveDefaults({ context })}
					items={sizes.sort((a, b) => a - b).map((size) => ({ value: size, label: `${short(size)} tokens` }))}
				/>
			</Field>
			<Field
				label="Reasoning"
				htmlFor="settings-thinking"
				hint={model && !model.reasoning ? "This model has no reasoning setting." : undefined}
			>
				<Select
					id="settings-thinking"
					value={shelf?.defaults.thinking ?? null}
					onChange={(thinking) => void saveDefaults({ thinking })}
					items={(shelf?.thinking ?? []).map((level) => ({ value: level, label: EFFORT[level] ?? level }))}
				/>
			</Field>
		</Fields>
	);
}

function Apps({ shelf }: { shelf: BlitCatalog | null }) {
	if (!shelf) return null;
	const on = new Set(shelf.defaults.apps);
	return (
		<>
			{shelf.apps.map((app) => (
				<Row
					key={app.id}
					name={app.label}
					dim
					what={app.about}
					actions={
						<Checkbox
							label=""
							checked={app.required || on.has(app.id)}
							disabled={app.required}
							title={app.required ? "Every chat has one" : "On for new chats"}
							onChange={(checked) => {
								if (checked) on.add(app.id);
								else on.delete(app.id);
								void saveDefaults({ apps: shelf.apps.map((entry) => entry.id).filter((id) => on.has(id)) });
							}}
						/>
					}
				/>
			))}
		</>
	);
}

export function Settings({
	request,
	keys,
	onClose,
}: {
	request: SettingsRequest | null;
	keys: Keys;
	onClose: () => void;
}) {
	const [section, setSection] = useState<Section>("providers");
	const [focus, setFocus] = useState<string | null>(null);
	const shelf = useShelf();
	// Each opening starts on the pane it was asked for, with fresh keys.
	useEffect(() => {
		if (!request) return;
		setSection(request.section);
		setFocus(request.focus ?? null);
		void keys.load();
	}, [request, keys.load]);
	const current = SECTIONS.find((entry) => entry.id === section) ?? { label: "Settings", description: "" };
	return (
		<Modal
			open={request !== null}
			onClose={onClose}
			title="Settings"
			size="page"
			className="settings"
			note={
				section === "providers" || section === "accounts" ? (
					<>
						Keys go to <code>~/.blit/.env</code> — the <code>blit</code> command reads them too.
					</>
				) : (
					<>
						Kept in <code>~/.blit/settings.json</code>
					</>
				)
			}
			end={
				<Button kind="primary" onClick={onClose}>
					Done
				</Button>
			}
		>
			<Nav items={SECTIONS} value={section} onChange={setSection}>
				<div className="settings-pane">
					<PaneHead title={current.label} description={current.description} />
					<Pane value="providers">
						<div className="rows">
							<Providers keys={keys} focus={focus} onFocused={() => setFocus(null)} />
						</div>
					</Pane>
					<Pane value="accounts">
						<div className="rows">
							<Accounts keys={keys} />
						</div>
					</Pane>
					<Pane value="defaults">
						<NewChats shelf={shelf} />
					</Pane>
					<Pane value="apps">
						<div className="rows">
							<Apps shelf={shelf} />
						</div>
					</Pane>
				</div>
			</Nav>
		</Modal>
	);
}
