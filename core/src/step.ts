/** One step, in two halves and without a model in between.
 *
 * `beginStep` renders the screen and stamps what changed; `finishStep` records
 * what the model did with it. `loop.ts` puts a model call between them. A
 * harness that owns its own model call — a pi extension, a dsh plugin — uses
 * the two halves directly and leaves the same record behind: the prompt file,
 * the damage stamps, the cache mark, the journal, the frame, the trace.
 *
 * Nothing in here knows how a model is reached. That is deliberate, and it is
 * also what lets another harness load this file: the provider machinery pulls
 * in pi-ai subpaths that a foreign loader cannot resolve, and a step does not
 * need any of it.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { type AssistantMessage, type Tool, type ToolCall, type Usage, validateToolCall } from "@earendil-works/pi-ai";
import { applyAction, recordStep, yieldsTurn } from "./actions.ts";
import type { Action } from "./app.ts";
import { systemPrompt } from "./prompt.ts";
import { traceStep } from "./record.ts";
import { estimateTokens, renderWorkspace, STALL_STOP, stall, trackDamage } from "./render.ts";
import { isSpeaking } from "./roles.ts";
import { captureFrame, type Frame } from "./trajectory.ts";
import type { Workspace } from "./workspace.ts";

export interface StepReport {
	step: number;
	prompt: string;
	promptTokens: number;
	thinking: string;
	text: string;
	actions: Action[];
	/**
	 * The step made no tool calls, which is the only way a turn ends.
	 *
	 * There were two ways once: this, and speaking. Speaking no longer hands
	 * the floor back — an agent should be able to say what it is doing and carry
	 * on doing it — so the second path is gone, and with it the question of which
	 * kind of ending a run had.
	 */
	idle: boolean;
	/**
	 * The agent has posted to the person, this step or any earlier one. What a
	 * run's ending is called turns on it — see `runEnded`.
	 */
	spoke: boolean;
	/**
	 * The most-repeated recent action and how many times it recurred identically,
	 * as `stall` counts it after this step's actions are on the record.
	 */
	stall: { repeats: number; label: string };
	/** Windows whose rendered block moved since the previous prompt. */
	damaged: string[];
	/** Estimated tokens this prompt shares, byte for byte, with the previous one. */
	reusablePrefixTokens: number;
	/** ... as a fraction of the whole prompt body. */
	reusablePrefixShare: number;
	usage?: Usage;
}

/**
 * The word for a run that ended because the agent stopped calling tools.
 *
 * Two kinds of that ending, and the difference is worth keeping for a
 * benchmark: an agent that reported before it stopped finished, and an agent
 * that stopped without ever saying anything produced an empty turn. It used to
 * be told apart by which of two paths ended the run; it is told apart now by
 * whether the run ever spoke — and said here, once, so that every runtime says
 * the same word for the same ending.
 */
export function settledOutcome(spoke: boolean): "done" | "idle" {
	return spoke ? "done" : "idle";
}

/**
 * Why a run is over after this step, or null while it goes on.
 *
 * Two ways for the world to end a run. The agent yields — a turn with no tool
 * calls is the end of the turn, and the only end there is. Or the agent
 * circles: the render has warned it for several steps, and if it is still
 * repeating one call with one result, stopping is cheaper than the rest of the
 * step budget — better a clean early stop than a 60-step melt that fails
 * anyway. A runtime that owns its loop breaks on this; one that borrows a loop
 * aborts it.
 */
export function runEnded(report: Pick<StepReport, "idle" | "spoke" | "stall">): string | null {
	if (report.idle) return settledOutcome(report.spoke);
	if (report.stall.repeats >= STALL_STOP) return `looping: ${report.stall.label} ×${report.stall.repeats}`;
	return null;
}

/**
 * What the model answered, in the three parts a step records.
 *
 * pi-ai's assistant content is a list of blocks of three kinds; every runtime
 * that hands one to `finishStep` has to sort them, and two of them did, each
 * in its own words. Text blocks join with a newline, as pi's own `contentText`
 * joins them.
 */
export function splitAssistant(content: AssistantMessage["content"]): {
	text: string;
	thinking: string;
	calls: ToolCall[];
} {
	const parts = Array.isArray(content) ? content : [];
	const text: string[] = [];
	const thinking: string[] = [];
	const calls: ToolCall[] = [];
	for (const block of parts) {
		if (block.type === "text") text.push(block.text);
		else if (block.type === "thinking") thinking.push(block.thinking);
		else if (block.type === "toolCall") calls.push(block);
	}
	return { text: text.join("\n"), thinking: thinking.join("\n"), calls };
}

/**
 * Anthropic will not cache a block below 1024 tokens, so a breakpoint under that
 * caches nothing and spends one of the four. In characters, with a margin —
 * measured on a full suite, 39% of the breakpoints placed by the previous
 * threshold (4000 characters, about 1000 tokens) were too small to be cached.
 */
const MIN_CACHE_BLOCK = 4800;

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

/** What `beginStep` produced, and `finishStep` completes: the screen and its bookkeeping. */
export interface BegunStep {
	step: number;
	prompt: string;
	/** The prompt as message content: one string, or blocks cut at cache marks. */
	content: string | { type: "text"; text: string; cacheControl?: true }[];
	systemPrompt: string;
	/** Bytes this screen shares with the previous one, from the start. */
	shared: number;
	damaged: string[];
	frame: ReturnType<typeof captureFrame>;
	startedAt: number;
}

