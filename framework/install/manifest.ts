/** agent-app.json — what a package says about itself, readable without running any of it.
 *
 * A package is a directory with `agent-app.json` at its root, and the manifest is
 * of one of three kinds, told apart by the one key that says how the app
 * runs:
 *
 *   `cli` + `verbs`   a command-line program on this machine   (`@bottega/cli`)
 *   `mcp`             an MCP server, here or remote            (`@bottega/mcp`)
 *   `module`          code whose default export is the app
 *
 * The key is the kind, and its value says how the thing is reached: a program
 * and its environment, an `mcpServers` entry, a file.
 *
 * The first two are the whole app: nothing of the package is executed to
 * install, list or describe one, and what it can reach follows from the
 * manifest — the one program it runs, the one server it talks to. A module is
 * code with the person's own reach, and the manifest can only say so.
 *
 * The rest is what every kind shares: `name`, the word the agent types and
 * the directory it installs under; `version`, which is what `update`
 * compares; and who wrote it and where it lives, for a person deciding.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type CliSpec, isCliSpec } from "@bottega/cli/index.ts";
import { isMcpSpec, type McpSpec } from "@bottega/mcp/index.ts";

/** What every manifest may carry beside what makes it an app. */
export interface PackageMeta {
	/** Semver. What `update` compares, and what an index lists. Absent, the commit it was fetched at stands in. */
	version?: string;
	author?: string;
	license?: string;
	homepage?: string;
}

/** A module app: the code is the app, and the manifest is what can be said of it without running it. */
export interface ModuleSpec {
	name: string;
	label?: string;
	about?: string;
	/** One line for the model's app catalog; the module's own `summary` is what a session uses. */
	summary: string;
	module: {
		/** The file, relative to the package, whose default export is the `AppDef`. */
		main: string;
	};
}

export type Manifest = (CliSpec | McpSpec | ModuleSpec) & PackageMeta;
export type Kind = "cli" | "mcp" | "module";

/** A kind as a person reads it: `linear 0.1.0 — an MCP app`. */
export const KIND_LABEL: Record<Kind, string> = { cli: "a CLI app", mcp: "an MCP app", module: "a module" };

export const MANIFEST = "agent-app.json";

export class InstallError extends Error {}

/** A name the text door can take as a word, and a file system as a directory. */
const NAME = /^[a-z][a-z0-9-]{0,39}$/;

export function isModuleSpec(value: unknown): value is ModuleSpec {
	const spec = value as Partial<ModuleSpec>;
	return (
		typeof spec === "object" &&
		spec !== null &&
		typeof spec.name === "string" &&
		typeof spec.summary === "string" &&
		typeof spec.module === "object" &&
		spec.module !== null &&
		typeof spec.module.main === "string"
	);
}

export function kindOf(manifest: Manifest): Kind {
	if ("module" in manifest) return "module";
	return "mcp" in manifest ? "mcp" : "cli";
}

/** A parsed manifest, checked: one kind, a usable name, nothing that escapes the package. */
export function checkManifest(parsed: unknown, where: string): Manifest {
	const keys = typeof parsed === "object" && parsed !== null ? Object.keys(parsed) : [];
	const ways = ["cli", "mcp", "module"].filter((key) => keys.includes(key));
	if (ways.length !== 1)
		throw new InstallError(
			`${where} is not an app manifest: it needs name and summary, then exactly one of cli (with verbs), mcp, or module`,
		);
	if (!isCliSpec(parsed) && !isMcpSpec(parsed) && !isModuleSpec(parsed))
		throw new InstallError(`${where}: name and summary are strings, and ${ways[0]} is not of the shape its kind takes`);
	if (!NAME.test(parsed.name))
		throw new InstallError(`${where}: the name '${parsed.name}' must be lower-case letters, digits and dashes`);
	if ("module" in parsed && (parsed.module.main.startsWith("/") || parsed.module.main.split(/[/\\]/).includes("..")))
		throw new InstallError(`${where}: module.main must be a file inside the package`);
	return parsed as Manifest;
}

/** The manifest of a package directory, or of a lone manifest file. */
export function readManifest(path: string): Manifest {
	const file = existsSync(path) && statSync(path).isDirectory() ? join(path, MANIFEST) : path;
	if (!existsSync(file)) throw new InstallError(`${path} has no ${MANIFEST}`);
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(file, "utf8"));
	} catch (error) {
		throw new InstallError(`${file} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
	}
	return checkManifest(parsed, file);
}

/**
 * What installing this lets it do, in the person's terms. Derived, not
 * declared: a manifest cannot ask for less than it uses or claim less than it
 * takes, because for two of the three kinds the manifest *is* what runs.
 */
export function reachOf(manifest: Manifest): string[] {
	const kind = kindOf(manifest);
	if (kind === "module")
		return [
			`runs ${(manifest as ModuleSpec).module.main} inside the runtime, with everything you can do on this machine`,
			"nothing confines it: install it only if you would run its code yourself",
		];
	if (kind === "cli") {
		const spec = manifest as CliSpec;
		const handed = Object.keys(spec.cli.env ?? {});
		return [
			`runs \`${spec.cli.command}\` on this machine, in the working directory, and nothing else`,
			...(handed.length ? [`hands it the settings you give, as ${handed.join(", ")} in its environment`] : []),
		];
	}
	const spec = manifest as McpSpec;
	if ("url" in spec.mcp) {
		const sent = Object.keys(spec.mcp.headers ?? {});
		const keyed = sent.some((name) => name.toLowerCase() === "authorization");
		return [
			`talks to ${new URL(spec.mcp.url).host} and runs nothing here`,
			...(sent.length
				? [`sends it the settings you give, as the ${sent.join(", ")} header${sent.length > 1 ? "s" : ""}`]
				: []),
			...(keyed ? [] : ["signs in through your browser; what it may do there is what you consent to there"]),
		];
	}
	return [
		`runs \`${[spec.mcp.command, ...(spec.mcp.args ?? [])].join(" ")}\` on this machine and talks to it`,
		"that program has your reach: install it only if you would run it yourself",
	];
}

/** Whether installing means trusting code: a module, or a server started here. */
export function runsCode(manifest: Manifest): boolean {
	const kind = kindOf(manifest);
	return kind === "module" || (kind === "mcp" && !("url" in (manifest as McpSpec).mcp));
}
