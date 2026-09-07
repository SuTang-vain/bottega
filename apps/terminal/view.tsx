/** The terminal's window, for a person: the command, its exit code, its output. */

import type { AppView, WindowView } from "@umwelt/view/index.ts";

export interface TerminalData {
	command: string;
	cwd: string;
	code: number | null;
	lines: string[];
	dropped: number;
	total: number;
}

function inView(view: WindowView, index: number, collapsed: boolean): boolean {
	if (collapsed) return false;
	return index >= view.from - 1 && index < view.to;
}

export const view: AppView<TerminalData> = {
	is: (data): data is TerminalData =>
		typeof data === "object" && data !== null && "command" in data && Array.isArray((data as TerminalData).lines),
	Window({ win, data }) {
		const { command, code, cwd, lines, dropped } = data;
		const from = lines[0] === `$ ${command}` ? 1 : 0;
		const out = lines.slice(from).map((line, i) => {
			const at = dropped + from + i;
			return (
				<span className={inView(win.view, at, win.collapsed) ? "" : "out"} key={at}>
					{`${line}\n`}
				</span>
			);
		});
		return (
			<div className="term">
				{command ? (
					<div className="cmd">
						<span className="sigil">$</span>
						<span className="line">{command}</span>
						{code === null ? null : <span className={code === 0 ? "code-ok" : "code-bad"}>{`exit ${code}`}</span>}
					</div>
				) : (
					<div className="cmd">
						<span className="sigil">·</span>
						<span>{cwd || "No command yet"}</span>
					</div>
				)}
				<pre>{out.length ? out : "(No output)"}</pre>
			</div>
		);
	},
};
