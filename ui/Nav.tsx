/** A column of panes, one of which is where you are. Tabs, stood on end. */

import { Tabs } from "@base-ui/react/tabs";
import type { ReactNode } from "react";

export function Nav<V extends string>({
	items,
	value,
	onChange,
	children,
}: {
	items: { id: V; label: string }[];
	value: V;
	onChange: (value: V) => void;
	/** The panes, as `<Pane value>` children. */
	children: ReactNode;
}) {
	return (
		<Tabs.Root className="nav-root" orientation="vertical" value={value} onValueChange={(next) => onChange(next as V)}>
			<Tabs.List className="nav">
				{items.map((item) => (
					<Tabs.Tab key={item.id} value={item.id} data-id={item.id} className="nav-item">
						{item.label}
					</Tabs.Tab>
				))}
			</Tabs.List>
			{children}
		</Tabs.Root>
	);
}

export function Pane({ value, children }: { value: string; children: ReactNode }) {
	return (
		<Tabs.Panel value={value} className="nav-pane" keepMounted={false}>
			{children}
		</Tabs.Panel>
	);
}
