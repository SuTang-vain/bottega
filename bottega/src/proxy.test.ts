import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { envProxy, routeThroughEnvProxy } from "./proxy.ts";

describe("reaching a model through the machine's proxy", () => {
	test("the environment's https proxy wins, then http, either spelling", () => {
		assert.equal(envProxy({}), undefined);
		assert.equal(envProxy({ http_proxy: "http://127.0.0.1:7890" }), "http://127.0.0.1:7890");
		assert.equal(
			envProxy({ http_proxy: "http://127.0.0.1:7890", HTTPS_PROXY: "http://proxy:3128" }),
			"http://proxy:3128",
		);
	});

	test("with nothing named, nothing changes", () => {
		assert.equal(routeThroughEnvProxy({}), undefined);
	});
});
