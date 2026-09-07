/** One renderer per app: the window's own contents, drawn as that app.
 *
 * blit's apps already hold their content as structure — a path and its regions,
 * a command and its exit code, a list of tasks. The prompt is a *rendering* of
 * that for a reader who can only take text. These are a second rendering, for a
 * reader who can take shape and colour, from the same structure. Neither is the
 * source of truth and neither parses the other.
 */

/** Is buffer line `index` (0-based) in the slice that reached the model? */
function inView(view: BlitView, index: number, collapsed: boolean): boolean {
	if (collapsed) return false;
	return index >= view.from - 1 && index < view.to;
}

function Editor({ win, data }: { win: BlitWindow; data: BlitEditorData }) {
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
	return <div className="code">{rows.length ? rows : <div className="stub">nothing open</div>}</div>;
}

function Terminal({ win, data }: { win: BlitWindow; data: BlitTerminalData }) {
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
					<span>{cwd || "no command yet"}</span>
				</div>
			)}
			<pre>{out.length ? out : "(no output)"}</pre>
		</div>
	);
}

function Files({ win, data }: { win: BlitWindow; data: BlitFilesData }) {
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
				<div className="stub">nothing matched</div>
			)}
		</div>
	);
}

const MARK: Record<string, string> = { todo: "☐", doing: "●", done: "☑", dropped: "⊗" };

function Tasks({ data }: { data: BlitTasksData }) {
	if (!data.projects.length) return <div className="stub">no plan yet</div>;
	return (
		<div className="tasks">
			{data.projects.map((project, p) => (
				<div className="project" key={project.name || p}>
					{project.name ? <h4>{project.name}</h4> : null}
					{project.tasks.map((task) => (
						<div className={`task ${task.status}`} key={task.id}>
							<span className="mark">{MARK[task.status] ?? "☐"}</span>
							<span className="what">
								<span className="text">{task.text}</span>
								{task.acceptance ? <span className="acceptance">{task.acceptance}</span> : null}
								{task.note ? <span className="outcome">{task.note}</span> : null}
							</span>
						</div>
					))}
				</div>
			))}
		</div>
	);
}

function Notes({ data }: { data: BlitNotesData }) {
	if (!data.notes.length) return <div className="stub">nothing noted yet</div>;
	return (
		<div className="notes">
			{data.notes.map((note) => (
				<div className="note-row" key={note.id}>
					<span className="id">{note.id}</span>
					<span>
						{note.text}
						{note.source ? <span className="src">{`  — ${note.source}`}</span> : null}
					</span>
				</div>
			))}
		</div>
	);
}

const OBVIOUS = new Set(["command", "text", "path", "pattern", "target", "summary", "note"]);

/** A call's arguments on one line, the obvious ones unlabelled. */
export function args(raw: string): string {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw || "{}");
	} catch {
		return raw;
	}
	if (!parsed || typeof parsed !== "object") return String(raw);
	return Object.entries(parsed)
		.map(([key, value]) => {
			const text = typeof value === "string" ? value : JSON.stringify(value);
			const brief = text.length > 90 ? `${text.slice(0, 90)}…` : text;
			return OBVIOUS.has(key) ? brief : `${key}=${brief}`;
		})
		.join("  ")
		.replace(/\n/g, " ⏎ ");
}

function Journal({ data }: { data: BlitJournalData }) {
	if (!data.entries.length) return <div className="stub">nothing done yet</div>;
	const steps: { step: number; ops: BlitJournalEntry[] }[] = [];
	for (const entry of data.entries) {
		const last = steps[steps.length - 1];
		if (last?.step === entry.step) last.ops.push(entry);
		else steps.push({ step: entry.step, ops: [entry] });
	}
	return (
		<div className="journal">
			{steps.map(({ step, ops }) => (
				<div className="step-group" key={step}>
					<div className="no">{`s${step}`}</div>
					<div className="ops">
						{ops.map((entry) => (
							<div className="op" key={entry.id}>
								<span className="tool">{entry.tool}</span>
								<span className="what">{args(entry.args) || entry.note.split("\n")[0]}</span>
							</div>
						))}
					</div>
				</div>
			))}
		</div>
	);
}

/** The window's contents as its app draws them, or its lines when the app projects nothing. */
export function Body({ win }: { win: BlitWindow }) {
	const data = win.data;
	switch (win.app) {
		case "editor":
			if ("regions" in data && Array.isArray(data.regions)) return <Editor win={win} data={data} />;
			break;
		case "terminal":
			if ("command" in data && Array.isArray(data.lines)) return <Terminal win={win} data={data} />;
			break;
		case "files":
			if ("mode" in data && Array.isArray(data.entries)) return <Files win={win} data={data} />;
			break;
		case "tasks":
			if ("projects" in data && Array.isArray(data.projects)) return <Tasks data={data} />;
			break;
		case "notes":
			if ("notes" in data && Array.isArray(data.notes)) return <Notes data={data} />;
			break;
		case "journal":
			if ("entries" in data && !("mode" in data) && Array.isArray(data.entries)) return <Journal data={data} />;
			break;
		case "chat":
			if ("turns" in data && Array.isArray(data.turns))
				return <div className="stub">{`${data.turns.length} message(s) — on the left`}</div>;
			break;
	}
	const lines = "lines" in data ? data.lines : [];
	return <pre className="plain">{lines.join("\n")}</pre>;
}
