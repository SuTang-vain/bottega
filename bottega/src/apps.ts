/** The apps bottega knows: the ones it ships, and the packages installed on this machine.
 *
 * Shipped: the standard set, and the apps over services and programs — each
 * a package in `apps/`, registered here once for every runtime that is
 * bottega's. Installed: a package under `~/.bottega/apps/`, which `@bottega/install`
 * fetches, keeps and loads — a program with verbs, an MCP server, or a module
 * — for every runtime on the machine, not bottega alone. What is bottega's own is
 * what needs a person: asking before a package is put in place, and a
 * remote server's sign-in, once, in the browser.
 */

import { browser } from "@bottega/app-browser/index.ts";
import { discord } from "@bottega/app-discord/index.ts";
import { problem } from "@bottega/app-problem/index.ts";
import { slack } from "@bottega/app-slack/index.ts";
import { installShippedPackages, installStandardApps, shippedPackages } from "@bottega/apps/index.ts";
import { type AppDef, getApp, hasApp, registerApps, resolveConfig } from "@bottega/core/app.ts";
import type { Store } from "@bottega/core/store.ts";
import { WorkspaceError } from "@bottega/core/workspace.ts";
import {
	type AddOptions,
	add,
	type Installed,
	installed,
	loadPackage,
	type Manifest,
	registerInstalled,
} from "@bottega/install/index.ts";
import { authorize, type McpSpec, signOut } from "@bottega/mcp/index.ts";

/**
 * The apps bottega ships beside the standard set that are code. The rest of
 * what ships — git, GitHub, Linear, Notion, Jira, Calendar, Gmail — is one
 * manifest each, `apps/<name>/agent-app.json`, and loads as a package does.
 */
export const BUNDLED_APPS: AppDef[] = [slack, discord, browser, problem];

/** A manifest that talks to a remote server: the kind that signs in rather than takes a key. */
function isRemote(manifest: Manifest): manifest is McpSpec & { server: { url: string } } {
	return "server" in manifest && "url" in manifest.server;
}

/**
 * Register everything: the standard set, the bundled apps, the shipped
 * manifests, then the installed packages. A package that does not load is
 * said and skipped. Idempotent.
 */
export async function installApps(): Promise<void> {
	installStandardApps();
	registerApps(...BUNDLED_APPS);
	for (const { name, error } of [...(await installShippedPackages()), ...(await registerInstalled())]) {
		if (error) console.error(`skipping app ${name}: ${error}`);
	}
}

/** Install a package from a source, and register it now. A name bottega ships is not the person's to take. */
export async function addApp(source: string, options: AddOptions = {}): Promise<Installed | undefined> {
	const mine = new Set(installed(options.home).map((entry) => entry.name));
	const entry = await add(source, {
		...options,
		confirm: async (plan) => {
			const name = plan.manifest.name;
			if (hasApp(name) && !mine.has(name))
				throw new WorkspaceError(`'${name}' is one of bottega's own apps; install yours as another: --as <name>`);
			return options.confirm ? options.confirm(plan) : true;
		},
	});
	if (entry) registerApps(await loadPackage(entry.dir, entry.manifest));
	return entry;
}

/** The manifest a remote app runs on, installed or shipped. */
function remoteSpec(name: string): McpSpec & { server: { url: string } } {
	const spec = [...installed(), ...shippedPackages()].find((entry) => entry.name === name)?.manifest;
	if (!spec) throw new WorkspaceError(`no app named '${name}'`);
	if (!isRemote(spec)) throw new WorkspaceError(`${name} runs on this machine and has no sign-in`);
	return spec;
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

/** The apps over a remote MCP server — shipped or installed — which sign in rather than take a key. */
export function remoteApps(): string[] {
	const names = [...shippedPackages(), ...installed()]
		.filter((entry) => isRemote(entry.manifest))
		.map((entry) => entry.name);
	return [...new Set(names)];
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
