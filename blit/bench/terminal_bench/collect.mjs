#!/usr/bin/env node
/** Pull every metric a run produced into one CSV row per trial.
 *
 * Terminal-Bench records timing, resolution and failure mode in results.json,
 * but token counts only if the agent self-reports them — and only Claude Code
 * (stream-json) and viewport (its VIEWPORT_RESULT line) do. So the agent's
 * console recording is mined for what results.json leaves at zero. Whatever a
 * given agent does not emit stays blank rather than guessed.
 *
 *   node collect.mjs <run-dir> <agent-label> >> metrics.csv
 */
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { globSync } from "node:fs";

const [runDir, agent] = process.argv.slice(2);
if (!runDir || !agent) { console.error("usage: collect.mjs <run-dir> <agent>"); process.exit(1); }

const secs = (a, b) => (a && b ? Math.round((new Date(b) - new Date(a)) / 1000) : "");

/** Decode an asciinema .cast into the plain text that scrolled past. */
function castText(path) {
  if (!existsSync(path)) return "";
  let out = "";
  for (const line of readFileSync(path, "utf8").split("\n").slice(1)) {
    if (!line.trim()) continue;
    try { const e = JSON.parse(line); if (e[1] === "o") out += e[2]; } catch {}
  }
  return out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").replace(/\r/g, "");
}

/** Agent-reported tokens/steps/cost, however that agent chooses to report them. */
function agentMetrics(text) {
  // viewport prints one JSON line.
  const vp = text.match(/VIEWPORT_RESULT (\{.*\})/);
  if (vp) { try { const j = JSON.parse(vp[1]);
    return { steps: j.steps, in: j.input_tokens, out: j.output_tokens, cost: j.cost_usd, peak: j.peak_prompt_tokens, done_ms: "" }; } catch {}
  }
  // Claude Code emits one big JSON object per turn; the final one has
  // "type":"result" — anywhere in the object, not at the front, and the line is
  // long, so scan candidate objects and pick the result-typed one.
  const cc = [...text.matchAll(/\{"[^\n]*"type":"result"[^\n]*\}/g)].pop()
          ?? [...text.matchAll(/\{[^\n]*"total_cost_usd"[^\n]*\}/g)].pop();
  if (cc) { try { const j = JSON.parse(cc[0]);
    const u = j.usage ?? {};
    return { steps: j.num_turns ?? "",
             in: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
             out: u.output_tokens ?? "", cost: j.total_cost_usd ?? "", peak: "",
             done_ms: j.duration_ms ?? "" }; } catch {}
  }
  return { steps: "", in: "", out: "", cost: "", peak: "", done_ms: "" };
}

/** viewport's durable result file, if the run left one — immune to tmux truncation. */
function resultFile(taskId) {
  const path = globSync(join(runDir, taskId, "*", "sessions", "viewport-result.json"))[0];
  if (!path || !existsSync(path)) return null;
  try {
    const j = JSON.parse(readFileSync(path, "utf8"));
    return { steps: j.steps, in: j.input_tokens, out: j.output_tokens, cost: j.cost_usd, peak: j.peak_prompt_tokens, done_ms: "" };
  } catch { return null; }
}

const results = JSON.parse(readFileSync(join(runDir, "results.json"), "utf8")).results;
for (const r of results) {
  const castDir = globSync(join(runDir, r.task_id, "*", "sessions", "agent.cast"))[0] ?? "";
  // Prefer the file viewport persisted; fall back to scraping the scrollback.
  const m = resultFile(r.task_id) ?? agentMetrics(castText(castDir));
  console.log([
    agent, r.task_id, r.trial_name?.match(/(\d+-of-\d+)/)?.[1] ?? "",
    r.is_resolved ? "pass" : "fail", r.failure_mode,
    secs(r.agent_started_at, r.agent_ended_at), secs(r.test_started_at, r.test_ended_at),
    m.steps, m.in, m.out, m.cost, m.peak, m.done_ms,
  ].join(","));
}
