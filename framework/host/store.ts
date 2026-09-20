/** The machine's store: `~/.bottega`, holding sessions, the key file and the apps' settings.
 *
 * Core owns no directory; a host hands every workspace a `Store`. This is the
 * one every host on a machine shares, so that a token a person gave an app in
 * one front end is the token that app has in every other. A host with a home
 * of its own for sessions — the pi extension, under pi's directory — asks for
 * the same store with its sessions kept there (`hostStore`). `BOTTEGA_HOME` moves it, for the two callers that must not write into
 * a person's home: the test suite, which would otherwise leave a project
 * directory behind for every temporary workspace it makes, and a container,
 * whose home is not where its results are collected from.
 *
 * Secrets live in `.env` beside the sessions — provider keys under the names
 * the provider layer reads, everything else under `BOTTEGA_KEY_<ID>` — and are
 * loaded into the environment once, at startup. A variable already exported in
 * the shell wins over the file, so an operator can override a stored key
 * without editing it. An app's other settings — an endpoint, a region, a flag
 * — are not secrets and go to `apps.json` beside it, one object per app.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { envStore, KEY_PREFIX, keyVar, type Store } from "@bottega/core/store.ts";
import { bottegaHome } from "@bottega/install/index.ts";

export { bottegaHome };

/** Where the secrets are. bottega's command line and its desktop read the same file. */
export function keysFile(): string {
	return join(bottegaHome(), ".env");
}

/** Where an app's settings that are not secrets are: `{ [app]: { [field]: value } }`. */
export function appsFile(): string {
	return join(bottegaHome(), "apps.json");
}

/** `KEY=value` lines; `export` prefixes, comments and matching quotes are understood. */
export function parseDotenv(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (!line || line.startsWith("#")) continue;
		const eq = line.indexOf("=");
		if (eq <= 0) continue;
		const key = line
			.slice(0, eq)
			.replace(/^export\s+/, "")
			.trim();
		if (!key) continue;
		let value = line.slice(eq + 1).trim();
		const quote = value[0];
		if ((quote === '"' || quote === "'") && value.endsWith(quote) && value.length > 1) {
			value = value.slice(1, -1);
		}
		out[key] = value;
	}
	return out;
}

/**
 * Load the key file into the environment. What the shell already exported
 * stays. `only` loads the names it accepts and leaves the rest in the file: a
 * host inside another program loads the apps' keys and not the providers',
 * which would change who that program thinks it is talking to.
 */
export function loadKeys(only: (name: string) => boolean = () => true): void {
	const file = keysFile();
	if (!existsSync(file)) return;
	for (const [key, value] of Object.entries(parseDotenv(readFileSync(file, "utf8")))) {
		if (only(key)) process.env[key] ??= value;
	}
}

/* ── writing the key file ────────────────────────────────────────────────── */

function keysText(): string {
	try {
		const file = keysFile();
		return existsSync(file) ? readFileSync(file, "utf8") : "";
	} catch {
		return ""; // an unreadable store means no stored keys, not a dead app
	}
}

/** A value that survives a round trip through `parseDotenv`. */
function quote(value: string): string {
	return /[\s#'"]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
}

/** Only the owner reads a file of secrets, whether this call made it or found it. */
function ownerOnly(file: string): void {
	// `writeFileSync`'s mode applies only when it creates the file, and this one
	// usually exists already. A file of secrets the rest of the machine can read
	// is worth one action to prevent.
	try {
		chmodSync(file, 0o600);
	} catch {
		// A store on a filesystem without modes is still a store.
	}
}

/**
 * Write `VAR=value` into the key file, replacing the line if it is already
 * there, and into this process, so the change lands without a relaunch.
 * `null` removes both.
 *
 * Line-wise rather than rewriting the file from a parsed map: this file is
 * hand-editable and somebody's comments and ordering are theirs to keep. A
 * fresh file gets a header saying what it is, because a bare list of secrets
 * in a dotfile should say who put it there. One writer for every secret —
 * a provider's key, an app's token — so there is one idea of file permissions.
 */
export function writeKeyVar(variable: string, value: string | null): void {
	const file = keysFile();
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	const existing = keysText();
	const pattern = new RegExp(`^\\s*(export\\s+)?${variable}\\s*=.*$`, "m");
	let next: string;
	if (value === null) {
		// The newline goes with the line. Left behind, it is a blank line that
		// accumulates one per key anybody ever removed.
		next = existing.replace(new RegExp(`^\\s*(export\\s+)?${variable}\\s*=.*\\n?`, "m"), "");
	} else {
		const line = `${variable}=${quote(value)}`;
		next = pattern.test(existing)
			? existing.replace(pattern, line)
			: `${existing || "# API keys, written by Bottega: the desktop and the command line read the same file.\n"}${existing && !existing.endsWith("\n") ? "\n" : ""}${line}\n`;
	}
	writeFileSync(file, next, { mode: 0o600 });
	ownerOnly(file);
	if (value === null) delete process.env[variable];
	else process.env[variable] = value;
}

/* ── the apps' own settings ──────────────────────────────────────────────── */

type AppValues = Record<string, unknown>;

/** Every app's settings as written. A missing or mangled file reads as none. */
function readApps(): Record<string, AppValues> {
	const file = appsFile();
	if (!existsSync(file)) return {};
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const apps: Record<string, AppValues> = {};
		for (const [app, values] of Object.entries(parsed)) {
			if (values && typeof values === "object" && !Array.isArray(values)) apps[app] = values as AppValues;
		}
		return apps;
	} catch {
		return {};
	}
}

/** Keep one app's settings, leaving every other app's as they are. An empty object drops the app's entry. */
function writeApps(app: string, values: AppValues): void {
	const file = appsFile();
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	const apps = readApps();
	if (Object.keys(values).length) apps[app] = values;
	else delete apps[app];
	// The same mode as the key file: nothing here should be a secret, but an
	// endpoint on somebody's network is theirs to keep quiet about.
	writeFileSync(file, `${JSON.stringify(apps, null, "\t")}\n`, { mode: 0o600 });
	ownerOnly(file);
}

/** The machine's settings and secrets, as a store whose sessions live under `root`. */
function storeAt(root: string): Store {
	return {
		...envStore(root),
		// What apps keep beyond a session is the machine's, wherever this host keeps its sessions.
		...(root === bottegaHome() ? {} : { shared: bottegaHome() }),
		config: (app) => readApps()[app] ?? {},
		setConfig: (app, values) => writeApps(app, values),
		setSecret: (id, value) => writeKeyVar(keyVar(id), value === undefined || value === "" ? null : value),
	};
}

let store: Store | undefined;

/**
 * The store every bottega workspace lives in. Loads the keys the first time it is
 * asked for. Secrets are answered from the environment — the key file has been
 * loaded into it, and a variable the shell exported wins — and written back to
 * the file; an app's other settings are read from and written to `apps.json`.
 */
export function bottegaStore(): Store {
	if (!store) {
		loadKeys();
		store = storeAt(bottegaHome());
	}
	return store;
}

/**
 * The same store for a host that lives inside another program: the person's
 * app settings and the apps' secrets are the machine's, its sessions are kept
 * where that program keeps its own, and only the apps' keys are loaded — never
 * a provider's, which is the other program's business.
 */
export function hostStore(sessions: string): Store {
	loadKeys((name) => name.startsWith(KEY_PREFIX));
	return storeAt(sessions);
}
