/** A checkbox with its words beside it, and the same thing drawn as a chip. */

import { Checkbox as Base } from "@base-ui/react/checkbox";
import { Check } from "./glyphs.tsx";

interface Props {
	label: string;
	checked: boolean;
	onChange?: (checked: boolean) => void;
	disabled?: boolean;
	title?: string;
}

function Box({ checked, onChange, disabled }: Omit<Props, "label">) {
	return (
		<Base.Root className="check-box" checked={checked} disabled={disabled} onCheckedChange={(next) => onChange?.(next)}>
			<Base.Indicator className="check-mark">
				<Check />
			</Base.Indicator>
		</Base.Root>
	);
}

export function Checkbox({ label, title, ...box }: Props) {
	return (
		// biome-ignore lint/a11y/noLabelWithoutControl: the control is Base UI's button, which a label does reach
		<label className="check" title={title}>
			<Box {...box} />
			{label}
		</label>
	);
}

/** A chip you tick: a checkbox drawn as a pill, for a set of small choices. */
export function Chip({ label, title, ...box }: Props) {
	return (
		// biome-ignore lint/a11y/noLabelWithoutControl: the control is Base UI's button, which a label does reach
		<label className={`chip-box${box.checked ? " on" : ""}${box.disabled ? " fixed" : ""}`} title={title}>
			<Box {...box} />
			{label}
		</label>
	);
}
