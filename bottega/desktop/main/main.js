/** The window, and the verbs the page is allowed.
 *
 * The agent lives here, in the main process, because bottega *is* a Node program —
 * the workspace is a directory, the actions are `node:fs` and `node:child_process`,
 * and Electron's main process is Node. Nothing is shimmed, nothing is proxied
 * over a socket, and the page is given none of it.
 *
 * More than one chat can be open at a time and **the ones you are not looking at
 * keep running**. That is the whole reason the list on the left is worth having:
 * a rail you can only switch to a stopped thing with is a page transition with
 * extra steps.
 */

import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Workspace } from "@bottega/core/workspace.ts";
import { authApp, signOutApp } from "@bottega/host/apps.ts";
import { bottegaStore, loadKeys } from "@bottega/host/store.ts";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, session, shell } from "electron";
import { catalogIsStale, refreshCatalog } from "../../src/catalog.ts";
import {
	addProvider,
	anyKey,
	keyStatus,
	probeModels,
	removeKey,
	removeProvider,
	setKey,
	setService,
} from "../../src/keys.ts";
import { allModels } from "../../src/models.ts";
import { APIS } from "../../src/providers.ts";
import { envProxy, routeThroughEnvProxy } from "../../src/proxy.ts";
import { updateSettings } from "../../src/settings.ts";
import { adoptShellPath } from "../../src/shell.ts";
import { Agent } from "./agent.js";
import { appSettings, setAppSettings, verifyAppSettings } from "./appsettings.js";
import { catalog, projects, sessionsIn } from "./workspaces.js";

const here = dirname(fileURLToPath(import.meta.url));

// The menu bar and the Dock say Bottega rather than Electron, whether this was
// started by `npm start` or by the bundle `build/make-app.sh` writes.
app.setName("Bottega");
const renderer = join(here, "..", "renderer");

/**
 * The one page allowed to call into the main process. Every handler below is
 * registered through this, so a frame that is not our renderer — should one
 * ever be loaded — is refused before any argument is looked at.
 */
const PAGE = pathToFileURL(join(renderer, "index.html")).href;

/** @type {typeof ipcMain.handle} */
function handle(channel, listener) {
	ipcMain.handle(channel, (event, ...args) => {
		if (event.senderFrame?.url !== PAGE)
			throw new Error(`${channel}: refused for ${event.senderFrame?.url ?? "an unknown frame"}`);
		return listener(event, ...args);
	});
}

/** key -> Agent, for every chat that has been opened this run. */
const agents = new Map();
/** The one being drawn. */
/** @type {string | null} */
let active = null;
/**
 * The menu bar. Mostly the standard roles, so copy, paste, undo and the window
 * menu behave as they do in every other app; what is bottega's own is where a
 * person on a Mac looks for it — Settings under the app's name, with ⌘,.
 * The page does the work: the menu only tells it what was asked for.
 */
function applicationMenu() {
	/** @param {string} command */
	const tell = (command) => () => {
		const target = win ?? BrowserWindow.getAllWindows()[0];
		if (target && !target.isDestroyed()) target.webContents.send("bottega:command", command);
	};
	/** @type {import("electron").MenuItemConstructorOptions[]} */
	const dev = app.isPackaged ? [] : [{ type: "separator" }, { role: "reload" }, { role: "toggleDevTools" }];
	return Menu.buildFromTemplate([
		{
			label: app.name,
			submenu: [
				{ role: "about" },
				{ type: "separator" },
				{ label: "Settings…", accelerator: "CmdOrCtrl+,", click: tell("settings") },
				{ type: "separator" },
				{ role: "services" },
				{ type: "separator" },
				{ role: "hide" },
				{ role: "hideOthers" },
				{ role: "unhide" },
				{ type: "separator" },
				{ role: "quit" },
			],
		},
		{ role: "editMenu" },
		{
			label: "View",
			submenu: [
				{ label: "Toggle Chat List", accelerator: "CmdOrCtrl+\\", click: tell("toggle-rail") },
				{ label: "As the Model Saw It", accelerator: "CmdOrCtrl+I", click: tell("inspect") },
				{ type: "separator" },
				{ role: "togglefullscreen" },
				...dev,
			],
		},
		{ role: "windowMenu" },
	]);
}

