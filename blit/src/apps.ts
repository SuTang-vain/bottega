/** The apps blit knows: the ones it ships, and the packages installed on this machine.
 *
 * Shipped: the standard set, and the apps over services and programs — each
 * a package in `apps/`, registered here once for every runtime that is
 * blit's. Installed: a package under `~/.umwelt/apps/`, which `@umwelt/install`
 * fetches, keeps and loads — a program with verbs, an MCP server, or a module
 * — for every runtime on the machine, not blit alone. What is blit's own is
 * what needs a person: asking before a package is put in place, and a
 * remote server's sign-in, once, in the browser.
 */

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
import { type AppDef, getApp, hasApp, registerApps, resolveConfig } from "@umwelt/core/app.ts";
import type { Store } from "@umwelt/core/store.ts";
import { WorkspaceError } from "@umwelt/core/workspace.ts";
import {
	type AddOptions,
	add,
	type Installed,
	installed,
	loadPackage,
	type Manifest,
	readManifest,
	registerInstalled,
} from "@umwelt/install/index.ts";
import { authorize, type McpSpec, signOut } from "@umwelt/mcp/index.ts";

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

/** The shipped apps that are a remote server, by name: each is a package, and its manifest says where it signs in. */
const BUNDLED_REMOTE = ["linear", "notion", "jira", "calendar", "gmail"];

function bundledManifest(name: string): Manifest | undefined {
	if (!BUNDLED_REMOTE.includes(name)) return undefined;
	return readManifest(fileURLToPath(import.meta.resolve(`@umwelt/app-${name}/app.json`)));
}

/**
 * Register everything: the standard set, the bundled apps, then the installed
 * packages — which may replace a bundled app of the same name, so a person
 * can carry their own `git`. A package that does not load is said and
 * skipped. Idempotent.
 */
export async function installApps(): Promise<void> {
	installStandardApps();
	registerApps(...BUNDLED_APPS);
	for (const { name, error } of await registerInstalled()) {
		if (error) console.error(`skipping app ${name}: ${error}`);
	}
}

/** Install a package from a source, and register it now. A name blit ships is not the person's to take. */
export async function addApp(source: string, options: AddOptions = {}): Promise<Installed | undefined> {
	const mine = new Set(installed(options.home).map((entry) => entry.name));
	const entry = await add(source, {
		...options,
		confirm: async (plan) => {
			const name = plan.manifest.name;
			if (hasApp(name) && !mine.has(name))
				throw new WorkspaceError(`'${name}' is one of blit's own apps; install yours as another: --as <name>`);
			return options.confirm ? options.confirm(plan) : true;
		},
	});
	if (entry) registerApps(await loadPackage(entry.dir, entry.manifest));
	return entry;
}

/** The manifest a remote app runs on, installed or bundled. */
function remoteSpec(name: string): McpSpec & { server: { url: string } } {
	const spec = installed().find((entry) => entry.name === name)?.manifest ?? bundledManifest(name);
	if (!spec) throw new WorkspaceError(`no app named '${name}'`);
	if (!("server" in spec) || !("url" in spec.server))
		throw new WorkspaceError(`${name} runs on this machine and has no sign-in`);
	return spec as McpSpec & { server: { url: string } };
}

/**
 * Authorize a remote MCP app — installed or bundled — in the person's
 * browser, and keep its tokens in the store. One line on what was reached.
 */
export async function authApp(name: string, store: Store, openUrl: (url: string) => void): Promise<string> {
	const spec = remoteSpec(name);
	if (!hasApp(name)) registerApps(await loadPackage("", spec));
	return authorize(spec, store, resolveConfig(store, getApp(name)), openUrl);
}

/** Sign out of a remote app: its tokens are forgotten, and it asks again next time. */
export async function signOutApp(name: string, store: Store): Promise<string> {
	await signOut(remoteSpec(name), store);
	return `${name}: signed out`;
}

/** The apps over a remote MCP server — bundled or installed — which sign in rather than take a key. */
export function remoteApps(): string[] {
	const mine = installed()
		.filter((entry) => "server" in entry.manifest && "url" in entry.manifest.server)
		.map((entry) => entry.name);
	return [...new Set([...BUNDLED_REMOTE, ...mine])];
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
