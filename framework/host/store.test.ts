import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { type AppDef, ctxOf, registerApps, resolveConfig, Type } from "@bottega/core/app.ts";
import { Workspace } from "@bottega/core/workspace.ts";
import { hostStore } from "./store.ts";

const root = mkdtempSync(join(tmpdir(), "bottega-host-"));
after(() => rmSync(root, { recursive: true, force: true }));

test("a host inside another program has the machine's app settings, its own sessions, and none of the providers' keys", () => {
	const home = join(root, "home");
	const sessions = join(root, "other-program", "bottega");
	mkdirSync(home, { recursive: true });
	writeFileSync(join(home, ".env"), "OPENROUTER_API_KEY=sk-provider\nBOTTEGA_KEY_HUB_TOKEN=app-secret\n");
	writeFileSync(join(home, "apps.json"), JSON.stringify({ hub: { host: "hub.example" } }));
	const hub: AppDef = {
		name: "hub",
		summary: "a service",
		defaults: { budget: 100, anchor: "top" },
		config: Type.Object({
			token: Type.String({ title: "Token", description: "The key.", secret: true }),
			host: Type.String({ title: "Host", description: "Where." }),
		}),
		verbs: [],
		act: () => "",
		open() {},
		status: () => "",
	};
	registerApps(hub);

	const saved = { home: process.env.BOTTEGA_HOME, provider: process.env.OPENROUTER_API_KEY };
	process.env.BOTTEGA_HOME = home;
	delete process.env.OPENROUTER_API_KEY;
	try {
		const store = hostStore(sessions);
		// What the person told the app in another front end is what it has here.
		assert.deepEqual(resolveConfig(store, hub), { token: "app-secret", host: "hub.example" });
		// The other program's model is its own business: the provider's key stays in the file.
		assert.equal(process.env.OPENROUTER_API_KEY, undefined);
		// Sessions are kept where that program keeps its own; what apps keep for a project is the machine's.
		const ws = Workspace.create(
			store,
			"s1",
			{ provider: "faux", model: "faux", workdir: root, apps: [], order: "stable" },
			root,
		);
		assert.ok(ws.root.startsWith(sessions));
		assert.ok(ctxOf(ws, "agent", hub).dataDir("project").startsWith(home));
	} finally {
		delete process.env.BOTTEGA_KEY_HUB_TOKEN;
		if (saved.home === undefined) delete process.env.BOTTEGA_HOME;
		else process.env.BOTTEGA_HOME = saved.home;
		if (saved.provider !== undefined) process.env.OPENROUTER_API_KEY = saved.provider;
	}
});
