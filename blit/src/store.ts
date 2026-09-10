/** blit's store: `~/.blit`, holding its sessions, its key file and its settings.
 *
 * Core owns no directory; a runtime hands every workspace a `Store`. This is
 * blit's. `BLIT_HOME` moves it, for the two callers that must not write into
 * a person's home: the test suite, which would otherwise leave a project
 * directory behind for every temporary workspace it makes, and a container,
 * whose home is not where its results are collected from.
 *
 * Secrets live in `.env` beside the sessions — provider keys under the names
 * the provider layer reads, everything else under `UMWELT_KEY_<ID>` — and are
 * loaded into the environment once, at startup. A variable already exported in
 * the shell wins over the file, so an operator can override a stored key
 * without editing it. An app's other settings — an endpoint, a region, a flag
 * — are not secrets and go to `apps.json` beside it, one object per app.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { envStore, keyVar, type Store } from "@umwelt/core/store.ts";

export function blitHome(): string {
	return process.env.BLIT_HOME ?? join(homedir(), ".blit");
}

/** Where the secrets are. blit's command line and its desktop read the same file. */
export function keysFile(): string {
	return join(blitHome(), ".env");
}

/** Where an app's settings that are not secrets are: `{ [app]: { [field]: value } }`. */
export function appsFile(): string {
	return join(blitHome(), "apps.json");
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

/** Load the key file into the environment. What the shell already exported stays. */
export function loadKeys(): void {
	const file = keysFile();
	if (!existsSync(file)) return;
	for (const [key, value] of Object.entries(parseDotenv(readFileSync(file, "utf8")))) {
		process.env[key] ??= value;
	}
	// Until 0.2.0: a token kept per Slack workspace (`UMWELT_KEY_SLACK_<TEAM>`) is the one Slack token now.
	const old = Object.entries(process.env).find(([name, value]) => name.startsWith("UMWELT_KEY_SLACK_") && value)?.[1];
	if (!process.env.UMWELT_KEY_SLACK_TOKEN && old) process.env.UMWELT_KEY_SLACK_TOKEN = old;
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
			: `${existing || "# API keys, written by Blit. blit reads this file too.\n"}${existing && !existing.endsWith("\n") ? "\n" : ""}${line}\n`;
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

let store: Store | undefined;

/**
 * The store every blit workspace lives in. Loads the keys the first time it is
 * asked for. Secrets are answered from the environment — the key file has been
 * loaded into it, and a variable the shell exported wins — and written back to
 * the file; an app's other settings are read from and written to `apps.json`.
 */
export function blitStore(): Store {
	if (!store) {
		loadKeys();
		store = {
			...envStore(blitHome()),
			config: (app) => readApps()[app] ?? {},
			setConfig: (app, values) => writeApps(app, values),
			setSecret: (id, value) => writeKeyVar(keyVar(id), value === undefined || value === "" ? null : value),
		};
	}
	return store;
}