/** @type {import("electron").BrowserWindow | null} */
let win = null;

/** The window, where a handler can only have been reached from one. */
function theWindow() {
	if (!win) throw new Error("the app has no window open");
	return win;
}

function createWindow() {
	win = new BrowserWindow({
		width: 1500,
		height: 940,
		minWidth: 980,
		minHeight: 600,
		backgroundColor: "#111110",
		titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
		trafficLightPosition: { x: 14, y: 16 },
		webPreferences: {
			preload: join(here, "preload.cjs"),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
		},
	});
	// The page is this app's and only this app's. Nothing it shows may take the
	// window somewhere else or open another, however a link or a script tries.
	win.webContents.on("will-navigate", (event) => event.preventDefault());
	win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
	win.loadFile(join(renderer, "index.html"));
	if (process.argv.includes("--dev")) win.webContents.openDevTools({ mode: "detach" });
}

/**
 * Which chats are working.
 *
 * This used to report every chat the process had a session for, which is a fact
 * about the program and not about the work: a chat you opened and clicked away
 * from was marked, and the mark meant nothing had happened. What a person wants
 * from a list of chats is which one is busy.
 */
function working() {
	return [...agents.values()].filter((agent) => agent.busyText).map((agent) => agent.key);
}

function sendState() {
	if (!win || win.isDestroyed()) return;
	const agent = active ? agents.get(active) : null;
	try {
		win.webContents.send("bottega:state", agent ? { ...agent.state(), key: agent.key, working: working() } : null);
	} catch (error) {
		// A workspace this app cannot describe is a bug in the description, not a
		// reason to take the agent down with it — it is still running, and its work
		// is still on disk.
		console.error("snapshot failed:", error);
	}
}

/**
 * One chat changed. Only the one on screen is worth a repaint; the others are
 * worth a dot on the rail, so that a chat working in the background says so.
 */
function changed(key) {
	if (key === active) sendState();
	else if (win && !win.isDestroyed()) win.webContents.send("bottega:working", working());
}

handle("bottega:chats", () => ({ projects: projects(), working: working(), active, keyed: anyKey() }));

/**
 * What a new chat can be pointed at. Asked of the services first when the
 * cached list is old enough to be worth a round trip — the command line does
 * this in `bottega models`, and a picker that never asked would offer whatever
 * the pinned dependency knew. Bounded and caught: a slow or absent network
 * costs the picker a few seconds at most, and then it lists what is on disk.
 */
handle("bottega:catalog", async () => {
	if (catalogIsStale()) {
		try {
			const refresh = refreshCatalog(allModels());
			const patience = new Promise((resolve) => setTimeout(() => resolve(new Map()), 4000));
			for (const [id, error] of await Promise.race([refresh, patience])) {
				console.error(`${id}: could not refresh the model list — ${error.message}`);
			}
		} catch (error) {
			console.error("could not refresh the model list:", error);
		}
	}
	return catalog();
});

/**
 * A verb the page calls for its result, never for its rejection: what went
 * wrong comes back as a sentence, with whatever the panel needs to redraw
 * from what is true rather than from what it just asked for.
 * @template T
 * @param {() => T | Promise<T>} fn
 * @param {() => Record<string, unknown>} [also] what to send back alongside a failure
 */
async function reply(fn, also) {
	try {
		return { ok: true, ...(await fn()) };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error), ...(also?.() ?? {}) };
	}
}

/**
 * The keys, and the two things that can be done to one.
 *
 * The page is told which providers are configured and from where; it is never
 * told a key. It has no use for one — every request is made in this process —
 * and a secret that does not cross the bridge cannot escape through the page.
 *
 * Every write answers with the whole status, so the panel redraws from what is
 * true rather than from what it just asked for.
 */
