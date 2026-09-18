/** The apps blit knows: the ones it ships, and the ones installed on this machine.
 *
 * Shipped: the standard set, and the apps over services and programs — each
 * a package in `apps/`, registered here once for every runtime that is
 * blit's. Installed: a manifest under `~/.blit/apps/`, one JSON file per
 * app, read at start and registered the same way. A manifest is of one of
 * two kinds — a program with verbs, for `@umwelt/cli`, or an MCP server,
 * for `@umwelt/mcp` — so an app for a command line on this machine or for
 * a service is a file, not a package; `blit app add` is how it arrives, and
 * a remote server signs in once with `blit app auth` or the desktop's
 * Settings › Apps.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { browser } from "@umwelt/app-browser/index.ts";
import { calendar } from "@umwelt/app-calendar/index.ts";
import { discord } from "@umwelt/app-discord/index.ts";
import { git } from "@umwelt/app-git/index.ts";
import { github } from "@umwelt/app-github/index.ts";
import { gmail } from "@umwelt/app-gmail/index.ts";
import { jira } from "@umwelt/app-jira/index.ts";
import { linear } from "@umwelt/app-linear/index.ts";
import { notion } from "@umwelt/app-notion/index.ts";
import { problem } from "@umwelt/app-problem/index.ts";
import { slack } from "@umwelt/app-slack/index.ts";
import { installStandardApps } from "@umwelt/apps/index.ts";
import { type CliSpec, cliApp, isCliSpec } from "@umwelt/cli/index.ts";
import { type AppDef, getApp, hasApp, registerApps, resolveConfig } from "@umwelt/core/app.ts";
import type { Store } from "@umwelt/core/store.ts";
import { WorkspaceError } from "@umwelt/core/workspace.ts";
import { authorize, isMcpSpec, type McpSpec, mcpApp, signOut } from "@umwelt/mcp/index.ts";
import { blitHome } from "./store.ts";

/** The apps over services and programs that blit ships beside the standard set. */
export const BUNDLED_APPS: AppDef[] = [
	slack,
	discord,
	git,
	github,
	browser,
	linear,
	notion,
	jira,
	calendar,
	gmail,
	problem,
];

/** The manifests blit ships, by app name, so `blit app auth` knows a bundled server too. */
const BUNDLED_MANIFESTS: Record<string, string> = {
	linear: "@umwelt/app-linear/linear.json",
	notion: "@umwelt/app-notion/notion.json",
	jira: "@umwelt/app-jira/jira.json",
	calendar: "@umwelt/app-calendar/calendar.json",
	gmail: "@umwelt/app-gmail/gmail.json",
};

/** Where installed manifests live. */
export function appsDir(): string {
	return join(blitHome(), "apps");
}

/** A manifest is one of two kinds: a program with verbs (`@umwelt/cli`), or an MCP server (`@umwelt/mcp`). */
export type Manifest = CliSpec | McpSpec;

/** A manifest file, read and checked. */
export function readManifest(path: string): Manifest {
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		throw new WorkspaceError(`${path} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (isCliSpec(parsed) || isMcpSpec(parsed)) return parsed;
	throw new WorkspaceError(
		`${path} is not an app manifest: it needs name and summary, then either command and verbs, or server`,
	);
}

/** The app a manifest describes. */
export function appOf(spec: Manifest): AppDef {
	return ("server" in spec ? mcpApp(spec) : cliApp(spec)) as AppDef;
}

/** The manifests installed on this machine, by app name. */
export function installedManifests(): { name: string; path: string; spec: Manifest }[] {
	const dir = appsDir();
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((entry) => entry.endsWith(".json"))
		.sort()
		.map((entry) => {
			const path = join(dir, entry);
			const spec = readManifest(path);
			return { name: spec.name, path, spec };
		});
}

/**
 * Register everything: the standard set, the bundled apps, then the installed
 * manifests — which may replace a bundled app of the same name, so a person
 * can carry their own `git.json`. Idempotent.
 */
export function installApps(): void {
	installStandardApps();
	registerApps(...BUNDLED_APPS);
	for (const { spec, path } of installedManifests()) {
		try {
			registerApps(appOf(spec));
		} catch (error) {
			console.error(`skipping ${path}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
}

/** Install a manifest: copied under the apps directory as `<name>.json`, and registered now. */
export function addApp(from: string): { name: string; path: string } {
	const source = resolve(from);
	const spec = readManifest(source);
	if (hasApp(spec.name) && !installedManifests().some((entry) => entry.name === spec.name)) {
		throw new WorkspaceError(`an app named '${spec.name}' ships with blit; give yours another name`);
	}
	mkdirSync(appsDir(), { recursive: true });
	const path = join(appsDir(), `${spec.name}.json`);
	if (resolve(source) !== path) copyFileSync(source, path);
	registerApps(appOf(spec));
	return { name: spec.name, path };
}

/**
 * Authorize a remote MCP app — installed or bundled — in the person's
 * browser, and keep its tokens in the store. One line on what was reached.
 */
export async function authApp(name: string, store: Store, openUrl: (url: string) => void): Promise<string> {
	const spec = remoteSpec(name);
	if (!hasApp(name)) registerApps(appOf(spec));
	return authorize(spec, store, resolveConfig(store, getApp(name)), openUrl);
}

/** The manifest a remote app runs on, installed or bundled. */
function remoteSpec(name: string): McpSpec {
	const installed = installedManifests().find((entry) => entry.name === name)?.spec;
	const bundled = BUNDLED_MANIFESTS[name];
	const spec = installed ?? (bundled ? readManifest(fileURLToPath(import.meta.resolve(bundled))) : undefined);
	if (!spec) throw new WorkspaceError(`no app named '${name}'`);
	if (!("server" in spec) || !("url" in spec.server))
		throw new WorkspaceError(`${name} runs on this machine and has no sign-in`);
	return spec;
}

/** Sign out of a remote app: its tokens are forgotten, and it asks again next time. */
export async function signOutApp(name: string, store: Store): Promise<string> {
	await signOut(remoteSpec(name), store);
	return `${name}: signed out`;
}

/** The apps over a remote MCP server — bundled or installed — which sign in rather than take a key. */
export function remoteApps(): string[] {
	const installed = installedManifests()
		.filter((entry) => "server" in entry.spec && "url" in entry.spec.server)
		.map((entry) => entry.name);
	return [...new Set([...Object.keys(BUNDLED_MANIFESTS), ...installed])];
}

/** Whether a remote app has been signed in on this machine: the store holds its tokens. */
export function signedIn(name: string, store: Store): boolean {
	const raw = store.secret(`mcp-${name}-oauth`);
	if (!raw) return false;
	try {
		return Boolean((JSON.parse(Buffer.from(raw, "base64").toString()) as { tokens?: unknown }).tokens);
	} catch {
		return false;
	}
}

/** Remove an installed manifest. The app stays registered in this process until it exits. */
export function removeApp(name: string): string {
	const entry = installedManifests().find((candidate) => candidate.name === name);
	if (!entry) throw new WorkspaceError(`no installed app named '${name}'`);
	rmSync(entry.path);
	return entry.path;
}
