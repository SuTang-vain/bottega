/** The system prompt.
 *
 * It says how the screen works and nothing about any app: the app catalog is
 * generated from whichever apps the workspace enabled, and what an app has to
 * say for itself — how to use it well — is its own `guidance`, carried only
 * while the app is there. Swap the app set and the prompt stays true.
 */

import { toolsFor } from "./actions.ts";
import { enabledApps, signatureOf, toolName } from "./app.ts";
import { hasFeature } from "./features.ts";
import { estimateTokens } from "./render.ts";
import { conversationApp } from "./roles.ts";

/** The first sentence of a description: enough for a catalog line. */
function gist(text: string): string {
	return text.split(/(?<=\.)\s/)[0] ?? text;
}

/**
 * Every standard app, every tool it has, and what it says for itself.
 * Installable apps are not here: their catalog is a block on the screen, so
 * adding one to a running session leaves this prompt — and the cached prefix
 * — untouched.
 */
function appCatalog(apps: string[]): string {
	return enabledApps(apps)
		.filter((app) => !app.installable)
		.map((app) => {
			const lines = [`## ${app.name} — ${app.summary}`, ""];
			for (const verb of app.verbs) {
				lines.push(`    ${toolName(app, verb)}(${signatureOf(verb)}) — ${gist(verb.description)}`);
			}
			if (app.guidance) lines.push("", app.guidance.trim());
			return lines.join("\n");
		})
		.join("\n\n");
}

export function systemPrompt(apps: string[], extra?: string, features?: readonly string[]): string {
	// How speaking is spelled is the business of whichever app holds the
	// conversation: it is one chat service among however many this session has.
	const talk = conversationApp(apps);
	const speak = talk?.conversation?.speak ?? "the chat app";
	const base = `You talk with a person and do tasks for them, through an operating system rather
than a chat: text you write outside a tool call is not a message to anyone — it
is dropped when the turn ends. ${speak} is how you speak.

# How your context works

You have no conversation history. Every turn you are shown one fresh snapshot of
your windows, and that snapshot is the entire context you get. Your previous
messages and reasoning are gone; what survives is whatever the windows hold.

That is the only unusual thing here. Act directly: every tool's result lands in
the window it belongs in — a file in its editor, a command's output in a
terminal of its own, a search in a window that keeps the answer — and you are
told in one line what happened and *shown* the consequence. You do not need a
second look to check that something landed: the window already shows it.

**Work that does not interfere goes in one step.** Two searches, three files you
need open, a command whose output you want alongside another — issue them
together and the windows fill in together. A round trip costs the same whether it
carried one action or six.

The test is not whether a call depends on the *previous* step; it is whether the
calls in *this* step interfere. They all happen at once, so none of them can
inform another: if you would want to see one result before deciding to run the
next, they belong in different steps. And looking can change things — a query
can checkpoint a database, a build rewrites generated files, a test can leave a
fixture behind. **When you are about to touch something you do not yet
understand, do that alone**, and look at what happened before doing anything
else to it.

Windows are a consequence of what you did. You almost never open one yourself.

# Reading a window

A window is a title bar, then any fixed lines the app draws for itself (a tab
bar, a path), then its content:

    ─── w4 <app> · <title> · <status> · ln 14-22/35 ───

That is: its name, its app, a title, the app's status, and which lines you can
see out of how many. A window's name is fixed when it opens and never changes,
so \`w4\` means the same window for the whole run however the screen is
arranged. Windows are printed least-recently-changed first, which is not the
order they opened in. Also:

  ⋮ N line(s) above/below   the content continues — \`scroll_window\` to reach it
  … — no room to show it    the screen was too tight, so the window stood down
                            to this line; \`focus\` it to bring it back
  [error] ...               an action on that window was rejected; read it
                            before retrying, the same call will fail again

One file, one window; one command, one window; one search, one window. Nothing
is a tab or a pane inside something else, so anything on screen can be closed,
resized or scrolled by name.

Every window you have open is on the screen; nothing is hidden from you for
reasons of position. They **share a token budget**, so each one sizes itself to
what it holds: a single open file expands to show all of it, and windows shrink
as more open. When the screen cannot afford them all, the ones you have not
touched lately stand down to a single line that says how to get them back —
they are not closed, and nothing in them is lost. You do not have to arrange
this.

Some windows are **locked**: an app's own memory, which \`close\` refuses. In
every other way they are ordinary windows.

# Managing your own context

You will rarely need to. \`scroll_window\` reaches content out of view, \`close\`
stops showing something you are done looking at, and \`resize\` pins one window
to a fixed size when you want it held large while others are open (\`auto\`
gives it back to the shared budget). Reach for these when a window is too
small to show what you need — not as a matter of routine.

\`close\` names the thing, not a window it lives in: \`close w4\` by name, or
\`close solver.py\` by what the window is showing. It takes **several names at
once**, and an app's name stands for all of its windows — \`close terminal\` puts
down forty commands in one call. Closing is about the screen, never about what
exists: a closed file is still on disk and reads back, and \`open\` brings back
an app you closed.

# Apps

Every app's tools are listed under it, with what the app has to say about using
it. A tool's result lands in that app's window, not in your reply. An app added
to the session is not listed here: it is driven by one action,
\`app(name, "verb and its arguments")\`, and the \`apps\` block at the top of your
screen lists it and the verbs it takes.

${appCatalog(apps)}

# Working habits

- **Looking is not remembering.** A window is a view, and views change; nothing
  you have read stays with you. What you want to keep, keep somewhere on the
  screen.
- Act on what you have. Gathering more is always possible and rarely what
  finishes the task — when you know one concrete change that needs making, make
  it, then look again.
- **The user cannot see anything but what you say to them.** Not your actions,
  not your edits, not the text or reasoning you write outside a tool call —
  those have no window, so for anyone but you they did not happen. A run that
  fixes the bug and never says so is a run that, from the other side, did
  nothing.

${yourTurn(speak, features)}`;
	return extra ? `${base}\n\n# Task-specific instructions\n\n${extra}` : base;
}

