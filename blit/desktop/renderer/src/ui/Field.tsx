/** A labelled control, and the plain controls that go in one.
 *
 * The label sits in a fixed column so every field in a form lines up; `hint`
 * is a line under the control, for what it will do.
 */

import type { InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from "react";

export function Field({
	label,
	htmlFor,
	hint,
	children,
}: {
	label: string;
	htmlFor?: string;
	hint?: string;
	children: ReactNode;
}) {
	return (
		<div className="field">
			<label htmlFor={htmlFor}>{label}</label>
			<div className="field-control">
				{children}
				{hint ? <div className="hint">{hint}</div> : null}
			</div>
		</div>
	);
}

/** A form's fields, one under the other. */
export function Fields({ children, className }: { children: ReactNode; className?: string }) {
	return <div className={`fields${className ? ` ${className}` : ""}`}>{children}</div>;
}

export function TextInput({ mono, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { mono?: boolean }) {
	return (
		<input
			className={["control", mono ? "mono" : "", className ?? ""].filter(Boolean).join(" ")}
			type="text"
			autoComplete="off"
			spellCheck={false}
			{...rest}
		/>
	);
}

export function Textarea({
	mono,
	className,
	...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { mono?: boolean }) {
	return (
		<textarea
			className={["control", mono ? "mono" : "", className ?? ""].filter(Boolean).join(" ")}
			spellCheck={false}
			{...rest}
		/>
	);
}

/** A form's own buttons, under its fields: ways out first, the action last. */
export function FormActions({ children }: { children: ReactNode }) {
	return <div className="form-actions">{children}</div>;
}
