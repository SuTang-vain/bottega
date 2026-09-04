/** Environment loading: nearest `.env` plus a few legacy key aliases.
 *
 * pi resolves API keys from the environment itself (`ANTHROPIC_API_KEY`,
 * `XIAOMI_API_KEY`, ...), so this only has to make sure the process environment
 * is populated before any provider is touched.
 */

import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

/**
 * Where the world keeps what outlives a process: sessions, keys, provider
 * definitions. Under the home, keyed by project, the way pi and Claude Code
 * keep theirs — nothing to add to a `.gitignore`, nothing to leak in a commit.
 *
 * The directory is `~/.umwelt`. It used to be `~/.blit`, and a machine that
 * already has one of those and not the other keeps using it: a store is a
 * person's sessions and keys, and a rename must not lose either. `UMWELT_HOME`
 * (or the older `BLIT_HOME`) moves the whole thing, which is how every test
 * gets a home of its own.
 */
export const STORE_DIRNAME = ".umwelt";
const LEGACY_STORE_DIRNAME = ".blit";

export function storeHome(): string {
	return process.env.UMWELT_HOME ?? process.env.BLIT_HOME ?? process.env.HOME ?? tmpdir();
}

export function storeDir(): string {
	const home = storeHome();
	const current = join(home, STORE_DIRNAME);
	const legacy = join(home, LEGACY_STORE_DIRNAME);
	return !existsSync(current) && existsSync(legacy) ? legacy : current;
}

/**
 * Older env var names this repo still has lying around.
 *
 * pi knows each provider's canonical variable, but `findEnvKeys` is internal —
 * not re-exported from the package root and not in its exports map — so this
 * stays a local table rather than reaching into an unpublished module.
 */
const ALIASES: Record<string, string[]> = {
	XIAOMI_API_KEY: ["MIMO_API_KEY"],
	GEMINI_API_KEY: ["GOOGLE_API_KEY"],
};

/** Parse `.env` contents. Deliberately small: `KEY=value`, `#` comments, optional quotes. */
function parseDotenv(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const eq = line.indexOf("=");
		if (eq < 0) continue;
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

/** Load the nearest `.env`, walking up from `start`. Existing env vars win. */
export function loadEnv(start: string = process.cwd()): string | undefined {
	let dir = resolve(start);
	let found: string | undefined;
	for (;;) {
		const candidate = join(dir, ".env");
		if (existsSync(candidate)) {
			found = candidate;
			break;
		}
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	// A coding agent is run from whatever directory the work is in, and that
	// directory has no reason to hold anyone's API key. The store's `.env` is the
	// one place a key can live that every project can see.
	if (!found) {
		const home = join(storeDir(), ".env");
		if (existsSync(home)) found = home;
	}
	if (found) {
		for (const [key, value] of Object.entries(parseDotenv(readFileSync(found, "utf8")))) {
			process.env[key] ??= value;
		}
	}
	for (const [canonical, legacy] of Object.entries(ALIASES)) {
		if (process.env[canonical]) continue;
		const hit = legacy.find((name) => process.env[name]);
		if (hit) process.env[canonical] = process.env[hit];
	}
	return found;
}

/**
 * The environment variable a custom provider's or an account's key is kept in.
 *
 * Derived rather than chosen, so that nothing has to remember a second name, and
 * prefixed so it cannot collide with a variable pi already means something by.
 * `keyVar` is the name to write and to tell a person; `keyOf` reads it, and the
 * older `BLIT_KEY_` spelling behind it, so a key file written before the rename
 * still opens the door.
 */
export const KEY_PREFIX = "UMWELT_KEY_";
const LEGACY_KEY_PREFIX = "BLIT_KEY_";

function keySuffix(id: string): string {
	return id.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
}

export function keyVar(id: string): string {
	return `${KEY_PREFIX}${keySuffix(id)}`;
}

export function legacyKeyVar(id: string): string {
	return `${LEGACY_KEY_PREFIX}${keySuffix(id)}`;
}

export function keyOf(id: string): string | undefined {
	return process.env[keyVar(id)] || process.env[legacyKeyVar(id)] || undefined;
}

/** Ids whose key is set, by either spelling, for a prefix such as `slack-`. */
export function keyedIds(prefix: string): string[] {
	const ids = new Set<string>();
	for (const head of [keyVar(prefix), legacyKeyVar(prefix)]) {
		for (const name of Object.keys(process.env)) {
			if (name.startsWith(head) && process.env[name]) ids.add(name.slice(head.length).toLowerCase().replace(/_/g, "-"));
		}
	}
	return [...ids].sort();
}
