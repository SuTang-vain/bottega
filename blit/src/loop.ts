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

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
	contentText,
	isContextOverflow,
	retryAssistantCall,
	validateToolCall,
	type AssistantMessage,
	type Context,
	type RetryPolicy,
	type ToolCall,
	type Usage,
} from "@earendil-works/pi-ai";
import { applyAction, recordStep, toolsFor } from "./actions.ts";
import { isSpeaking } from "./apps/channels/local.ts";
import type { AppCtx } from "./apps/index.ts";
import { FAUX_PROVIDER, resolveTarget } from "./models.ts";
import { systemPrompt } from "./prompt.ts";
import { estimateTokens, renderWorkspace, stall, STALL_STOP, trackDamage } from "./render.ts";
import { traceStep } from "./record.ts";
import { captureFrame, type Frame } from "./trajectory.ts";
import { WorkspaceError, type Workspace } from "./workspace.ts";

export interface AppliedAction {
	name: string;
	arguments: Record<string, unknown>;
	note: string;
}

export interface StepReport {
	step: number;
	prompt: string;
	promptTokens: number;
	thinking: string;
	text: string;
	actions: AppliedAction[];
	/**
	 * The step made no tool calls, which is the only way a turn ends.
	 *
	 * There were two ways once: this, and speaking. Speaking no longer hands
	 * the floor back — an agent should be able to say what it is doing and carry
	 * on doing it — so the second path is gone, and with it the question of which
	 * kind of ending a run had.
	 */
	idle: boolean;
	/** Windows whose rendered block moved since the previous prompt. */
	damaged: string[];
	/** Estimated tokens this prompt shares, byte for byte, with the previous one. */
	reusablePrefixTokens: number;
	/** ... as a fraction of the whole prompt body. */
	reusablePrefixShare: number;
	usage?: Usage;
}

/**
 * Anthropic will not cache a block below 1024 tokens, so a breakpoint under that
 * caches nothing and spends one of the four. In characters, with a margin —
 * measured on a full suite, 39% of the breakpoints placed by the previous
 * threshold (4000 characters, about 1000 tokens) were too small to be cached.
 */
const MIN_CACHE_BLOCK = 4800;

/**
 * Where this turn's cache breakpoints go, given where the last one went.
 *
 * `shared` is the byte prefix this screen has in common with the previous one —
 * the most that could possibly be reused. There are two marks because one is not
 * enough to be both safe and complete:
 *
 * - the **deep** mark is the entry already held. It is a floor: when a screen
 *   shrinks past the near mark, this one still matches, so a shrink costs one
 *   block rather than everything.
 * - the **near** mark is as far as the two screens actually agree, and it moves
 *   every step it can.
 *
 * The near mark moving every step used to be the mistake this file exists to fix
 * — measured over 1134 turns it moved on 97% of steps and every turn wrote an
 * entry the next turn never asked about. What changed is the price of not moving.
 * While pi-ai marked the volatile tail, the tail was written anyway, so a mark
 * that stayed put cost nothing extra; now that the tail carries no breakpoint,
 * everything past the mark is billed as fresh input on *every* step. Writing the
 * delta costs 1.25x sending it fresh once and saves 0.9x of it on every step
 * after, so it repays in under two steps — and the screens where this was
 * measured had a mark that stopped moving at step 3 while fresh input climbed
 * from 1,158 to 4,268 tokens a step.
 *
 * A mark is only worth spending on a block at least `MIN_CACHE_BLOCK` long,
 * because Anthropic will not cache anything smaller and the breakpoint is one of
 * four.
 */
/**
 * Cut the screen into text blocks at the given offsets, marking each cut point.
 *
 * The invariant is that the blocks concatenate to exactly what was passed in.
 * Nothing may be inserted between them — not a newline, not a separator — and
 * nothing may be dropped, because the model must see the same characters it
 * would have seen as one block, and because the block framing itself goes into
 * the cache key. A screen that renders differently depending on how it was cut
 * is a screen whose prefix moves for reasons the window manager cannot see.
 *
 * Offsets are sorted, de-duplicated, and any that fall outside the text are
 * dropped, so a caller may pass candidates without having to reason about which
 * of them survived.
 */
