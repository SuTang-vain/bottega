/** One step of the loop.
 *
 * The whole point in ten lines:
 *
 *     render the workspace  ->  one inference  ->  apply the actions
 *
 * Nothing is appended to a history, because there is no history. The context
 * handed to the model is always exactly one user message — this turn's
 * screenshot — so the prompt cannot grow with time, only with screen size.
 * Continuity lives in the windows: the tabs an editor holds open, the directory
 * a file manager is sitting in, the conversation in the chat window.
 */

import {
	type AssistantMessage,
	type Context,
	contentText,
	isContextOverflow,
	type RetryPolicy,
	retryAssistantCall,
	type ToolCall,
} from "@earendil-works/pi-ai";
import { toolsFor } from "@umwelt/core/actions.ts";
import { isSpeaking } from "@umwelt/core/apps/channels/local.ts";
import { STALL_STOP, stall } from "@umwelt/core/render.ts";
import { type AppliedAction, applyCall, beginStep, finishStep, type StepReport } from "@umwelt/core/step.ts";
import { type Workspace, WorkspaceError } from "@umwelt/core/workspace.ts";
import { FAUX_PROVIDER, resolveTarget } from "./models.ts";

// The step's two halves and the cache arithmetic live in `step.ts`; they are
// re-exported here because this is where everything used to find them.
export {
	type AppliedAction,
	applyCall,
	type BegunStep,
	beginStep,
	cacheMarks,
	commonPrefix,
	finishStep,
	type StepOutcome,
	type StepReport,
	splitForCache,
} from "@umwelt/core/step.ts";

function blocks(content: AssistantMessage["content"]): { text: string; thinking: string; calls: ToolCall[] } {
	const parts = Array.isArray(content) ? content : [];
	return {
		// pi already knows how to flatten its own content blocks.
		text: contentText(content),
		thinking: parts
			.filter((block) => block.type === "thinking")
			.map((block) => ("thinking" in block ? block.thinking : ""))
			.join("\n"),
		calls: parts.filter((block): block is ToolCall => block.type === "toolCall"),
	};
}

export interface SessionResult {
	/** The last step actually taken. */
	steps: number;
	/** Why the session ended: `done`, `idle`, `steps_exhausted`, `looping: …`, `inference_error: …`. */
	outcome: string;
}

/**
 * Step until the agent yields, the budget runs out, or it starts circling.
 *
 * This lives here rather than in the CLI because *when a run ends* is a property
 * of the harness, not of one command — and because the two failure modes it
 * handles are the expensive ones. An inference error must not wedge the run: a
 * benchmark waits out its whole timeout on a dead process, so the loop exits
 * cleanly and lets the caller report. And a stalled agent must not spend its
 * remaining budget: the render has already warned it for several steps, so if it
 * is still repeating one call with one result, stop. Better a clean early stop
 * than a 60-step melt that fails anyway.
 */
export async function runSession(
	ws: Workspace,
	options: { limit: number; onStep?: (report: StepReport) => void },
): Promise<SessionResult> {
	let steps = 0;
	let spoke = false;
	let outcome = "steps_exhausted";
	for (let i = 0; i < options.limit; i += 1) {
		let report: StepReport;
		try {
			report = await step(ws);
		} catch (error) {
			outcome = `inference_error: ${error instanceof Error ? error.message : String(error)}`;
			break;
		}
		steps = report.step;
		options.onStep?.(report);
		spoke ||= report.actions.some(isSpeaking);
		// One ending, two kinds of it, and the difference is worth keeping for a
		// benchmark: an agent that reported before it stopped finished, and an
		// agent that stopped without ever saying anything produced an empty turn.
		// It used to be told apart by which of two paths ended the run; it is told
		// apart now by whether the run ever spoke.
		if (report.idle) {
			outcome = spoke ? "done" : "idle";
			break;
		}
		const loop = stall(ws);
		if (loop.repeats >= STALL_STOP) {
			outcome = `looping: ${loop.label} ×${loop.repeats}`;
			break;
		}
	}
	return { steps, outcome };
}