/**
 * The first half of a step: everything that happens before the model is asked.
 *
 * Split out from `step` so that a harness which does its own asking — a pi
 * extension, say, where pi owns the model call — takes a step the same way this
 * loop does. The two halves share one record of what a step is: the screen the
 * model saw, what changed since the last one, where the cache marks went, and
 * the frame the trajectory keeps. Mutates the workspace (damage stamps, the cache
 * mark) but does not save it; `finishStep` does, so an inference that fails
 * leaves the workspace exactly where it was.
 */
export function beginStep(ws: Workspace): BegunStep {
	const config = ws.data.config;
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
	const system = systemPrompt(config.apps, config.instructions ?? undefined, config.features);
	frame.promptTokens = estimateTokens(prompt);
	frame.systemTokens = estimateTokens(system);

	// One snapshot of the screen, split where its settled part ends so the second
	// of Anthropic's four cache breakpoints can land there. pi-ai places three —
	// system prompt, last tool, end of the conversation — and the last of those is
	// behind the whole screen, which is why a stable prefix inside the screen was
	// worth nothing until now: reuse is checked at breakpoints, not wherever the
	// bytes happen to agree. Requires the pi-ai patch in `patches/`, which pnpm
	// applies on install; without it the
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
	return { step: stepNumber, prompt, content, systemPrompt: system, shared, damaged, frame, startedAt: Date.now() };
}

/** What the model did with the screen, as far as the record is concerned. */
export interface StepOutcome {
	text: string;
	thinking: string;
	/** The calls as the model made them, before validation. */
	calls: { name: string; arguments: Record<string, unknown> }[];
	/** The calls as they were applied, or rejected. */
	actions: Action[];
	usage?: Usage;
}

/**
 * The second half: record the step, save the workspace, keep the frame and the
 * trace. Everything the loop remembers about a step is written here, so a step
 * taken by another harness leaves the same record as one taken by `step`.
 */
export function finishStep(ws: Workspace, begun: BegunStep, outcome: StepOutcome): StepReport {
	const { step: stepNumber, prompt, shared, damaged, frame } = begun;
	const { text, thinking, calls, actions, usage } = outcome;

	recordStep(ws, stepNumber, text, actions, thinking);
	// A rejected call spoke to nobody: the note is `applyCall`'s own, below.
	if (
		actions.some(
			(action) => isSpeaking(ws.data.config.apps, action) && !action.note.startsWith(`${action.name} rejected:`),
		)
	) {
		ws.data.spoke = true;
	}
	const spoke = ws.data.spoke ?? false;

	ws.data.step = stepNumber;
	ws.save();
	if (usage) ws.recordUsage(usage);
	const reusablePrefixTokens = estimateTokens(prompt.slice(0, shared));
	const reusablePrefixShare = prompt.length ? shared / prompt.length : 0;
	const full: Frame = {
		...frame,
		thinking,
		text,
		actions,
		damaged,
		reusablePrefixTokens,
		reusablePrefixShare,
		...(usage
			? {
					usage: {
						input: usage.input,
						output: usage.output,
						cacheRead: usage.cacheRead,
						cost: usage.cost.total,
					},
				}
			: {}),
	};
	ws.appendFrame(full);

	// The trajectory: the screen the model saw, what it did, and what it cost —
	// one self-contained record per step. A no-op unless a trace dir is configured.
	traceStep({
		step: stepNumber,
		prompt,
		thinking,
		text,
		calls: calls.map((c) => ({ name: c.name, arguments: c.arguments })),
		actions: actions.map((a) => ({ name: a.name, note: a.note })),
		usage: usage
			? {
					input: usage.input,
					output: usage.output,
					cacheRead: usage.cacheRead,
					cacheWrite: usage.cacheWrite,
					cost: usage.cost.total,
				}
			: undefined,
		ms: Date.now() - begun.startedAt,
		damaged,
		prefixShare: reusablePrefixShare,
		promptTokens: estimateTokens(prompt),
		// The same frame the workspace keeps, so a trajectory carried out of a
		// container can be replayed *and* watched, not just measured.
		frame: full,
	});

	return {
		step: stepNumber,
		prompt,
		promptTokens: estimateTokens(prompt),
		thinking,
		text,
		actions,
		idle: calls.length === 0 || actions.some((action) => yieldsTurn(ws.data.config.apps, action)),
		spoke,
		stall: stall(ws),
		damaged,
		reusablePrefixTokens,
		reusablePrefixShare,
		usage,
	};
}

/**
 * Apply one call the model made, and say what happened.
 *
 * Validation is here rather than in the caller because a call that fails its
 * schema is still a step the agent took: it is recorded as a rejection, in the
 * journal and the report, rather than thrown away.
 */
export async function applyCall(ws: Workspace, tools: Tool[], call: ToolCall): Promise<Action> {
	let args: Record<string, unknown>;
	try {
		args = validateToolCall(tools, call) as Record<string, unknown>;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			name: call.name,
			arguments: call.arguments as Record<string, unknown>,
			note: `${call.name} rejected: ${message}`,
		};
	}
	const result = await applyAction(ws, { ...call, arguments: args });
	return { name: call.name, arguments: args, note: result.note };
}
