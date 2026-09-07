/** A button, and a button that is only a glyph.
 *
 * `kind` is what the button does in its context, not how it looks: `primary`
 * is the one action, `secondary` the plain one, `ghost` a way out or a small
 * thing, `danger` the one that asks first. The look follows.
 */

import type { ButtonHTMLAttributes, ReactNode } from "react";

export type ButtonKind = "primary" | "secondary" | "ghost" | "danger";

export function Button({
	kind = "secondary",
	small,
	className,
	type = "button",
	...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: ButtonKind; small?: boolean }) {
	const classes = ["btn", `btn-${kind}`, small ? "btn-sm" : "", className ?? ""].filter(Boolean).join(" ");
	return <button className={classes} type={type} {...rest} />;
}

/** The title is not optional: a glyph is not a name. */
export function IconButton({
	title,
	className,
	children,
	...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { title: string; children: ReactNode }) {
	return (
		<button
			className={`icon${className ? ` ${className}` : ""}`}
			type="button"
			title={title}
			aria-label={title}
			{...rest}
		>
			{children}
		</button>
	);
}
