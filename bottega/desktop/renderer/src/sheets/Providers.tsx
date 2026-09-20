/** The Providers pane: the keys, and the endpoints of your own. */

import { Button } from "@bottega/ui/Button.tsx";
import { Checkbox } from "@bottega/ui/Checkbox.tsx";
import { Field, Fields, FormActions, Textarea, TextInput } from "@bottega/ui/Field.tsx";
import { AddRow, ListHeading, Row } from "@bottega/ui/List.tsx";
import { Select } from "@bottega/ui/Select.tsx";
import { useState } from "react";
import { SIZES, short } from "../state.ts";
import type { Keys } from "./keys.ts";

/**
 * Which of a brand's endpoints its key is for.
 *
 * A select rather than two rows, because they are not two providers to a person:
 * they are one company with a mainland-China service and an international one,
 * and you have an account with exactly one of them. Shown while typing the key —
 * the moment the answer is known — and afterwards on any brand that has more
 * than one, so a wrong guess is one click to fix rather than a re-typed key.
 */
function ServiceChoice({
	entry,
	value,
	onPick,
}: {
	entry: BottegaKey;
	value: string;
	onPick: (service: string) => void;
}) {
	if (!entry.services || entry.services.length < 2) return null;
	return (
		<Select
			className="service"
			value={value}
			onChange={onPick}
			items={entry.services.map((service) => ({
				value: service.id,
				label: `${service.where}${service.host ? ` · ${service.host}` : ""}`,
			}))}
		/>
	);
}

function KeyRow({
	entry,
	keys,
	typing,
	onEdit,
	onDone,
}: {
	entry: BottegaKey;
	keys: Keys;
	typing: boolean;
	onEdit: () => void;
	onDone: () => void;
}) {
	const [forgetting, setForgetting] = useState(false);
	const [service, setService] = useState<string | null>(null);
	const [value, setValue] = useState("");
	const removal = (
		<Button
			kind={forgetting ? "danger" : "ghost"}
			onClick={async () => {
				if (!forgetting) return setForgetting(true);
				await keys.forget(entry);
				setForgetting(false);
			}}
		>
			{forgetting ? (entry.custom ? "Really remove it" : "Really remove") : "Remove"}
		</Button>
	);
	const said = entry.custom
		? `${entry.source ? `${entry.hint} · ` : "No key · "}${entry.api ?? ""} · ${entry.baseUrl ?? ""}`
		: entry.hint || "No key";
	if (typing) {
		const save = async () => {
			if (await keys.setKey(entry, value, service)) onDone();
		};
		return (
			<Row
				name={entry.name}
				open
				what={
					<>
						<ServiceChoice entry={entry} value={service ?? entry.service} onPick={setService} />
						<TextInput
							mono
							type="password"
							placeholder={entry.env}
							autoFocus
							value={value}
							onChange={(event) => setValue(event.target.value)}
							onKeyDown={(event) => {
								event.stopPropagation();
								if (event.key === "Enter") void save();
								if (event.key === "Escape") onDone();
							}}
						/>
					</>
				}
				actions={
					<>
						<Button kind="ghost" onClick={onDone}>
							Cancel
						</Button>
						<Button kind="primary" onClick={() => void save()}>
							Save
						</Button>
					</>
				}
				note={keys.note || undefined}
			/>
		);
	}
	if (entry.source === "env") {
		return (
			<Row
				name={entry.name}
				dim
				what={`${entry.hint} · from ${entry.env}, in the environment`}
				actions={entry.custom ? removal : null}
			/>
		);
	}
	if (entry.source === "file") {
		return (
			<Row
				name={entry.name}
				dim={entry.custom}
				what={
					<>
						<span className={entry.custom ? "" : "mono"} title={said}>
							{said}
						</span>
						<ServiceChoice entry={entry} value={entry.service} onPick={(next) => void keys.setService(entry, next)} />
					</>
				}
				actions={
					<>
						<Button kind="ghost" onClick={onEdit}>
							Replace
						</Button>
						{removal}
					</>
				}
			/>
		);
	}
	return (
		<Row
			name={entry.name}
			dim
			what={said}
			actions={
				<>
					{entry.console ? (
						<Button kind="ghost" onClick={() => void window.bottega.openExternal(entry.console ?? "")}>
							Get one ↗
						</Button>
					) : null}
					<Button onClick={onEdit}>Add key</Button>
					{entry.custom ? removal : null}
				</>
			}
		/>
	);
}

/**
 * Everything pi cannot guess about a machine on your network, asked for once.
 *
 * The protocol is a choice and not a detection, because a URL does not say what
 * it speaks and guessing wrong fails at the first turn with a parse error. The
 * context window is asked for because the screen is sized from it: a wrong
 * number is not a cosmetic mistake, it is a prompt that overflows.
 */
const CONTEXTS = [8_000, ...SIZES];

