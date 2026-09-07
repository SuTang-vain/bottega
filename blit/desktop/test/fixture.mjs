/** A session with something in every window, without spending a penny.
 *
 * blit ships an offline `faux` provider: the apps run for real — real files,
 * real commands, real windows — and only the model's turns come from a queue.
 * So a scripted run produces a workspace that is true in every respect except
 * that nobody thought about it, which is exactly what a GUI needs to be
 * developed against.
 *
 *     node test/fixture.mjs [dir]      # prints: <workdir> <session id>
 */

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_APPS, installStandardApps } from "@umwelt/apps/index.ts";
import { bootstrapWorkspace } from "@umwelt/core/actions.ts";
import { personSays } from "@umwelt/core/roles.ts";
import { Workspace } from "@umwelt/core/workspace.ts";
import { step } from "../../src/loop.ts";
import { blitStore } from "../../src/store.ts";

installStandardApps();

const args = process.argv.slice(2);
const budgetAt = args.indexOf("--budget");
// A small screen is the interesting one: windows stand down to a line and drop
// out of the prompt entirely, which is the state this GUI exists to show.
const budget = budgetAt < 0 ? 4000 : Number(args[budgetAt + 1]);
const dir =
	args.find((arg) => !arg.startsWith("--") && arg !== String(budget)) ?? mkdtempSync(join(tmpdir(), "blit-demo-"));
mkdirSync(dir, { recursive: true });

writeFileSync(
	join(dir, "SPEC.md"),
	`# basket

A line total is the quantity **times** the unit price.

The basket total is the sum of its line totals, rounded to two decimal places.
Quantities are whole numbers; a quantity of zero means the line is not counted.
`,
);
writeFileSync(
	join(dir, "basket.py"),
	`"""A shopping basket, per SPEC.md."""

ITEMS = [
    ("apple", 3, 1.25),
    ("pear", 2, 0.80),
    ("fig", 0, 4.00),
]


def line_total(quantity, price):
    return quantity + price


def basket_total(items):
    return round(sum(line_total(q, p) for _, q, p in items), 2)


if __name__ == "__main__":
    for name, quantity, price in ITEMS:
        print(f"{name:8} {line_total(quantity, price):6.2f}")
    print(f"{'total':8} {basket_total(ITEMS):6.2f}")
`,
);
writeFileSync(
	join(dir, "test_basket.py"),
	`from basket import basket_total, line_total


def test_line_total():
    assert line_total(3, 1.25) == 3.75


def test_basket_total():
    assert basket_total([("apple", 3, 1.25), ("pear", 2, 0.80)]) == 5.35
`,
);

const ws = await bootstrapWorkspace(
	Workspace.newSessionId(),
	{
		provider: "faux",
		model: "faux",
		baseUrl: null,
		thinking: null,
		workdir: dir,
		apps: [...DEFAULT_APPS],
		order: "stable",
		retries: 0,
		contextBudget: 32_000,
		instructions: null,
	},
	{ store: blitStore(), budget, cwd: dir },
);
ws.data.interactive = true;

const TURNS = [
	{
		thinking: "Read the spec and the code before touching anything.",
		calls: [{ name: "ls", arguments: { path: "." } }],
	},
	{
		calls: [
			{ name: "read", arguments: { path: "SPEC.md" } },
			{ name: "read", arguments: { path: "basket.py" } },
		],
	},
	{
		thinking: "Every place a line total is computed has to agree with the spec.",
		calls: [{ name: "grep", arguments: { pattern: "line_total", path: "." } }],
	},
	{
		calls: [
			{
				name: "task_add",
				arguments: {
					project: "spec agreement",
					text: "line_total must multiply, not add",
					acceptance: "the checks in test_basket.py pass when run directly",
				},
			},
			{
				name: "note_add",
				arguments: { text: "SPEC says a line total is quantity × price", source: "SPEC.md" },
			},
			{ name: "task_update", arguments: { task: "t1", status: "doing" } },
		],
	},
	{
		thinking: "One character, but check the rounding rule holds afterwards too.",
		calls: [
			{
				name: "edit",
				arguments: { path: "basket.py", old: "return quantity + price", new: "return quantity * price" },
			},
		],
	},
	{
		calls: [
			{
				name: "sh",
				arguments: {
					// Not pytest: a demo that depends on what happens to be installed is a
					// demo that shows an ImportError on somebody else's machine.
					command:
						"python3 -c \"import test_basket as t; t.test_line_total(); t.test_basket_total(); print('2 checks pass')\" && python3 basket.py",
				},
			},
		],
	},
	{
		calls: [
			{ name: "task_update", arguments: { task: "t1", status: "done", note: "both checks pass" } },
			{
				name: "app",
				arguments: {
					app: "chat",
					input:
						"post Found one disagreement with the spec and fixed it.\n\n" +
						"`line_total` in `basket.py` was **adding** quantity and price where SPEC.md says a line total is " +
						"quantity *times* price:\n\n" +
						"```python\n-    return quantity + price\n+    return quantity * price\n```\n\n" +
						"Both checks in `test_basket.py` pass now. The rounding rule was already right — `basket_total` " +
						"rounds to two places — and the zero-quantity line falls out of the multiplication for free.",
				},
			},
		],
	},
];

for (const turn of TURNS) ws.pushScript(`json: ${JSON.stringify(turn)}`);

personSays(ws, "basket.py does not follow SPEC.md — find every disagreement and fix it.", 0);
ws.save();

for (let i = 0; i < TURNS.length; i += 1) {
	const report = await step(ws);
	if (report.idle) break;
}

console.log(`${dir} ${ws.name}`);