/**
 * How long the provider may stay *silent* before the call is treated as dead.
 *
 * Silence, not total duration. The first version of this was a 180s cap on the
 * whole call, which is wrong in both directions: a stalled connection can hold
 * one open for hours, and a real answer can legitimately take longer than that.
 * Measured on the session that prompted it: the agent was writing a document, the
 * response streamed 732 chunks over **256 seconds**, and the longest gap between
 * chunks was 0.6s. A cap would have killed it four minutes in, every time.
 *
 * `BLIT_IDLE_TIMEOUT_MS` overrides it.
 */
export function idleTimeoutMs(): number {
	// Read per call, not once at import: a constant frozen at module load cannot be
	// overridden by anything that happens afterwards, which includes every test
	// that would like this to fire in two seconds rather than ninety.
	return Number(process.env.BLIT_IDLE_TIMEOUT_MS) || 90_000;
}

/**
 * What a step is doing right now, for a front end that wants to say so.
 *
 * Two states, and the type is the argument: either a tool call has a name — in
 * which case *that* is what is happening — or the model is producing text
 * nobody will read, which is thinking whatever the stream calls it.
 *
 * There used to be more. `calling` and `acting` distinguished the model writing
 * out `sh pytest -q` from the shell running it, which is a fact about the
 * harness and not about the work: it is one wait, and by far the longer half is
 * the writing. `writing` distinguished prose from reasoning, which matters to
 * nobody either — the only thing a person ever sees is what the agent posts into
 * the conversation, so loose prose is the model muttering to itself.
 */
export interface Progress {
	/** Characters of thinking, prose and tool arguments so far. */
	chars: number;
	/** The tool this step is on, from the moment the provider names it. */
	action?: string;
	arguments?: Record<string, unknown>;
}

/**
 * What the stream has produced so far, counted from the deltas themselves.
 *
 * Not from `partial`, which was the first version and reported 53 characters for
 * two and a half minutes: the growing text of a tool call lives on the event's
 * `delta` and lands in `partial` only when the block closes. A progress line that
 * does not move is worse than none — it says "stuck" rather than "working".
 */
/**
 * What the stream has got to, named as early as the provider names it.
 *
 * A tool call is *mostly* the wait for the model to write it: the arguments of
 * an `sh` or a `write` are the bulk of a step's latency, and the syscall at the
 * end takes milliseconds. So the moment the partial message says which tool this
 * is, that is what the step is doing — reporting a character count until the
 * call lands describes the typing rather than the work.
 */
function progressOf(
	event: { type: string; delta?: string; contentIndex?: number; partial?: { content?: unknown[] } },
	before: number,
): Progress {
	const chars = before + (typeof event.delta === "string" ? event.delta.length : 0);
	if (!event.type.startsWith("toolcall")) return { chars };
	const block = event.partial?.content?.[event.contentIndex ?? -1] as
		| { name?: string; arguments?: Record<string, unknown> }
		| undefined;
	return { chars, action: block?.name, arguments: block?.arguments };
}

