# LongMemEval, lived through

[LongMemEval](https://github.com/xiaowu0162/LongMemEval) (ICLR 2025) asks a chat assistant about its own past conversations with a user: 500 questions, each with a haystack of past sessions, a few of which hold the answer. The benchmark's own runs put the whole haystack into one prompt, or into a retrieval store.

Here the haystack is lived through instead. Each past conversation arrives as one dated message from the person, into one long session, and the agent answers it as it would any message. The question comes last. What the agent still has of a conversation it read hundreds of messages ago is up to its runtime: bottega's screen and notes, or pi's transcript and compaction. That is what this measures.

## Running it

```bash
# take questions out of the dataset: one of every kind, or named ones
python3 -I bench/longmemeval/split.py longmemeval_s_cleaned.json questions/s --pick 1 --seed 0
python3 -I bench/longmemeval/split.py longmemeval_m_cleaned.json questions/m --ids 9ee3ecd6

# one question in a container, on bottega or on stock pi
bench/longmemeval/run.sh runs x-bottega <linux node dir> questions/s/9ee3ecd6.json --context 32000
bench/longmemeval/run.sh runs x-pi <linux node dir> questions/s/9ee3ecd6.json --pi --context 32000

# many, eight at a time, resumable
bench/longmemeval/batch.sh runs <linux node dir> jobs.txt 8

# the benchmark's judge, then the table
node bench/longmemeval/judge.ts runs --out <verdicts dir>
```

`--provider faux --sessions 3` runs the plumbing without a model.

## What is the same for both runtimes

- **The messages** (`feed.ts`): a past conversation is handed over with its date, "I was the user, you were the assistant", and a request for a one-line acknowledgement. The question comes with the benchmark's question date.
- **The answer** is what the agent sent the person after the question: bottega's `chat_post`, pi's `im post` (a shell command its `AGENTS.md` describes). Text written anywhere else reaches nobody, on both.
- **Caps:** `--ack-steps` (8) model calls on a past conversation, `--steps` (30) on the question, and `--max-cost` dollars of recorded cost for the run.
- **The model** is pinned to one provider (`bench/terminal_bench/providers.toml`). For DeepSeek flash on DeepInfra, the recorded cost matched OpenRouter's bill exactly (`../longrun/billed.ts`).

## The judge

`judge.ts` uses the benchmark's `get_anscheck_prompt` word for word, with GPT-4o 2024-08-06 at temperature 0, so the scores can be read beside the paper's.

## The record

Each run writes, as it goes:

- `meta.json`: the question, model, context and commit.
- `steps.jsonl`: one line per model call.
- `messages.jsonl`: one line per message, with what it took and what the agent posted.
- `progress.json`: stamped after every message.
- At the end, `answer.json` and `end.json`.

A run with no `end.json` was cut off; `batch.sh` runs it again.
