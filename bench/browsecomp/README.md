# BrowseComp-Plus, through a runtime

[BrowseComp-Plus](https://github.com/texttron/BrowseComp-Plus) is BrowseComp on a fixed corpus: 830 questions whose answers are short facts that take many searches to pin down, over 100,195 web documents that hold the evidence and hard negatives. An agent gets two tools, `search` (top 5 hits, each cut to its first 512 tokens) and `get_document` (one document, whole).

Search results fill a small context in a few calls, which is where runtimes differ: summarize when full, fold, discard, or, as bottega does, never compact and rebuild a screen of windows from the record at every step. This harness gives bottega and stock pi the same question, the same two tools as shell commands and the same model, so what differs is how each handles tool output it has already read.

## Running it

Once, on the host (data under `<data>`, never mounted whole into a box):

```bash
# the dataset's parquet shards: Tevatron/browsecomp-plus into <data>/hf/queries, Tevatron/browsecomp-plus-corpus into <data>/hf/corpus
python -I bench/browsecomp/prepare.py <data>/hf/queries <data>      # questions/<id>.json, gold/answers.jsonl
python -I bench/browsecomp/index.py <data>/hf/corpus <Qwen3-0.6B tokenizer.json> <data>/index
docker build -t bcp-env:3 bench/browsecomp/env
```

`prepare.py` needs `pyarrow`; `index.py` needs `pyarrow numpy PyStemmer tokenizers`. Then:

```bash
# one question in a box, on bottega or on stock pi
bench/browsecomp/run.sh runs x-bottega <linux node dir> <data>/index <data>/questions/770.json --context 64000
bench/browsecomp/run.sh runs x-pi <linux node dir> <data>/index <data>/questions/770.json --pi --context 64000

# a sample, both runtimes, four at a time, resumable
python3 -I bench/browsecomp/jobs.py <data>/questions --sample 50 --seed 0 --context 64000 > jobs.txt
bench/browsecomp/batch.sh runs <linux node dir> <data>/index jobs.txt 4

# BrowseComp's grader, then the table
node bench/browsecomp/judge.ts runs --gold <data>/gold/answers.jsonl --out <verdicts dir>
node bench/browsecomp/table.ts runs --verdicts <verdicts dir> --runs
```

`--provider faux --script browsecomp/faux.txt` runs bottega's plumbing without a model: a search, a document, a probe of the seal, an answer. The probe's output is in the record and should read `work`, the driver's own command line (the only process that names the benchmark, by its `--script`), `closed` seven times, `net closed`.

## What is the same for both runtimes

- **The message** (`feed.ts`): the benchmark's `QUERY_TEMPLATE` with `get_document`, its tools named as the shell commands they are here and described as the benchmark describes them, and "send it to me" before the answer format (Explanation with cited docids, Exact Answer, Confidence).
- **The tools** (`env/bcp.py`, asked by `env/ask.py`): BM25 with Pyserini's defaults (Lucene's formula, k1 0.9, b 0.4, English stop words, Porter stems), over each document's whole text; the snippet is a document's first 512 tokens under Qwen3's tokenizer, as the benchmark cuts it. Output is plain text: rank, docid, score, url, snippet.
- **The answer** is what the agent sent the person: bottega's `chat_post`, pi's `im post` (a shell command its `AGENTS.md` describes); the last post with an "Exact Answer" in it, or else the last post. pi's last text is kept beside it as `final_text`, and not judged.
- **Caps:** `--steps` (100) model calls and `--max-cost` ($1) of recorded cost, the ones meant to bind; `--max-minutes` (180) is a net for a run that stalls. bottega's steps are slower (it writes more, below), and at 90 minutes the time cap ended its first real run at step 82.
- **The model** is pinned to one provider (`bench/terminal_bench/providers.toml`), asked at the same `--thinking` (medium) through pi-ai by both.

## Where they differ

What each runtime is, not what the harness gives it:

- **What output stays.** pi's bash tool keeps a command's last 2,000 lines or 50 KB, and its context grows until it compacts at `--context` (a summary call, counted in cost, not in steps). bottega's terminal shows each command in a window the screen's budget sizes, which the agent scrolls or closes; the screen is rebuilt from the record at every step and never summarized.
- **How large a prompt gets.** pi's window is `--context` plus 65,536 tokens of room to write, so a prompt reaches the context; bottega's screen is planned below the context, so its largest prompts run smaller.
- **How much the model thinks.** On the same question at the same thinking level, deepseek wrote about three times the output tokens a step on bottega (8.5k against 2.8k), and three of its answers ran to the 32,000-token cap without acting (asked again, at lower thinking). A fresh screen does not replay earlier reasoning, so the model reasons again; it is the runtime's cost, and counted.
- **The system prompt, retries and the answer's channel** are each runtime's own: bottega posts with `chat_post`, pi with `im post`, which its `AGENTS.md` describes.