export async function step(
	ws: Workspace,
	signal?: AbortSignal,
	onProgress?: (progress: Progress) => void,
): Promise<StepReport> {
	const config = ws.data.config;
	const tools = toolsFor(config.apps);
	const begun = beginStep(ws);

	const script = config.provider === FAUX_PROVIDER ? (ws.shiftScript() ?? "") : "";
	const { models, model } = resolveTarget(config, script);

	const context: Context = {
		systemPrompt: begun.systemPrompt,
		messages: [{ role: "user", content: begun.content as never, timestamp: Date.now() }],
		tools,
	};
	// A rate limit or a dropped connection should not end a conversation. pi
	// classifies which failures are worth repeating and owns the backoff.
	const retry: RetryPolicy = { enabled: config.retries > 0, maxRetries: config.retries, baseDelayMs: 1000 };
	// Streamed, though only the finished message is used. Two things need the
	// events: a watchdog that can tell a working call from a dead one, and a
	// caller that would like to say which it is while it happens. Neither is
	// possible from a promise that resolves once, at the end.
	let starved = false;
	const assistant = await retryAssistantCall(
		async () => {
			const watchdog = new AbortController();
			const stream = models.streamSimple(model, context, {
				sessionId: `blit:${ws.name}`,
				...(config.thinking ? { reasoning: config.thinking } : {}),
				// So a person can stop a turn that is already in flight. Waiting for the
				// model to finish before noticing is not an interrupt, it is a promise to
				// interrupt later.
				signal: signal ? AbortSignal.any([signal, watchdog.signal]) : watchdog.signal,
			});
			let timer = setTimeout(() => {
				starved = true;
				watchdog.abort();
			}, idleTimeoutMs());
			let chars = 0;
			try {
				for await (const event of stream) {
					clearTimeout(timer);
					timer = setTimeout(() => {
						starved = true;
						watchdog.abort();
					}, idleTimeoutMs());
					const progress = progressOf(event, chars);
					chars = progress.chars;
					if (onProgress) onProgress(progress);
				}
				return await stream.result();
			} finally {
				clearTimeout(timer);
			}
		},
		retry,
		undefined,
	);
	if (assistant.stopReason === "error" || assistant.stopReason === "aborted") {
		// The watchdog, not a person. Said plainly, because the shape of this
		// failure from the outside is silence: the request is open, nothing
		// arrives, and without a name for it the session looks like an agent that
		// has stopped thinking rather than a provider that has stopped answering.
		if (starved && !signal?.aborted) {
			throw new WorkspaceError(
				`${config.provider} went quiet for ${idleTimeoutMs() / 1000}s mid-answer — the workspace is untouched, so say anything to try the step again`,
			);
		}
		// Overflow is the one failure this design is supposed to prevent, so name it
		// for what it is rather than reporting a generic provider error.
		if (isContextOverflow(assistant, model.contextWindow)) {
			throw new WorkspaceError(
				`the screen no longer fits in ${model.contextWindow} tokens — lower the screen budget ` +
					`(\`blit set ${ws.name} --screen N\`) or shrink a window`,
			);
		}
		// The workspace is untouched, so recovery is always: fix, then retry.
		throw new WorkspaceError(
			`inference ${assistant.stopReason}: ${assistant.errorMessage ?? "no error message from the provider"}`,
		);
	}

	const { text, thinking, calls } = blocks(assistant.content);
	const actions: AppliedAction[] = [];
	for (const call of calls) {
		// Said before the tool runs — the same sentence as while it was being
		// written, because from the outside it is the same thing still happening.
		onProgress?.({ chars: 0, action: call.name, arguments: call.arguments as Record<string, unknown> });
		actions.push(await applyCall(ws, tools, call));
	}

	// A turn with no tool calls is the end of the turn, and the only end there is.
	//
	// There used to be a `done` tool, and it was a tool for the harness's benefit
	// rather than the agent's: something had to tell the loop to stop spending.
	// But a model that has finished already signals it the way every model does —
	// it stops calling tools — and making it also remember a verb bought nothing
	// and cost a failure mode: the run that does the work and then burns its step
	// budget because nobody said the word.
	//
	// The text of that turn is *not* a message. Text and thinking are the same
	// thing here — neither has a window, so neither exists for anyone but the
	// model. Posting into the conversation is the only way to speak, because saying something is an
	// action taken in an app, like everything else the agent does.
	return finishStep(ws, begun, {
		text,
		thinking,
		calls: calls.map((c) => ({ name: c.name, arguments: c.arguments as Record<string, unknown> })),
		actions,
		usage: assistant.usage,
	});
}