export function splitForCache(prompt: string, marks: number[]): { text: string; cacheControl?: true }[] {
	const cuts = [...new Set(marks.filter((at) => at > 0 && at < prompt.length))].sort((a, b) => a - b);
	if (!cuts.length) return [{ text: prompt }];
	const blocks: { text: string; cacheControl?: true }[] = [];
	let from = 0;
	for (const at of cuts) {
		blocks.push({ text: prompt.slice(from, at), cacheControl: true });
		from = at;
	}
	blocks.push({ text: prompt.slice(from) });
	return blocks;
}

export function cacheMarks(previous: number, shared: number, promptLength: number): number[] {
	// Nothing worth caching yet.
	if (shared < MIN_CACHE_BLOCK || shared >= promptLength) return previous && previous < promptLength ? [previous] : [];
	// The deep mark: the entry we already hold, as long as the screen still agrees
	// with it. It is the floor — when the prefix shrinks past the near mark, this
	// one is still there, and a shrink costs one block instead of everything.
	const deep = previous > 0 && previous <= shared ? previous : shared;
	// The near mark: as far as the screens actually agree. Extending costs one
	// write of the delta and saves the fresh charge on every later step, so it is
	// only skipped when the delta is too small to be cached at all.
	const near = shared - deep >= MIN_CACHE_BLOCK ? shared : 0;
	return near ? [deep, near] : [deep];
}



/** Length of the longest common prefix of two strings. */
export function commonPrefix(a: string, b: string): number {
	const limit = Math.min(a.length, b.length);
	let i = 0;
	while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
	return i;
}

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

