/** The editor's window, for a person: the file's regions, numbered, the lines the model saw in full. */

import type { AppView, WindowView } from "@umwelt/view/index.ts";

export interface Region {
	gap: number;
	from: number;
	to: number;
	bufferFrom: number;
	lines: string[];
	clipped: number;
}

export interface EditorData {
	path: string;
	relative: string;
	total: number;
	regions: Region[];
	view: WindowView;
}

/** Is buffer line `index` (0-based) in the slice that reached the model? */
function inView(view: WindowView, index: number, collapsed: boolean): boolean {
	if (collapsed) return false;
	return index >= view.from - 1 && index < view.to;
}

export const view: AppView<EditorData> = {
	is: (data): data is EditorData =>
		typeof data === "object" && data !== null && Array.isArray((data as EditorData).regions),
	Window({ win, data }) {
		const rows: React.ReactNode[] = [];
		for (const region of data.regions) {
			if (region.gap > 0)
				rows.push(<div className="gap" key={`gap-${region.from}`}>{`⋯ ${region.gap} line(s) not shown ⋯`}</div>);
			region.lines.forEach((line, i) => {
				const at = region.bufferFrom + i;
				rows.push(
					// biome-ignore lint/suspicious/noArrayIndexKey: the line number is the line's identity
					<div className={inView(win.view, at, win.collapsed) ? "row" : "row out"} key={region.from + i}>
						<span className="n">{region.from + i + 1}</span>
						<span className="src">{line === "" ? " " : line}</span>
					</div>,
				);
			});
			if (region.clipped)
				rows.push(<div className="gap" key={`clip-${region.to}`}>{`⋯ ${region.clipped} more line(s) ⋯`}</div>);
		}
		return <div className="code">{rows.length ? rows : <div className="stub">Nothing open</div>}</div>;
	},
};
