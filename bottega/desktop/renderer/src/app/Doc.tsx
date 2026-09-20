/** The pager: a document over the page, and the inspector, which is one. */

import { IconButton } from "@bottega/ui/Button.tsx";
import { Close } from "@bottega/ui/glyphs.tsx";
import { FrameStrip } from "./FrameStrip.tsx";

interface Part {
	title: string | null;
	body: string;
	open?: boolean;
	wrap?: boolean;
}
interface Role {
	name: string;
	body?: string;
	parts?: Part[];
	break?: boolean;
}

/** A text with `# headings` in it, as sections, each folding. */
function byHeading(text: string): Part[] {
	const parts: Part[] = [];
	let title: string | null = null;
	let buf: string[] = [];
	const flush = () => {
		const body = buf.join("\n").replace(/^\n+/, "").replace(/\n+$/, "");
		if (title || body) parts.push({ title, body });
		buf = [];
	};
	for (const line of text.split("\n")) {
		const heading = /^# (.+)$/.exec(line);
		if (heading) {
			flush();
			title = heading[0];
		} else buf.push(line);
	}
	flush();
	return parts;
}

/** One step as the API saw it: the prompt that went in, and what came back. */
export function inspectRoles(view: BottegaInspect): Role[] {
	const roles: Role[] = [
		{ name: "System prompt", parts: byHeading(view.system) },
		{ name: "Input", body: view.screen },
	];
	const out = view.output;
	if (out) {
		roles.push({
			name: "Output",
			break: true,
			parts: [
				{ title: "# thinking", body: out.thinking || "(none)", open: true, wrap: true },
				{ title: "# text", body: out.text || "(none)", open: true, wrap: true },
				{
					title: "# calls",
					body: out.calls.length
						? out.calls.map((call) => `${call.name}(${JSON.stringify(call.arguments, null, 2)})`).join("\n\n")
						: "(none)",
					open: true,
					wrap: true,
				},
			],
		});
	} else roles.push({ name: "Output", body: "(no output yet)", break: true });
	return roles;
}

export function inspectTitle(view: BottegaInspect): string {
	if (view.live) return "As the model saw it · now";
	if (view.pending && view.step === view.steps.at(-1))
		return `As the model saw it · step ${view.step} (this step still writing)`;
	return `As the model saw it · step ${view.step}`;
}

function Fold({ part }: { part: Part }) {
	if (!part.title) return <p className="doc-lede">{part.body}</p>;
	return (
		<details className="doc-fold" open={Boolean(part.open)}>
			<summary>{part.title}</summary>
			<pre className={part.wrap ? "wrap" : undefined}>{part.body}</pre>
		</details>
	);
}

export function Doc({
	title,
	content,
	steps,
	selected,
	onSelect,
	onClose,
}: {
	title: string;
	content: string | Role[];
	/** The frame strip, when the document is a step's: which steps, which is shown. */
	steps?: number[];
	selected?: number | null;
	onSelect?: (step: number | null) => void;
	onClose: () => void;
}) {
	return (
		<div className="doc">
			<div className="doc-inner">
				<header>
					<span>{title}</span>
					<IconButton title="Close" onClick={onClose}>
						<Close />
					</IconButton>
				</header>
				{steps && onSelect ? (
					<FrameStrip className="doc-steps" steps={steps} selected={selected ?? null} onSelect={onSelect} />
				) : null}
				<div className="doc-scroll">
					{typeof content === "string" ? (
						<pre>{content}</pre>
					) : (
						content.map((role) => (
							<section className={role.break ? "doc-role break" : "doc-role"} key={role.name}>
								<h2>{role.name}</h2>
								{role.parts ? (
									role.parts.map((part, i) => <Fold part={part} key={part.title ?? i} />)
								) : (
									<pre>{role.body}</pre>
								)}
							</section>
						))
					)}
				</div>
			</div>
		</div>
	);
}