function EndpointForm({ keys, onDone }: { keys: Keys; onDone: () => void }) {
	const [name, setName] = useState("");
	const [api, setApi] = useState(keys.apis[0]?.id ?? "openai-completions");
	const [baseUrl, setBaseUrl] = useState("");
	const [key, setKey] = useState("");
	const [models, setModels] = useState("");
	const [context, setContext] = useState(128_000);
	const [reasoning, setReasoning] = useState(false);
	const [note, setNote] = useState("");
	const [busy, setBusy] = useState(false);
	const shape = keys.apis.find((entry) => entry.id === api) ?? keys.apis[0];
	// Ask the endpoint what it serves, and fill the list in with the answer.
	const probe = async () => {
		setBusy(true);
		setNote("");
		const result = await window.bottega.probeModels({ api, baseUrl, key });
		setBusy(false);
		if (result.ok) {
			setModels(result.models.join("\n"));
			setNote(`found ${result.models.length} model(s)`);
		} else setNote(result.error);
	};
	const submit = async () => {
		const result = await keys.addEndpoint({
			name,
			api,
			baseUrl,
			key,
			models: models
				.split(/\r?\n/)
				.map((line) => line.trim())
				.filter(Boolean),
			context,
			reasoning,
		});
		if (result.ok) onDone();
		else setNote(result.error);
	};
	return (
		<>
			<ListHeading>An endpoint of your own</ListHeading>
			<Fields>
				<Field label="Name" htmlFor="endpoint-name">
					<TextInput
						id="endpoint-name"
						value={name}
						placeholder="My proxy"
						autoFocus
						onChange={(event) => setName(event.target.value)}
					/>
				</Field>
				<Field label="Speaks" htmlFor="endpoint-api">
					<Select
						id="endpoint-api"
						value={api}
						onChange={setApi}
						items={keys.apis.map((entry) => ({ value: entry.id, label: entry.label }))}
					/>
				</Field>
				<Field label="URL" htmlFor="endpoint-url">
					<TextInput
						id="endpoint-url"
						mono
						value={baseUrl}
						placeholder={shape?.hint ?? "https://host/v1"}
						onChange={(event) => setBaseUrl(event.target.value)}
					/>
				</Field>
				<Field label="Key" htmlFor="endpoint-key">
					<TextInput
						id="endpoint-key"
						mono
						type="password"
						value={key}
						placeholder="The endpoint's API key"
						onChange={(event) => setKey(event.target.value)}
					/>
				</Field>
				<Field label="Models" htmlFor="endpoint-models" hint="One model ID per line, or ask the endpoint">
					<Textarea
						id="endpoint-models"
						mono
						rows={4}
						value={models}
						onChange={(event) => setModels(event.target.value)}
					/>
					<Button small disabled={busy} onClick={() => void probe()}>
						{busy ? "Asking…" : "Fetch from the endpoint"}
					</Button>
				</Field>
				<Field label="Context" htmlFor="endpoint-context">
					<Select
						id="endpoint-context"
						value={context}
						onChange={setContext}
						items={CONTEXTS.map((size) => ({ value: size, label: `${short(size)} tokens` }))}
					/>
				</Field>
				<Field label="Reasoning">
					<Checkbox label="These models reason" checked={reasoning} onChange={setReasoning} />
				</Field>
				{note ? <p className={note.startsWith("found") ? "dim" : "error"}>{note}</p> : null}
				<FormActions>
					<Button kind="ghost" onClick={onDone}>
						Cancel
					</Button>
					<Button kind="primary" onClick={() => void submit()}>
						Add endpoint
					</Button>
				</FormActions>
			</Fields>
		</>
	);
}

/**
 * The providers by name, then the endpoints this machine was told about, then
 * the way to add one. Two groups because they are two different kinds of
 * thing: one list is what this app knows how to reach and only wants a key
 * for, the other is somebody's own machine — and only the second can be taken
 * away again. While an endpoint is being described, the form stands in for
 * the whole list.
 */
export function Providers({ keys, focus, onFocused }: { keys: Keys; focus: string | null; onFocused: () => void }) {
	const [adding, setAdding] = useState(false);
	const [typing, setTyping] = useState<string | null>(focus);
	const known = keys.keys.filter((entry) => !entry.custom);
	const custom = keys.keys.filter((entry) => entry.custom);
	if (adding) return <EndpointForm keys={keys} onDone={() => setAdding(false)} />;
	const done = () => {
		setTyping(null);
		onFocused();
	};
	return (
		<>
			{keys.note && !typing ? <Row name="" what={<span className="error">{keys.note}</span>} /> : null}
			{known.map((entry) => (
				<KeyRow
					key={entry.id}
					entry={entry}
					keys={keys}
					typing={typing === entry.id}
					onEdit={() => setTyping(entry.id)}
					onDone={done}
				/>
			))}
			<ListHeading>Your endpoints</ListHeading>
			{custom.map((entry) => (
				<KeyRow
					key={entry.id}
					entry={entry}
					keys={keys}
					typing={typing === entry.id}
					onEdit={() => setTyping(entry.id)}
					onDone={done}
				/>
			))}
			<AddRow label="Add an endpoint" onClick={() => setAdding(true)} />
		</>
	);
}
