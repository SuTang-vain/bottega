"""A jobs file for `batch.sh`: questions × runtimes × contexts, one line each.

    python3 -I bench/browsecomp/jobs.py <questions dir> --sample 50 --seed 0 --context 64000 > jobs.txt
    python3 -I bench/browsecomp/jobs.py <questions dir> --ids 770,1024 --context 32000,64000 -- --steps 150

A sample is drawn from the sorted question ids with the seed, so the same
arguments name the same questions, and a larger sample with the same seed
starts with the smaller one's. Each question's runs are next to each other
(every runtime, every context), so a batch cut short has compared what it ran.
Flags after `--` go to every run.
"""

import argparse
import os
import random
import sys

SHORT = {"bottega": "", "pi": "--pi"}


def main() -> None:
    argv = sys.argv[1:]
    extra: list[str] = []
    if "--" in argv:
        at = argv.index("--")
        argv, extra = argv[:at], argv[at + 1 :]
    parser = argparse.ArgumentParser()
    parser.add_argument("questions")
    parser.add_argument("--sample", type=int)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--ids")
    parser.add_argument("--arms", default="bottega,pi")
    parser.add_argument("--context", default="64000")
    args = parser.parse_args(argv)
    questions = os.path.abspath(args.questions)

    ids = sorted(
        (f[:-5] for f in os.listdir(questions) if f.endswith(".json")),
        key=lambda s: (len(s), s),
    )
    if args.ids:
        wanted = args.ids.split(",")
        missing = [i for i in wanted if i not in ids]
        if missing:
            sys.exit(f"no such questions: {', '.join(missing)}")
        ids = wanted
    elif args.sample:
        random.Random(args.seed).shuffle(ids)
        ids = ids[: args.sample]
    arms = args.arms.split(",")
    for arm in arms:
        if arm not in SHORT:
            sys.exit(f"no runtime {arm} (have: {', '.join(SHORT)})")
    for qid in ids:
        for context in args.context.split(","):
            for arm in arms:
                flags = " ".join(
                    f for f in [SHORT[arm], f"--context {context}", *extra] if f
                )
                print(
                    f"{arm}-{int(context) // 1000}k-{qid} {questions}/{qid}.json {flags}"
                )


if __name__ == "__main__":
    main()
