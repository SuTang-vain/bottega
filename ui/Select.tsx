/** A select, drawn by this page rather than by the platform.
 *
 * A native `select` on macOS is a white button with its own chevron, which
 * ignores every colour token here and leaves it looking like a different kind
 * of field from the input beside it. Base UI's is a button and a popup, both
 * ours to style, and it reads the keyboard the way a native one does.
 */

import { Select as Base } from "@base-ui/react/select";
import { Check, Chevron } from "./glyphs.tsx";

export interface Option<V extends string | number> {
	value: V;
	label: string;
}

export function Select<V extends string | number>({
	value,
	onChange,
	items,
	id,
	placeholder,
	className,
}: {
	value: V | null;
	onChange: (value: V) => void;
	items: Option<V>[];
	id?: string;
	placeholder?: string;
	className?: string;
}) {
	return (
		<Base.Root<V> items={items} value={value} onValueChange={(next) => next != null && onChange(next as V)}>
			<Base.Trigger id={id} className={`control select-trigger${className ? ` ${className}` : ""}`}>
				<Base.Value placeholder={placeholder} />
				<Base.Icon className="select-icon">
					<Chevron />
				</Base.Icon>
			</Base.Trigger>
			<Base.Portal>
				<Base.Positioner className="popup-positioner" sideOffset={4} alignItemWithTrigger={false}>
					<Base.Popup className="popup">
						<Base.List className="popup-list">
							{items.map((item) => (
								<Base.Item key={String(item.value)} value={item.value} className="popup-item">
									<Base.ItemIndicator className="popup-check">
										<Check />
									</Base.ItemIndicator>
									<Base.ItemText className="popup-text">{item.label}</Base.ItemText>
								</Base.Item>
							))}
						</Base.List>
					</Base.Popup>
				</Base.Positioner>
			</Base.Portal>
		</Base.Root>
	);
}
