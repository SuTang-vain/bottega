/** browser — a web browser the agent drives, one window per tab.
 *
 * Over Vercel's `agent-browser`, which is already shaped like this harness:
 * the browser lives in a daemon rather than in the conversation, a page is
 * read as a snapshot of its interactive elements with refs (`@e3`) that go
 * stale when the page changes, and tabs have ids that are never reused.
 * The one thing it leaves to the agent — taking a fresh snapshot after
 * every change — is what a window does by itself. So a tab is a window, its
 * body is the snapshot, the active tab's snapshot is taken again after
 * every step, and a verb that acts on the page is followed by a look.
 *
 * Each workspace gets a browser session of its own, named after it, so two
 * chats do not share a page.
 */

import { spawnSync } from "node:child_process";
import {
	type AppDef,
	type Ctx,
	childEnv,
	empty,
	replaceBuffer,
	run,
	Type,
	type Verb,
	type WindowState,
} from "@bottega/core/app.ts";

const PROGRAM = "agent-browser";
const INSTALL = "npm install -g agent-browser && agent-browser install";
const SECONDS = 60;
const LIVE_SECONDS = 10;

interface Tab {
	tabId: string;
	label: string | null;
	title: string;
	url: string;
	active: boolean;
}

/** What a tab's window keeps. */
export interface State {
	tab: string;
	label: string;
	url: string;
	pageTitle: string;
	active: boolean;
	[key: string]: unknown;
}

export class BrowserError extends Error {}

const ref = Type.String({ description: "An element's ref from its tab window: @e3." });
const url = Type.String({ description: "The address." });

const VERBS: Verb[] = [
	{
		name: "open",
		description: "Go to a page in the active tab. Its window shows the page as elements with refs.",
		params: Type.Object({ url }),
	},
	{ name: "tabs", description: "The open tabs, the active one marked.", params: Type.Object({}), navigation: true },
	{
		name: "newtab",
		description: "Open a new tab, with a page and a label if you like. It becomes the active tab.",
		params: Type.Object({
			url: Type.Optional(url),
			label: Type.Optional(Type.String({ description: "A name for the tab: docs, app." })),
		}),
	},
	{
		name: "tab",
		description: "Switch to a tab by its id or label.",
		params: Type.Object({ which: Type.String({ description: "A tab id (t2) or label." }) }),
		navigation: true,
	},
	{ name: "click", description: "Click an element.", params: Type.Object({ ref }) },
	{
		name: "fill",
		description: "Clear a field and type into it.",
		params: Type.Object({ ref, text: Type.String({ description: "What to type." }) }),
	},
	{
		name: "type",
		description: "Type into an element without clearing it.",
		params: Type.Object({ ref, text: Type.String({ description: "What to type." }) }),
	},
	{
		name: "press",
		description: "Press a key: Enter, Tab, Escape, ArrowDown, Control+a.",
		params: Type.Object({ key: Type.String({ description: "The key." }) }),
	},
	{
		name: "select",
		description: "Choose an option in a dropdown.",
		params: Type.Object({ ref, value: Type.String({ description: "The option's value or visible label." }) }),
	},
	{
		name: "scroll",
		description: "Scroll the page.",
		params: Type.Object({
			direction: Type.String({ description: "up, down, left or right." }),
			pixels: Type.Optional(Type.String({ description: "How far; 600 by default." })),
		}),
	},
	{
		name: "wait",
		description: "Wait for text to appear on the page, or for a number of milliseconds.",
		params: Type.Object({ for: Type.String({ description: "Text to wait for, or milliseconds." }) }),
		navigation: true,
	},
	{ name: "back", description: "Go back one page.", params: Type.Object({}) },
	{ name: "forward", description: "Go forward one page.", params: Type.Object({}) },
	{
		name: "read",
		description: "The page's text, for reading rather than acting: the active tab's, or a URL's without opening it.",
		params: Type.Object({ url: Type.Optional(url) }),
		navigation: true,
	},
	{
		name: "text",
		description: "One element's text.",
		params: Type.Object({ ref }),
		navigation: true,
	},
	{
		name: "screenshot",
		description: "Save a picture of the page to a file.",
		params: Type.Object({ path: Type.String({ description: "Where to save it, .png." }) }),
		navigation: true,
	},
	{
		name: "close",
		description: "Close a tab by id or label, 'active' for the one in front, or 'all' to close the browser.",
		params: Type.Object({ which: Type.String({ description: "A tab id, a label, 'active', or 'all'." }) }),
	},
];

/** Every workspace drives a browser of its own. */
function session(ctx: Ctx): string {
	return `bottega-${ctx.ws.name}`;
}

