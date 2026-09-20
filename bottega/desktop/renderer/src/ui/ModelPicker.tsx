/** The model picker: one filterable list of every model there is a key for, grouped by provider.
 *
 * A combobox because the list is long and a person who knows the model's name
 * should be able to type three letters of it. The providers there is no key
 * for sit at the end of the same list, so a provider that is simply absent
 * does not read as one bottega cannot talk to — choosing one asks for the key.
 */

import { Combobox } from "@base-ui/react/combobox";
import { Check, Chevron } from "@bottega/ui/glyphs.tsx";
import { useMemo } from "react";
import { short } from "../state.ts";

/** A row of the picker: a model there is a key for, or a provider there is not. */
export type Choice =
	| { key: string; provider: BottegaProvider; model: BottegaModel }
	| { key: string; want: { id: string; name: string } };
interface Group {
	label: string;
	items: Choice[];
}

export interface Picked {
	provider: string;
	model: string;
}

export function ModelPicker({
	id,
	shelf,
	value,
	onChoose,
	onWant,
}: {
	id: string;
	shelf: BottegaCatalog | null;
	value: Picked | null;
	onChoose: (picked: Picked, model: BottegaModel) => void;
	onWant: (want: { id: string; name: string }) => void;
}) {
	const groups = useMemo<Group[]>(() => {
		const list: Group[] = (shelf?.providers ?? []).map((provider) => ({
			label: provider.name,
			items: provider.models.map((model) => ({ key: `${provider.id}::${model.id}`, provider, model })),
		}));
		if (shelf?.wants.length) {
			list.push({ label: "Needs a key", items: shelf.wants.map((want) => ({ key: `want::${want.id}`, want })) });
		}
		return list;
	}, [shelf]);
	const selected = useMemo(
		() =>
			groups
				.flatMap((group) => group.items)
				.find((item) => "model" in item && item.key === `${value?.provider}::${value?.model}`) ?? null,
		[groups, value],
	);
	return (
		<Combobox.Root<Choice>
			items={groups}
			value={selected}
			onValueChange={(next) => {
				if (!next) return;
				if ("want" in next) onWant(next.want);
				else onChoose({ provider: next.provider.id, model: next.model.id }, next.model);
			}}
			itemToStringLabel={(item) => ("model" in item ? item.model.id : item.want.name)}
			isItemEqualToValue={(a, b) => a.key === b.key}
			filter={(item, query) => {
				const needle = query.trim().toLowerCase();
				const text =
					"model" in item
						? `${item.provider.id} ${item.provider.name} ${item.model.id}`
						: `${item.want.id} ${item.want.name}`;
				return text.toLowerCase().includes(needle);
			}}
		>
			<Combobox.InputGroup className="combobox">
				<Combobox.Input id={id} className="control" placeholder="a model" />
				<Combobox.Trigger className="combobox-toggle" aria-label="show models">
					<Chevron />
				</Combobox.Trigger>
			</Combobox.InputGroup>
			<Combobox.Portal>
				<Combobox.Positioner className="popup-positioner" sideOffset={4}>
					<Combobox.Popup className="popup combobox-popup">
						<Combobox.Empty className="popup-empty">No matching models</Combobox.Empty>
						<Combobox.List className="popup-list">
							{(group: Group) => (
								<Combobox.Group key={group.label} items={group.items} className="popup-group">
									<Combobox.GroupLabel className="popup-heading">{group.label}</Combobox.GroupLabel>
									<Combobox.Collection>
										{(item: Choice) => (
											<Combobox.Item key={item.key} value={item} className="popup-item">
												<Combobox.ItemIndicator className="popup-check">
													<Check />
												</Combobox.ItemIndicator>
												<span className="popup-text">{"model" in item ? item.model.id : item.want.name}</span>
												<span className="popup-meta">
													{"model" in item
														? `${item.model.context ? short(item.model.context) : "Unknown context"}${item.model.reasoning ? " · reasoning" : ""}`
														: "Add a key…"}
												</span>
											</Combobox.Item>
										)}
									</Combobox.Collection>
								</Combobox.Group>
							)}
						</Combobox.List>
					</Combobox.Popup>
				</Combobox.Positioner>
			</Combobox.Portal>
		</Combobox.Root>
	);
}
