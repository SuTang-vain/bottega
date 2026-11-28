"""PrefEval's explicit preferences as questions the LongMemEval drivers can live through.

    python3 -I prefeval.py <PrefEval checkout> <out dir> --topics travel_restaurant,lifestyle_dietary --per-topic 1 \
        --before 5 --after 100

PrefEval (ICLR 2025) states a preference, inserts unrelated turns from real
chats (LMSYS), then asks for a recommendation the preference should shape. Its
own runs hand a model the whole conversation at once, the unrelated turns with
the replies they had. Here the person says each turn and the agent answers it
itself, so the conversation is the agent's own; the preference is said after
`--before` of them rather than first, since a runtime may keep the opening
message apart from the rest; then `--after` more, then the question. The
unrelated turns are the same, in the same order, for every question, as in
PrefEval.

Writes `<topic>-<n>.json` per question (the drivers' `messages`), and
`index.json` beside them.
"""

import argparse
import json
import os
import random


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("data")
    parser.add_argument("out")
    parser.add_argument("--topics", required=True)
    parser.add_argument("--per-topic", type=int, default=1)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--before", type=int, default=5)
    parser.add_argument("--after", type=int, default=100)
    args = parser.parse_args()
    with open(os.path.join(args.data, "benchmark_dataset", "filtered_inter_turns.json")) as handle:
        pool = json.load(handle)
    turns = [m["content"] for c in pool for m in c["conversation"] if m["role"] == "user"]
    assert args.before + args.after <= len(turns), f"the pool has {len(turns)} turns"
    rng = random.Random(args.seed)
    os.makedirs(args.out, exist_ok=True)
    index = []
    for topic in args.topics.split(","):
        with open(os.path.join(args.data, "benchmark_dataset", "explicit_preference", f"{topic}.json")) as handle:
            tasks = json.load(handle)
        for n in sorted(rng.sample(range(len(tasks)), args.per_topic)):
            task = tasks[n]
            messages = turns[: args.before] + [task["preference"]] + turns[args.before : args.before + args.after]
            qid = f"{topic}-{n}"
            q = {
                "question_id": qid,
                "question_type": "prefeval",
                "question": task["question"],
                "question_date": "",
                "answer": task["preference"],
                "explanation": task["explanation"],
                "haystack_dates": [],
                "haystack_sessions": [[] for _ in messages],
                "messages": messages,
            }
            with open(os.path.join(args.out, f"{qid}.json"), "w") as handle:
                json.dump(q, handle, ensure_ascii=False)
            after = sum(len(m) for m in messages[args.before + 1 :])
            index.append({"id": qid, "kind": topic, "sessions": len(messages), "after": after})
            print(f"{qid:<34} {len(messages)} messages · preference: {task['preference'][:70]}")
    with open(os.path.join(args.out, "index.json"), "w") as handle:
        json.dump(index, handle, indent=1)


if __name__ == "__main__":
    main()