function argvOf(ctx: Ctx, ...args: string[]): string[] {
	return [PROGRAM, "--session", session(ctx), ...args];
}

/** The program's answer, or its refusal: it prints `✗ …` and exits 0 for a ref it does not know. */
function answer(output: string): string {
	const first = output.trim().split("\n")[0] ?? "";
	if (first.startsWith("✗")) throw new BrowserError(first.slice(1).trim());
	return output;
}

async function browse(ctx: Ctx, ...args: string[]): Promise<string> {
	try {
		return answer(await run(argvOf(ctx, ...args), { cwd: ctx.workdir, seconds: SECONDS }));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (message.includes("is not installed")) throw new BrowserError(`${message} — install it: ${INSTALL}`);
		throw error;
	}
}

/** The same, blocking, for the live redraw inside a step. */
function browseSync(ctx: Ctx, ...args: string[]): string {
	const result = spawnSync(PROGRAM, argvOf(ctx, ...args).slice(1), {
		cwd: ctx.workdir,
		env: childEnv(),
		timeout: LIVE_SECONDS * 1000,
		encoding: "utf8",
	});
	if (result.error) throw result.error;
	if (result.status !== 0) throw new BrowserError(result.stderr.trim() || `${PROGRAM} exited ${result.status}`);
	return answer(result.stdout);
}

async function tabs(ctx: Ctx): Promise<Tab[]> {
	const raw = await browse(ctx, "tab", "list", "--json");
	const parsed = JSON.parse(raw) as { data?: { tabs?: Tab[] } };
	return parsed.data?.tabs ?? [];
}

