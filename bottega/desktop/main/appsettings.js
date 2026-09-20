/** An app's settings, as the page asks for and writes them.
 *
 * An app declares what it needs as a schema — a token marked secret, an
 * endpoint with a default, a region from a list — and core resolves the values
 * from the environment, the store and the defaults (`resolveConfig`). This
 * module is the desktop's side of that: it describes every app that declares
 * anything, so the page can draw a form from the declaration rather than from
 * a form somebody wrote for Slack; it checks what comes back against the same
 * declaration; and it puts each value where it belongs — a secret in the key
 * file, everything else in `apps.json`. Nothing here knows Slack exists.
 *
 * The page is told whether a secret is set, never the secret. It has no use
 * for one — every request is made in this process — and what does not cross
 * the bridge cannot leak through the page.
 */

import { getApp, knownApps, missingConfig, resolveConfig, secretId } from "@bottega/core/app.ts";
import { bottegaStore } from "@bottega/host/store.ts";

/**
 * @typedef {{ type?: string; title?: string; description?: string; default?: unknown; enum?: unknown[]; secret?: boolean }} Field
 * @typedef {{ properties?: Record<string, Field>; required?: string[] }} Shape
 */

/** The declaration as plain JSON: a TypeBox schema carries symbols the bridge cannot send. */
function shapeOf(app) {
	return /** @type {Shape} */ (JSON.parse(JSON.stringify(app.config ?? {})));
}

/** An app's name for a person, the way the catalog spells it. */
function labelOf(name, app) {
	return app.label ?? name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * Every app that declares settings: its declaration, what is set, what is
 * still missing. A secret comes back as `{ set }` and nothing more.
 */
export function appSettings() {
	const store = bottegaStore();
	return knownApps()
		.map((name) => ({ name, app: getApp(name) }))
		.filter(({ app }) => app.config)
		.map(({ name, app }) => {
			const shape = shapeOf(app);
			const resolved = resolveConfig(store, app);
			/** @type {Record<string, unknown>} */
			const values = {};
			for (const [field, spec] of Object.entries(shape.properties ?? {})) {
				if (spec.secret) values[field] = { set: resolved[field] !== undefined && resolved[field] !== "" };
				else if (resolved[field] !== undefined) values[field] = resolved[field];
			}
			return {
				app: name,
				label: labelOf(name, app),
				about: app.about ?? app.summary,
				schema: shape,
				values,
				missing: missingConfig(store, app),
				verifiable: typeof app.verify === "function",
			};
		});
}

/**
 * A value as the form sent it, checked against its declaration. A blank
 * string is "nothing": for a secret, keep what is stored; for anything else,
 * fall back to the default. `null` forgets a stored value either way.
 * @param {string} name
 * @param {Field} spec
 * @param {unknown} raw
 * @returns {unknown} the value to keep, `null` to forget, `undefined` to leave alone
 */
function accept(name, spec, raw) {
	if (raw === null) return null;
	if (raw === undefined) return undefined;
	const text = typeof raw === "string" ? raw.trim() : raw;
	if (text === "") return spec.secret ? undefined : null;
	const label = spec.title ?? name;
	if (spec.enum) {
		const choice = spec.enum.find((option) => option === text || String(option) === String(text));
		if (choice === undefined) throw new Error(`${label} must be one of ${spec.enum.map(String).join(", ")}`);
		return choice;
	}
	switch (spec.type) {
		case "number":
		case "integer": {
			const value = typeof text === "number" ? text : Number(text);
			if (!Number.isFinite(value)) throw new Error(`${label} must be a number`);
			if (spec.type === "integer" && !Number.isInteger(value)) throw new Error(`${label} must be a whole number`);
			return value;
		}
		case "boolean":
			if (typeof text === "boolean") return text;
			if (text === "true" || text === "false") return text === "true";
			throw new Error(`${label} must be on or off`);
		default:
			if (typeof text !== "string") throw new Error(`${label} must be text`);
			// A pasted secret with a newline in it is a paste that went wrong, and
			// it would be written as a line the key file cannot read back.
			if (spec.secret && /[\r\n]/.test(text)) throw new Error(`${label} has a line break in it`);
			return text;
	}
}

/**
 * The form's values, each checked against the app's declaration, split by
 * where they go. Unknown fields are refused: the page draws from the same
 * declaration, so one it does not know is a bug and not a preference.
 * @param {string} name
 * @param {Record<string, unknown>} values
 */
function check(name, values) {
	const app = getApp(name);
	if (!app.config) throw new Error(`${labelOf(name, app)} has no settings`);
	const shape = shapeOf(app);
	/** @type {Record<string, unknown>} */
	const secrets = {};
	/** @type {Record<string, unknown>} */
	const plain = {};
	for (const [field, raw] of Object.entries(values ?? {})) {
		const spec = shape.properties?.[field];
		if (!spec) throw new Error(`${labelOf(name, app)} has no setting '${field}'`);
		const value = accept(field, spec, raw);
		if (value === undefined) continue;
		(spec.secret ? secrets : plain)[field] = value;
	}
	return { app, shape, secrets, plain };
}

/**
 * Keep an app's settings: each secret into the key file under its own
 * variable, the rest into `apps.json`. Both land in this process too — the key
 * file's writer exports what it writes, and the store reads its file on every
 * hook — so a chat already running sees them on its next turn.
 * @param {string} name
 * @param {Record<string, unknown>} values
 */
export function setAppSettings(name, values) {
	const store = bottegaStore();
	const { shape, secrets, plain } = check(name, values);
	if (!store.setSecret || !store.setConfig) throw new Error("this store cannot be written to");
	for (const [field, value] of Object.entries(secrets)) {
		store.setSecret(secretId(name, field), value === null ? undefined : String(value));
	}
	if (Object.keys(plain).length) {
		const kept = { ...store.config(name) };
		for (const [field, value] of Object.entries(plain)) {
			// The default is not a preference: kept as one, it would outlive a
			// change to the app's declaration.
			if (value === null || value === shape.properties?.[field]?.default) delete kept[field];
			else kept[field] = value;
		}
		store.setConfig(name, kept);
	}
	return appSettings();
}

/**
 * Ask the app whether a candidate would work — who a token belongs to, whether
 * an endpoint answers — before it is kept. The candidate is laid over what is
 * resolved now, so a secret left blank on the form is the stored one.
 * @param {string} name
 * @param {Record<string, unknown>} values
 * @returns {Promise<string>} one line saying what was found
 */
export async function verifyAppSettings(name, values) {
	const { app, secrets, plain } = check(name, values);
	if (!app.verify) throw new Error(`${labelOf(name, app)} has nothing to check`);
	const merged = { ...resolveConfig(bottegaStore(), app) };
	for (const [field, value] of Object.entries({ ...plain, ...secrets })) {
		if (value === null) delete merged[field];
		else merged[field] = value;
	}
	return String(await app.verify(merged));
}
