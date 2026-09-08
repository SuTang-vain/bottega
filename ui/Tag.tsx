/** A word pinned to a thing: its state, whose it is. Read, not pressed. */

import type { ReactNode } from "react";

export function Tag({ children, tone }: { children: ReactNode; tone?: "accent" }) {
	return <span className={`tag${tone ? ` tag-${tone}` : ""}`}>{children}</span>;
}