function titleOf(tab: Pick<Tab, "tabId" | "label" | "title" | "url">): string {
	const what = tab.label || tab.title || tab.url.replace(/^https?:\/\//, "").slice(0, 50) || "blank";
	return `${tab.tabId} · ${what}`;
}

/** Draw a tab's window from what the page shows now. */
function drawTab(win: WindowState<State>, tab: Tab, snapshot: string | null): void {
	win.title = titleOf(tab);
	win.state.tab = tab.tabId;
	win.state.label = tab.label ?? "";
	win.state.url = tab.url;
	win.state.pageTitle = tab.title;
	win.state.active = tab.active;
	if (snapshot !== null) replaceBuffer(win, snapshot.trim() || empty("no interactive elements"));
	win.scroll = 0;
}

export const browser: AppDef<State> = {
	name: "browser",
	label: "Browser",
	about: "A web browser the agent drives, one window per tab.",
	summary:
		"a browser you drive: `open` a page and its tab's window shows it as elements with refs; `click`, `fill`, `type` and `press` act by ref and the window is drawn again after every step; `newtab` and `tab` for more than one page",
	guidance:
		"Read a page from its tab window rather than fetching it with the terminal. Refs like @e3 change when the page does; act on what the window shows now. `read` gives a page's prose when you need to read rather than act.",
	installable: true,
	defaults: { budget: 1200, anchor: "top", minContent: 200 },
	verbs: VERBS,

	async act(call, ctx) {
		const arg = (key: string) => {
			const value = call.args[key];
			return typeof value === "string" ? value.trim() : "";
		};
		/** The window of a tab, and the one of the active tab drawn from a fresh snapshot. */
		const sync = async (): Promise<WindowState<State> | undefined> => {
			const listed = await tabs(ctx);
			const ids = new Set(listed.map((tab) => tab.tabId));
			for (const win of ctx.ws.windows.filter((entry) => entry.app === "browser" && entry.state.tab)) {
				if (!ids.has(String(win.state.tab))) ctx.ws.remove(win.id);
			}
			let active: WindowState<State> | undefined;
			for (const tab of listed) {
				const win = (await ctx.windowFor(
					(entry) => entry.app === "browser" && entry.state.tab === tab.tabId,
					tab.tabId,
				)) as WindowState<State>;
				drawTab(win, tab, tab.active ? await browse(ctx, "snapshot", "-i") : null);
				if (tab.active) active = win;
			}
			if (active) ctx.focus(active);
			return active;
		};
		const acted = async (did: string): Promise<string> => {
			const active = await sync();
			return active ? `${did} — ${active.id} ${active.title}` : did;
		};

		switch (call.verb) {
			case "open": {
				const out = await browse(ctx, "open", arg("url"));
				return acted(out.trim().split("\n")[0] || `opened ${arg("url")}`);
			}
			case "tabs": {
				const listed = await tabs(ctx);
				return listed.map((tab) => `${tab.active ? "→ " : "  "}${titleOf(tab)} ${tab.url}`).join("; ") || "no tabs";
			}
			case "newtab": {
				const args = ["tab", "new"];
				if (arg("label")) args.push("--label", arg("label"));
				if (arg("url")) args.push(arg("url"));
				await browse(ctx, ...args);
				// `tab new` returns before the page has loaded; the snapshot waits for it.
				if (arg("url")) await browse(ctx, "wait", "--load", "domcontentloaded").catch(() => undefined);
				return acted("new tab");
			}
			case "tab":
				await browse(ctx, "tab", arg("which"));
				return acted(`switched to ${arg("which")}`);
			case "click":
				await browse(ctx, "click", arg("ref"));
				return acted(`clicked ${arg("ref")}`);
			case "fill":
				await browse(ctx, "fill", arg("ref"), arg("text"));
				return acted(`filled ${arg("ref")}`);
			case "type":
				await browse(ctx, "type", arg("ref"), arg("text"));
				return acted(`typed into ${arg("ref")}`);
			case "press":
				await browse(ctx, "press", arg("key"));
				return acted(`pressed ${arg("key")}`);
			case "select":
				await browse(ctx, "select", arg("ref"), arg("value"));
				return acted(`selected ${arg("value")}`);
			case "scroll":
				await browse(ctx, "scroll", arg("direction") || "down", arg("pixels") || "600");
				return acted(`scrolled ${arg("direction") || "down"}`);
			case "wait": {
				const what = arg("for");
				await (/^\d+$/.test(what) ? browse(ctx, "wait", what) : browse(ctx, "wait", "--text", what));
				return acted(`waited for ${what}`);
			}
			case "back":
				await browse(ctx, "back");
				return acted("went back");
			case "forward":
				await browse(ctx, "forward");
				return acted("went forward");
			case "read": {
				const where = arg("url");
				const text = await browse(ctx, ...(where ? ["read", where] : ["read"]));
				const title = where ? `read ${where.replace(/^https?:\/\//, "").slice(0, 60)}` : "read";
				const win = await ctx.windowFor((entry) => entry.app === "browser" && entry.title === title, title);
				win.title = title;
				replaceBuffer(win, text.trim() || empty("nothing to read"));
				win.scroll = 0;
				ctx.focus(win);
				return `${title}: ${win.lines.length} line(s) — ${win.id}`;
			}
			case "text":
				return (await browse(ctx, "get", "text", arg("ref"))).trim().slice(0, 400) || "(empty)";
			case "screenshot":
				return (await browse(ctx, "screenshot", arg("path"))).trim().split("\n")[0] || `saved ${arg("path")}`;
			case "close": {
				const which = arg("which");
				if (which === "all") {
					await browse(ctx, "close");
					for (const win of ctx.ws.windows.filter((entry) => entry.app === "browser" && entry.state.tab))
						ctx.ws.remove(win.id);
					return "browser closed";
				}
				try {
					await browse(ctx, ...(which === "active" ? ["tab", "close"] : ["tab", "close", which]));
				} catch (error) {
					// The last tab cannot be closed on its own: closing it is closing the browser.
					if (!/last tab/i.test(error instanceof Error ? error.message : "")) throw error;
					await browse(ctx, "close");
					for (const win of ctx.ws.windows.filter((entry) => entry.app === "browser" && entry.state.tab))
						ctx.ws.remove(win.id);
					return "closed the last tab, and with it the browser";
				}
				return acted(`closed ${which}`);
			}
			default:
				throw new BrowserError(`browser has no verb '${call.verb}'`);
		}
	},

	open(arg, win) {
		win.title = arg;
		replaceBuffer(win, empty("nothing yet"));
	},

	status(win) {
		if (!win.state.tab) return "";
		return `${win.state.active ? "active · " : ""}${String(win.state.url).slice(0, 60)}`;
	},

	chrome(win) {
		if (!win.state.tab) return [];
		const lines = win.state.pageTitle ? [String(win.state.pageTitle)] : [];
		// Only the active tab is looked at again each step; the others show what
		// they showed when last in front, and say so.
		if (!win.state.active) lines.push(`(as last seen — \`tab ${win.state.tab}\` brings it in front and looks again)`);
		return lines;
	},

	onStep(win, _event, ctx) {
		// The active tab is looked at again after every step: the page may have moved on its own.
		if (!win.state.active) return;
		try {
			drawTab(
				win,
				{
					tabId: String(win.state.tab),
					label: (win.state.label as string) || null,
					title: browseSync(ctx, "get", "title").trim(),
					url: browseSync(ctx, "get", "url").trim(),
					active: true,
				},
				browseSync(ctx, "snapshot", "-i"),
			);
		} catch (error) {
			replaceBuffer(win, `[${error instanceof Error ? error.message : String(error)}]`);
		}
	},
};