export async function step(ws: Workspace, signal?: AbortSignal, onProgress?: (progress: Progress) => void): Promise<StepReport> {
	const config = ws.data.config;
	const ctx: AppCtx = { workdir: config.workdir };
	const tools = toolsFor(config.apps);
	// How much of this prompt is byte-identical to the last one is the whole
	// question the paint order exists to answer, so measure it directly rather
	// than inferring it from which windows were marked damaged.
	const previous = existsSync(ws.promptPath) ? readFileSync(ws.promptPath, "utf8") : "";
	const prompt = renderWorkspace(ws);
	writeFileSync(ws.promptPath, prompt);
	const shared = commonPrefix(previous, prompt);
	const stepNumber = ws.data.step + 1;
	// Stamp what changed since the last prompt, so the next one paints it last.
	const damaged = trackDamage(ws, stepNumber);
	// Captured before anything is applied: this is the screen the model decided on.
	const frame = captureFrame(ws, stepNumber);
	frame.promptTokens = estimateTokens(prompt);
	frame.systemTokens = estimateTokens(systemPrompt(config.apps, config.instructions ?? undefined));

	const script = config.provider === FAUX_PROVIDER ? (ws.shiftScript() ?? "") : "";
	const { models, model } = resolveTarget(config, script);

	// One snapshot of the screen, split where its settled part ends so the second
	// of Anthropic's four cache breakpoints can land there. pi-ai places three —
	// system prompt, last tool, end of the conversation — and the last of those is
	// behind the whole screen, which is why a stable prefix inside the screen was
	// worth nothing until now: reuse is checked at breakpoints, not wherever the
	// bytes happen to agree. Requires `scripts/patch-pi-ai.mjs`; without it the
	// flag is ignored and this is exactly the single block it used to be.
	// Where to put the fourth cache breakpoint.
	//
	// `shared` — the byte prefix this screen has in common with the last one — is
	// the most that *could* be reused. Marking there directly was the obvious
	// thing and it earned nothing: measured over 1134 turns, that offset moved on
	// 97% of steps, so every turn wrote an entry at a boundary the next turn never
	// asked about. A cache is only hit when the same prefix is requested twice.
	//
	// So the mark is sticky. It stays where it was for as long as the screen still
	// agrees with it, which is exactly the condition for a hit; it drops only when
	// the prefix shrinks beneath it, and it climbs only when there is half again
	// as much to be had — one miss, paid back by the turns that follow.
	const marks = cacheMarks(ws.data.cacheMark ?? 0, shared, prompt.length);
	ws.data.cacheMark = marks[marks.length - 1] ?? 0;
	const cut = splitForCache(prompt, marks);
	const content = cut.length > 1 ? cut.map((block) => ({ type: "text" as const, ...block })) : prompt;
	const context: Context = {
		systemPrompt: systemPrompt(config.apps, config.instructions ?? undefined),
		messages: [{ role: "user", content: content as never, timestamp: Date.now() }],
		tools,
	};
	// A rate limit or a dropped connection should not end a conversation. pi
	// classifies which failures are worth repeating and owns the backoff.
	const retry: RetryPolicy = { enabled: config.retries > 0, maxRetries: config.retries, baseDelayMs: 1000 };
	const callStarted = Date.now();
	// Streamed, though only the finished message is used. Two things need the
	// events: a watchdog that can tell a working call from a dead one, and a
	// caller that would like to say which it is while it happens. Neither is
	// possible from a promise that resolves once, at the end.
	let starved = false;
	const assistant = await retryAssistantCall(async () => {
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
	}, retry, undefined);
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
		let args: Record<string, unknown>;
		try {
			args = validateToolCall(tools, call) as Record<string, unknown>;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			actions.push({
				name: call.name,
				arguments: call.arguments as Record<string, unknown>,
				note: `${call.name} rejected: ${message}`,
			});
			continue;
		}
		// Said again before the tool runs — the same sentence, because from the
		// outside it is the same thing still happening.
		onProgress?.({ chars: 0, action: call.name, arguments: args });
		const result = await applyAction(ws, { ...call, arguments: args }, ctx);
		actions.push({ name: call.name, arguments: args, note: result.note });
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

	recordStep(ws, stepNumber, text, actions);

	ws.data.step = stepNumber;
	ws.save();
	if (assistant.usage) ws.recordUsage(assistant.usage);
	ws.appendFrame({
		...frame,
		thinking,
		text,
		actions,
		damaged,
		reusablePrefixTokens: estimateTokens(prompt.slice(0, shared)),
		reusablePrefixShare: prompt.length ? shared / prompt.length : 0,
		...(assistant.usage
			? {
					usage: {
						input: assistant.usage.input,
						output: assistant.usage.output,
						cacheRead: assistant.usage.cacheRead,
						cost: assistant.usage.cost.total,
					},
				}
			: {}),
	} satisfies Frame);

	// The trajectory: the screen the model saw, what it did, and what it cost —
	// one self-contained record per step. A no-op unless a trace dir is configured.
	traceStep({
		step: stepNumber,
		prompt,
		thinking,
		text,
		calls: calls.map((c) => ({ name: c.name, arguments: c.arguments })),
		actions: actions.map((a) => ({ name: a.name, note: a.note })),
		usage: assistant.usage
			? {
					input: assistant.usage.input,
					output: assistant.usage.output,
					cacheRead: assistant.usage.cacheRead,
					cacheWrite: assistant.usage.cacheWrite,
					cost: assistant.usage.cost.total,
				}
			: undefined,
		ms: Date.now() - callStarted,
		damaged,
		prefixShare: prompt.length ? shared / prompt.length : 0,
		promptTokens: estimateTokens(prompt),
		// The same frame the workspace keeps, so a trajectory carried out of a
		// container can be replayed *and* watched, not just measured.
		frame: {
			...frame,
			thinking,
			text,
			actions,
			damaged,
			reusablePrefixTokens: estimateTokens(prompt.slice(0, shared)),
			reusablePrefixShare: prompt.length ? shared / prompt.length : 0,
			...(assistant.usage
				? {
						usage: {
							input: assistant.usage.input,
							output: assistant.usage.output,
							cacheRead: assistant.usage.cacheRead,
							cost: assistant.usage.cost.total,
						},
					}
				: {}),
		},
	});

	return {
		step: stepNumber,
		prompt,
		promptTokens: estimateTokens(prompt),
		thinking,
		text,
		actions,
		idle: calls.length === 0,
		damaged,
		reusablePrefixTokens: estimateTokens(prompt.slice(0, shared)),
		reusablePrefixShare: prompt.length ? shared / prompt.length : 0,
		usage: assistant.usage,
	};
}
