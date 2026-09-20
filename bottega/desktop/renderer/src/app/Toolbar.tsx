/** The bar over the chat: the rail toggle, what the chat is about, the inspector. */

import { IconButton } from "@bottega/ui/Button.tsx";
import { Inspect, RailToggle } from "@bottega/ui/glyphs.tsx";

export function Toolbar({
	title,
	subtitle,
	noRail,
	onToggleRail,
	onInspect,
}: {
	title: string;
	subtitle?: string;
	noRail: boolean;
	onToggleRail: () => void;
	onInspect: () => void;
}) {
	return (
		<header className="bar">
			<IconButton className={noRail ? "off" : ""} title="Hide the chat list (⌘\\)" onClick={onToggleRail}>
				<RailToggle />
			</IconButton>
			<div className="ident">
				<span className="name" title={subtitle}>
					{title}
				</span>
			</div>
			<div className="bar-right">
				<IconButton title="As the model saw it" onClick={onInspect}>
					<Inspect />
				</IconButton>
			</div>
		</header>
	);
}
