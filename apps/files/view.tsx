/** The files app's window, for a person: a listing, or the lines a search matched. */

import type { AppView, WindowView } from "@umwelt/view/index.ts";

export interface FilesEntry {
	name: string;
	meta?: string;
	line?: number;
	text?: string;
}

export interface FilesData {
	mode: "list" | "match";
	query: string;
	cwd: string;
	root: string;
	entries: FilesEntry[];
	dropped: number;
}

function inView(view: WindowView, index: number, collapsed: boolean): boolean {
	if (collapsed) return false;
	return index >= view.from - 1 && index < view.to;
}

export const view: AppView<FilesData> = {
	is: (data): data is FilesData =>
		typeof data === "object" && data !== null && "mode" in data && Array.isArray((data as FilesData).entries),
	Window({ win, data }) {
		const { entries, mode, dropped } = data;
		return (
			<div className="list">
				{entries.length ? (
					entries.map((entry, i) => {
						const at = dropped + i;
						const cls = inView(win.view, at, win.collapsed) ? "row" : "row out";
						return mode === "list" ? (
							<div className={cls} key={at}>
								<span className="name">{entry.name}</span>
								<span className="meta">{entry.meta}</span>
							</div>
						) : (
							<div className={cls} key={at}>
								<span className="where">{`${entry.name}${entry.line ? `:${entry.line}` : ""}`}</span>
								<span className="hit">{(entry.text ?? "").trim()}</span>
							</div>
						);
					})
				) : (
					<div className="stub">Nothing matched</div>
				)}
			</div>
		);
	},
};
