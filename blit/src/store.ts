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
 * without editing it.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { envStore, type Store } from "@umwelt/core/store.ts";

export function blitHome(): string {
	return process.env.BLIT_HOME ?? join(homedir(), ".blit");
}

/** Where the secrets are. blit's command line and its desktop read the same file. */
export function keysFile(): string {
	return join(blitHome(), ".env");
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
}

let store: Store | undefined;

/** The store every blit workspace lives in. Loads the keys the first time it is asked for. */
export function blitStore(): Store {
	if (!store) {
		loadKeys();
		store = envStore(blitHome());
	}
	return store;
}