const withKeys = () => ({ keys: keyStatus() });
handle("bottega:keys", () => keyStatus());
handle("bottega:setKey", (_event, { provider, key, service }) =>
	reply(() => ({ keys: setKey(provider, key, service) }), withKeys),
);
handle("bottega:removeKey", (_event, provider) => reply(() => ({ keys: removeKey(provider) }), withKeys));
/** Which of a brand's endpoints a key is for. Remembered, because pi cannot tell. */
handle("bottega:setService", (_event, { provider, service }) =>
	reply(() => ({ keys: setService(provider, service) }), withKeys),
);
/** Adding an endpoint, and asking one what it serves. */
handle("bottega:addProvider", (_event, spec) => reply(() => ({ keys: addProvider(spec) }), withKeys));
handle("bottega:removeProvider", (_event, provider) => reply(() => ({ keys: removeProvider(provider) }), withKeys));
/** The protocols an endpoint can speak, as the form has to spell them. */
handle("bottega:apis", () => Object.entries(APIS).map(([id, shape]) => ({ id, label: shape.label, hint: shape.hint })));
handle("bottega:probeModels", (_event, spec) => reply(async () => ({ models: await probeModels(spec) })));

// -- the apps' own settings --------------------------------------------------
//
// Drawn from each app's declaration rather than written per app: the page is
// told the schema, what is set and what is missing, and sends back what was
// typed. A secret is reported as set or not, never as itself. Every write
// answers with the whole listing, as the keys do.
handle("bottega:appSettings", () => appSettings());
handle("bottega:setAppSettings", (_event, { app, values }) => reply(() => ({ apps: setAppSettings(app, values) })));
handle("bottega:verifyAppSettings", (_event, { app, values }) =>
	reply(async () => ({ note: await verifyAppSettings(app, values) })),
);
// Sign in to a remote app: the consent page opens in the person's browser and
// the answer waits, minutes if need be, for them to come back.
handle("bottega:authApp", (_event, name) =>
	reply(async () => ({ note: await authApp(String(name), bottegaStore(), (url) => shell.openExternal(url)) })),
);
handle("bottega:signOutApp", (_event, name) =>
	reply(async () => ({ note: await signOutApp(String(name), bottegaStore()) })),
);

/**
 * The menu on a chat, and the one thing in it.
 *
 * Native rather than drawn: a context menu is the operating system's, and one
 * built out of divs is a context menu that looks wrong on every machine but the
 * one it was styled on. The confirmation is native for the same reason, and it
 * is asked at all because deleting a chat takes its whole workspace with it —
 * the windows, the notes, the plan, the journal — and there is no undo.
 */
handle("bottega:chatMenu", async (_event, { workdir, session, title }) => {
	const key = Agent.keyFor(workdir, session);
	const chose = await new Promise((resolve) => {
		const menu = Menu.buildFromTemplate([{ label: "Delete Chat…", click: () => resolve("delete") }]);
		menu.popup({ window: theWindow(), callback: () => resolve(null) });
	});
	if (chose !== "delete") return { deleted: false };

	const { response } = await dialog.showMessageBox(theWindow(), {
		type: "warning",
		buttons: ["Delete", "Cancel"],
		defaultId: 1,
		cancelId: 1,
		message: `Delete “${title || session}”?`,
		detail: "Its windows, notes, plan and journal go with it. This cannot be undone.",
	});
	if (response !== 0) return { deleted: false };

	const agent = agents.get(key);
	if (agent) {
		agents.delete(key);
		await agent.leave();
	}
	Workspace.remove(bottegaStore(), session, workdir);
	if (active === key) {
		active = null;
		sendState();
	}
	return { deleted: true };
});

/** What a new chat starts with. Answers with the settings as written. */
handle(
	"bottega:setDefaults",
	(_event, patch) =>
		updateSettings((settings) => {
			settings.defaults = { ...settings.defaults, ...patch };
		}).defaults,
);

handle("bottega:configure", (_event, patch) => current()?.configure(patch) ?? { ok: false });

handle("bottega:pickFolder", async () => {
	const picked = await dialog.showOpenDialog(theWindow(), { properties: ["openDirectory", "createDirectory"] });
	if (picked.canceled || !picked.filePaths[0]) return null;
	return { workdir: picked.filePaths[0], sessions: sessionsIn(picked.filePaths[0]) };
});

handle("bottega:open", (_event, what) =>
	reply(async () => {
		const existing = what.session ? agents.get(Agent.keyFor(what.workdir, what.session)) : null;
		if (existing) {
			active = existing.key;
			sendState();
			return { key: active };
		}
		const ws = await Agent.open(what);
		const agent = new Agent(ws, changed);
		agents.set(agent.key, agent);
		active = agent.key;
		sendState();
		return { key: active };
	}),
);

