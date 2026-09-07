/** A dialog over the page, laid out the one way every dialog here is.
 *
 * A header with the title and a close; a body; a footer of [ways out on the
 * left] [a note] [Cancel] [the action]. `sheet` is a form's width, `page` a
 * settings page's. Base UI does the modal part — focus stays in, Esc and the
 * backdrop close it, the page behind is inert.
 */

import { Dialog as Base } from "@base-ui/react/dialog";
import { type ReactNode, useRef } from "react";
import { IconButton } from "./Button.tsx";
import { Close } from "./glyphs.tsx";

export function Modal({
	open,
	onClose,
	title,
	size,
	className,
	children,
	start,
	note,
	end,
}: {
	open: boolean;
	onClose: () => void;
	title: ReactNode;
	size: "sheet" | "page";
	className?: string;
	children: ReactNode;
	/** Ways out, at the footer's left. */
	start?: ReactNode;
	/** What the footer says, between the two. */
	note?: ReactNode;
	/** Cancel and the action, at the footer's right. */
	end?: ReactNode;
}) {
	// Focus lands on the dialog itself, not on its close button: a ring around
	// the × is the first thing a person would otherwise see.
	const popup = useRef<HTMLDivElement>(null);
	return (
		<Base.Root open={open} onOpenChange={(next) => !next && onClose()}>
			<Base.Portal>
				<Base.Backdrop className="doc-backdrop" />
				<Base.Popup
					ref={popup}
					initialFocus={() => popup.current}
					className={`doc-inner dialog dialog-${size}${className ? ` ${className}` : ""}`}
				>
					<header>
						<Base.Title className="dialog-title">{title}</Base.Title>
						<IconButton title="close" onClick={onClose}>
							<Close />
						</IconButton>
					</header>
					<div className="dialog-body">{children}</div>
					<footer className="dialog-foot">
						<div className="foot-start">{start}</div>
						<div className="foot-note">{note}</div>
						<div className="foot-end">{end}</div>
					</footer>
				</Base.Popup>
			</Base.Portal>
		</Base.Root>
	);
}
