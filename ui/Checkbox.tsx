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

/** The box alone, for a row whose words are beside it already. `label` is what it is for, said to a reader who cannot see it. */
export function Tick({ label, checked, onChange, disabled, title }: Props) {
	return (
		<Base.Root
			className="check-box"
			checked={checked}
			disabled={disabled}
			title={title}
			aria-label={label}
			onCheckedChange={(next) => onChange?.(next)}
		>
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
			<Tick label={label} {...box} />
			{label}
		</label>
	);
}

/**
 * A chip you tick: a checkbox drawn as a pill with its name inside, for a set
 * of small choices. The pill is the checkbox — no box inside it, because the
 * fill is the mark.
 */
export function Chip({ label, title, checked, onChange, disabled }: Props) {
	return (
		<Base.Root
			className="chip-box"
			title={title}
			checked={checked}
			disabled={disabled}
			onCheckedChange={(next) => onChange?.(next)}
		>
			<Base.Indicator className="chip-mark">
				<Check />
			</Base.Indicator>
			{label}
		</Base.Root>
	);
}
