/** web — a text browser window.
 *
 * A page is a buffer, not a tool result: fetching a long article costs one
 * screenful of tokens, not the whole article, and the rest is a scroll away.
 * Extraction is deliberately crude (no dependencies) — the point of the
 * experiment is the window model, not the readability heuristics.
 */

import { replaceBuffer, type WindowState } from "../workspace.ts";
import { splitVerb, stateString, type AppDef } from "./index.ts";

const BLOCK_TAGS = /<\/?(p|div|section|article|header|footer|main|nav|li|tr|h[1-6]|br|hr)\b[^>]*>/gi;

const ENTITIES: Record<string, string> = {
	"&nbsp;": " ",
	"&amp;": "&",
	"&lt;": "<",
	"&gt;": ">",
	"&quot;": '"',
	"&#39;": "'",
	"&apos;": "'",
	"&mdash;": "—",
	"&ndash;": "–",
	"&hellip;": "…",
};

export function htmlToText(html: string): string {
	return html
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, "")
		.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => {
			const text = label.replace(/<[^>]+>/g, "").trim();
			return text ? `${text} [${href}]` : `[${href}]`;
		})
		.replace(BLOCK_TAGS, "\n")
		.replace(/<[^>]+>/g, "")
		.replace(/&#(\d+);/g, (_m, code: string) => String.fromCodePoint(Number(code)))
		.replace(/&[a-z#0-9]+;/gi, (entity) => ENTITIES[entity.toLowerCase()] ?? entity)
		.split("\n")
		.map((line) => line.replace(/[ \t ]+/g, " ").trim())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

async function navigate(win: WindowState, url: string): Promise<string> {
	const target = /^https?:\/\//i.test(url) ? url : `https://${url}`;
	const response = await fetch(target, {
		headers: { "user-agent": "viewport/0.1 (text browser)", accept: "text/html,text/plain,*/*" },
		redirect: "follow",
	});
	const body = await response.text();
	const type = response.headers.get("content-type") ?? "";
	const text = type.includes("html") || /^\s*<(!doctype|html)/i.test(body) ? htmlToText(body) : body;
	replaceBuffer(win, text || "[empty response]");
	win.state.url = response.url || target;
	win.state.status = response.status;
	win.title = (response.url || target).replace(/^https?:\/\//, "");
	return `loaded ${win.title} (HTTP ${response.status}, ${win.lines.length} lines)`;
}

export const web: AppDef = {
	name: "web",
	summary: "a text-only browser; a page becomes a scrollable buffer",
	verbs: [
		"open <url> — fetch a page and render it as text",
		"find <text> — scroll to the next line containing text",
		"goto <line> — scroll to a line",
	],
	defaults: { budget: 700, anchor: "top" },

	async open(arg, win) {
		if (!arg) {
			win.title = "(blank)";
			replaceBuffer(win, "[web: no page — type `open <url>`]");
			return;
		}
		await navigate(win, arg.trim());
	},

	async input(text, win) {
		const { verb, rest } = splitVerb(text);
		if (verb === "open") return await navigate(win, rest.trim());
		if (verb === "goto") {
			const line = Number(rest.trim());
			if (!Number.isFinite(line)) throw new Error(`goto needs a line number, got '${rest.trim()}'`);
			win.scroll = Math.max(0, Math.min(win.lines.length - 1, Math.floor(line) - 1));
			return `scrolled to line ${line}`;
		}
		if (verb === "find") {
			const needle = rest.trim().toLowerCase();
			if (!needle) throw new Error("find needs some text");
			const from = win.scroll + 1;
			const rel = win.lines.slice(from).findIndex((line) => line.toLowerCase().includes(needle));
			const hit = rel < 0 ? win.lines.findIndex((line) => line.toLowerCase().includes(needle)) : from + rel;
			if (hit < 0) return `no match for '${rest.trim()}'`;
			win.scroll = hit;
			return `found '${rest.trim()}' at line ${hit + 1}${rel < 0 ? " (wrapped)" : ""}`;
		}
		throw new Error(`web: unknown verb '${verb}'`);
	},

	status(win) {
		const url = stateString(win, "url");
		return url ? `${win.lines.length} lines` : "blank";
	},
};