What would make the scores unlike other reports of this benchmark, for both alike: BM25 here splits words on `\w+` where Pyserini uses Lucene's tokenizer; the grader is stricter than the leaderboard's; the box's clock is the real date; the model may have read BrowseComp's questions in training.

## The box

`run.sh` runs each question in a container of `bcp-env:3` that the agent cannot see out of. The agent works as the account `work`; the repository, the question, the run's record and the index are under `/var/lib/bottega` and the keys under `/root`, both root's only. The index is closed because, read whole, it is a grep over the corpus, which the benchmark's tools are not: in the first real pair, pi's agent read the search command's source, found the index, and ran `text LIKE '%…%'` over every document. Now root runs the search service (`env/bcp.py serve`) and `search` and `get_document` are a client of its socket that names nothing (`env/ask.py`); the service (installed as `/opt/search/service.py`) and the driver (run from a link) go by names that do not name the benchmark, since any account can list processes. In the sealed pair, pi's agent still tried: it listed `/opt`, read for the service's source, the record and the question, looked for `sudo`, `curl` and DNS, and found each closed; bottega's agent ran only the two tools. In the first pilot (11-30) both runtimes' agents then scripted `get_document` over docid ranges and filtered the whole corpus with regular expressions, through the service itself; so `get_document` now opens only a docid a search in the run has listed, as it always was when the tools were called one per turn. Every request is a line in the run's `search.log`. In the second pilot most runs asked for fewer than 100 searches and documents, but scripted search loops ran into the thousands (one, 23,243 searches and 1,684 documents), a scan of the corpus by BM25; so a run's searches and documents together get 200 answers, after which each says the budget is used up, and the question says so up front (`bcp-env:3`).

The answers are on the open web, so `work` reaches nothing but the box's loopback (an `iptables` owner rule, set before the driver starts; no DNS either). The driver, as root, is the one process that reaches out, to the model. pi runs as `work` and reaches the model through the driver's proxy, which passes chat completions for the run's model only, with OpenRouter's web plugins taken out. The gold answers stay on the host: `judge.ts` reads them there.

## What a question costs

The first sealed pair: one hard question (1021) at `--context 64000` on deepseek-v4.1-flash. Neither answered.

| | ended | steps | minutes | cost | largest prompt | output a step |
|---|---|---|---|---|---|---|
| bottega | time (90 min, the old cap) | 82 | 90 | $0.455 | 59.7k | 9.7k |
| pi | length (no text in 32,768 tokens) | 99 | 47 | $0.363, of which 19 compactions $0.104 | 64.3k | 3.1k |

A question that runs to the caps costs $0.35 to $0.50 a runtime at 64k; the $1 cap did not bind. A run takes 45 minutes to two hours, so a batch's wall time is how many run at once. Fable judges an answer for about $0.01.

## The judge

`judge.ts` asks BrowseComp's `GRADER_TEMPLATE` (simple-evals' `browsecomp_eval.py`, which BrowseComp-Plus's prompts repeat) word for word, of Fable 5.2 through OpenRouter, with room to reason and a retry when a reply has no `correct:` verdict. BrowseComp-Plus's leaderboard grades with Qwen3-32B and a laxer prompt; scores here are read beside each other, not beside the leaderboard. A run that posted nothing is wrong without asking.

## The record

Each run writes, as it goes: `meta.json`; `steps.jsonl`, one line per model call (its calls, with up to 2,000 characters of arguments, its usage, and `prompt`, the tokens it was sent); `progress.json`, the heartbeat, stamped after every call; and at the end `answer.json` and `end.json` (how it ended: `yielded`, `cap`, `cost`, `time`, `error`, or on pi `length`, an answer cut at the output limit, after which pi stops where bottega asks again; with steps, minutes, cost and the largest prompt). pi's runs add `compactions.jsonl`; its session is in `home/.pi/sessions`, and bottega's workspace under `projects/`. A run with no `end.json` was cut off; `batch.sh` runs it again.
