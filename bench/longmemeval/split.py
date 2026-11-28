"""Take questions out of a LongMemEval file, one JSON file each, for the drivers to read.

    python3 -I split.py <longmemeval_s_cleaned.json> <out dir> --pick 1 --seed 0   # one question of every kind
    python3 -I split.py <longmemeval_m_cleaned.json> <out dir> --ids 0a995998,...    # these questions
    python3 -I split.py <longmemeval_s_cleaned.json> <out dir> --kind single-session-assistant  # every one of a kind

A kind is the question type, and abstention (`_abs` in the id) is a kind of its
own. `--pick N` takes N of each kind with a seeded shuffle, so a pilot sees every
kind and a rerun takes the same ones. Writes `<question_id>.json` and, beside it,
`index.json`: the ids, kinds and haystack sizes, and how far back the answer
is — the characters of haystack after the last session that holds it, which
is what a runtime has read since and may have compacted away.
"""

import argparse
import json
import os
import random


def kind(q):
    return q["question_type"] + ("_abs" if "_abs" in q["question_id"] else "")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("data")
    parser.add_argument("out")
    parser.add_argument("--pick", type=int)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--ids")
    parser.add_argument("--kind")
    args = parser.parse_args()
    with open(args.data) as handle:
        questions = json.load(handle)
    if args.kind:
        chosen = [q for q in questions if kind(q) == args.kind]
    elif args.ids:
        wanted = args.ids.split(",")
        chosen = [q for q in questions if q["question_id"] in wanted]
    else:
        rng = random.Random(args.seed)
        by_kind = {}
        for q in questions:
            by_kind.setdefault(kind(q), []).append(q)
        chosen = []
        for name in sorted(by_kind):
            pool = by_kind[name][:]
            rng.shuffle(pool)
            chosen += pool[: args.pick]
    os.makedirs(args.out, exist_ok=True)
    index = []
    for q in chosen:
        with open(os.path.join(args.out, f"{q['question_id']}.json"), "w") as handle:
            json.dump(q, handle, ensure_ascii=False)
        chars = sum(len(turn["content"]) for session in q["haystack_sessions"] for turn in session)
        sizes = [sum(len(turn["content"]) for turn in session) for session in q["haystack_sessions"]]
        held = [i for i, sid in enumerate(q["haystack_session_ids"]) if sid in q["answer_session_ids"]]
        after = sum(sizes[max(held) + 1 :]) if held else None
        index.append(
            {
                "id": q["question_id"],
                "kind": kind(q),
                "sessions": len(q["haystack_sessions"]),
                "chars": chars,
                "after": after,
            }
        )
    with open(os.path.join(args.out, "index.json"), "w") as handle:
        json.dump(index, handle, indent=1)
    for row in index:
        back = "?" if row["after"] is None else f"{row['after']:,}"
        print(f"{row['id']:<24} {row['kind']:<34} {row['sessions']:>4} sessions {row['chars']:>10,} chars, {back} after")


if __name__ == "__main__":
    main()