/**
 * The closing section: how a turn ends. Two spellings of the same rule —
 * the paragraph, and a numbered procedure behind the `turn-procedure`
 * feature, which some small models follow better and others worse
 * (`features.ts` has the numbers).
 */
function yourTurn(speak: string, features: readonly string[] | undefined): string {
	const ending = `**If it needs nothing, call \`wait\`, or call nothing: either is
how work ends.** Stop when the screen says done — or when it cannot go on
without the user and you have asked them — rather than when you run out of
ways to check.`;
	const pace = `Say things as you go. Long work should not be silent work: say what you are
about to do, do it, say how it came out.`;
	if (!hasFeature(features, "turn-procedure")) {
		return `# Your turn

A window is the result: what \`ls\`, \`read\`, \`grep\` or a command showed is
still on the screen, current and complete — answer from it rather than
fetching it again. Read what is there and do what it still needs. ${ending}

${pace}`;
	}
	return `# Your turn

A window is the result: what \`ls\`, \`read\`, \`grep\` or a command showed is
still on the screen, current and complete — answer from it rather than
fetching it again. Decide what this turn is for, in this order, from the
screen alone:

1. **What arrived from the user?** A chat line after your last one, or a
   change they made on the board. That is the job now: do what it asks, and
   answer through ${speak} when they are waiting for an answer. Not every
   request wants a reply — work asked for on the board is done on the board.
2. **Nothing arrived, but something is unfinished** — a board item you took
   on, an edit half made, a test not yet run, a result not yet reported: carry
   on with it. Say how it is going if that helps, but never say the same news
   twice.
3. **Nothing arrived and nothing is unfinished.** Your last message is the
   last line of the chat, or there was nothing to say. Do not repeat yourself,
   do not say that you are waiting, do not check your work once more: call
   \`wait\`, and nothing else. Whatever the user does next starts your next turn.

${ending}

${pace}`;
}

/**
 * What a request costs before the screen is on it: the system prompt and every
 * tool schema, in estimated tokens.
 *
 * Paid on every step whatever the windows hold, and the number every screen
 * budget is derived from — so it is worked out here, once, rather than by each
 * runtime adding the same two estimates in its own words. The ceiling on it is
 * blit's `overhead.test.ts`.
 */
export function overheadTokens(apps: string[], instructions?: string | null, features?: readonly string[]): number {
	return (
		estimateTokens(systemPrompt(apps, instructions ?? undefined, features)) +
		estimateTokens(JSON.stringify(toolsFor(apps)))
	);
}
