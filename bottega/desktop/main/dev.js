/** File watching for an unpackaged run.
 *
 * The renderer is a page: reload it and the chats keep running, which is the
 * whole point of this split — a CSS tweak should not kill a model call. The
 * main process and bottega are Node modules loaded once, so those take a relaunch.
 * Packaged (`Bottega.app`) does not watch: that launch is for using the app, and
 * a save in another window should not take it down.
 */

import { watch } from "node:fs";
import { extname } from "node:path";
import { app } from "electron";

const RENDERER = new Set([".css", ".html", ".js"]);
const MAIN = new Set([".cjs", ".js", ".ts"]);

function debounce(fn, ms = 160) {
	/** @type {ReturnType<typeof setTimeout> | null} */
	let timer = null;
	return () => {
		if (timer) clearTimeout(timer);
		timer = setTimeout(fn, ms);
	};
}

function ignore(filename, kinds) {
	if (!filename) return true;
	const base = filename.replaceAll("\\", "/").split("/").pop() ?? filename;
	if (base.startsWith(".") || base.endsWith("~") || base.endsWith(".swp")) return true;
	if (base.includes(".test.")) return true;
	return !kinds.has(extname(base));
}

/**
 * @param {{
 *   renderer: string,
 *   main: string,
 *   bottega: string | string[],
 *   window: () => import("electron").BrowserWindow | null,
 *   afterReload: () => void,
 * }} paths
 */
export function watchSources({ renderer, main, bottega, window: current, afterReload }) {
	const reload = debounce(() => {
		const win = current();
		if (!win || win.isDestroyed()) return;
		win.webContents.once("did-finish-load", () => afterReload());
		win.webContents.reloadIgnoringCache();
	});

	let relaunching = false;
	const relaunch = debounce(() => {
		if (relaunching) return;
		relaunching = true;
		// `quit`, not `exit`: chats mid-step have a workspace file to finish.
		app.relaunch();
		app.quit();
	});

	watch(renderer, { recursive: true }, (_event, filename) => {
		if (!ignore(filename, RENDERER)) reload();
	});
	watch(main, { recursive: true }, (_event, filename) => {
		if (!ignore(filename, MAIN)) relaunch();
	});
	for (const dir of [bottega].flat()) {
		watch(dir, { recursive: true }, (_event, filename) => {
			if (!ignore(filename, MAIN)) relaunch();
		});
	}
}