const current = () => (active ? agents.get(active) : null);

handle("bottega:send", (_event, text) => {
	const agent = current();
	if (!agent) return { ok: false };
	// A doc on screen is dismissed by the next thing said, the way a pager is.
	agent.dismissDoc();
	agent.submit(text);
	return { ok: true };
});

// Links in a reply open in the browser. Never in this window: there is nothing
// to navigate back to, and a page loaded over the app is the app gone.
handle("bottega:openExternal", (_event, url) => {
	if (/^https?:\/\//.test(String(url))) shell.openExternal(String(url));
});

handle("bottega:act", (_event, { name, args }) => current()?.act(name, args ?? {}) ?? { ok: false });
handle("bottega:interrupt", () => ({ ok: current()?.interrupt() ?? false }));
handle("bottega:inspect", (_event, step) => current()?.inspect(step) ?? null);

/**
 * Reach a model the way the machine already reaches the web.
 *
 * Launched from the Dock, the app has none of a shell's environment; what it
 * does have is the system proxy, which Chromium knows and Node's fetch does
 * not. So the system's answer for an https URL is written into the
 * environment and every fetch in this process goes through it — unless the
 * environment already named a proxy, which wins.
 */
async function routeThroughSystemProxy() {
	if (!envProxy()) {
		try {
			const answer = await session.defaultSession.resolveProxy("https://openrouter.ai/");
			const m = /^PROXY\s+([^;\s]+)/.exec(answer);
			if (m) process.env.HTTPS_PROXY = process.env.HTTP_PROXY = `http://${m[1]}`;
		} catch {
			// No answer is a direct connection, which is what happens anyway.
		}
	}
	const proxy = routeThroughEnvProxy();
	if (proxy) console.error(`proxy: ${proxy}`);
}

app.whenReady().then(async () => {
	// Keys, before anything asks what this app can talk to.
	//
	// They used to arrive as a side effect of opening a chat, which is too late
	// for the list of models: pressing `＋` on a fresh launch asked which
	// providers had keys before any had been read, and the answer was "none of
	// them" — the dialog offered `faux` and nothing else. Launched from the Dock
	// it is worse, because macOS hands an app none of a shell's environment.
	//
	// One environment per process, so a project-local `.env` cannot override this
	// once it is set. That is a limitation of holding many projects in one window
	// rather than a choice: `~/.bottega/.env` is the place a key belongs.
	// The Dock hands the app no shell: without the shell's PATH, every program
	// the person installed is "not installed" to the apps that run one.
	adoptShellPath();
	loadKeys();

	// Unpackaged, the Dock shows Electron's own icon; a packaged build would take
	// `build/icon.icns` from its bundle instead. Same artwork either way.
	if (process.platform === "darwin" && app.dock) {
		const icon = nativeImage.createFromPath(join(here, "..", "build", "icon.png"));
		if (!icon.isEmpty()) app.dock.setIcon(icon);
	}
	Menu.setApplicationMenu(applicationMenu());
	createWindow();
	// After the window, so nothing waits on the network to see the page; long
	// before the first model call, which is seconds away.
	await routeThroughSystemProxy();
	if (!app.isPackaged) {
		const { watchSources } = await import("./dev.js");
		watchSources({
			renderer,
			main: here,
			bottega: [join(here, "..", "..", "src"), join(here, "..", "..", "..", "core", "src")],
			window: () => win,
			afterReload: sendState,
		});
	}
	app.on("activate", () => {
		if (BrowserWindow.getAllWindows().length === 0) createWindow();
	});
});

app.on("window-all-closed", () => {
	if (process.platform !== "darwin") app.quit();
});

// A chat that is mid-step owns a model call and a workspace file. Let them all
// finish their write before the process goes.
app.on("before-quit", async (event) => {
	if (!agents.size) return;
	event.preventDefault();
	const leaving = [...agents.values()];
	agents.clear();
	await Promise.all(leaving.map((agent) => agent.leave()));
	app.quit();
});
