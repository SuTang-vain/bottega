/** Environment loading: nearest `.env` plus a few legacy key aliases.
 *
 * pi resolves API keys from the environment itself (`ANTHROPIC_API_KEY`,
 * `XIAOMI_API_KEY`, ...), so this only has to make sure the process environment
 * is populated before any provider is touched.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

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
	// directory has no reason to hold anyone's API key. `~/.blit/.env` is the one
	// place a key can live that every project can see; the old name is still read,
	// because a rename should not log anybody out.
	if (!found) {
		for (const dir of [".blit", ".viewport"]) {
			const home = process.env.HOME ? join(process.env.HOME, dir, ".env") : "";
			if (home && existsSync(home)) {
				found = home;
				break;
			}
		}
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
 * The environment variable a custom provider's key is kept in.
 *
 * Derived rather than chosen, so that nothing has to remember a second name, and
 * prefixed so it cannot collide with a variable pi already means something by.
 */
export function keyVar(id: string): string {
	return `BLIT_KEY_${id.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
}
