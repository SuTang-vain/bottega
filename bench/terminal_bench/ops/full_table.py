"""The per-task matrix of one comparison with harness errors set apart: `full_table.py bottega=<job>[,<make-up job>…] pi=… …`.
A trial is a pass, a fail, a grader that could not reach the network, or another harness exception;
the comparison stands on the tasks every arm finished cleanly."""

import collections
import glob
import json
import os
import re
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import providers  # noqa: E402

JOBS = os.path.expanduser(os.environ.get("BENCH_JOBS", "~/umwelt/bench/terminal_bench/jobs"))
GRADER_OFFLINE = re.compile(
    r"No matching distribution|Could not find a version|NewConnectionError|Temporary failure in name resolution"
    r"|Network is unreachable|Unable to connect to |Could not connect to |java\.net\.ConnectException|UnknownHostException"
    r"|Could not resolve host|Could not GET |Failed to connect to |Couldn.t connect to server"
)
TESTS_RAN = re.compile(
    r"platform linux --|\d+ passed|\d+ failed|PASSED |FAILED |=== SCRIPT FINISHED|tests completed"
)
AGENT_FAULT = {"AgentTimeoutError", "RewardFileNotFoundError", "VerifierTimeoutError"}


def read_text(path):
    with open(path, errors="replace") as f:
        return f.read()


def iso(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def status(t):
    r = json.loads(read_text(t + "/result.json"))
    reward = ((r.get("verifier_result") or {}).get("rewards") or {}).get("reward")
    exc = (r.get("exception_info") or {}).get("exception_type", "")
    ae = r.get("agent_execution") or {}
    mins = (iso(ae["finished_at"]) - iso(ae["started_at"])) / 60 if ae.get("finished_at") else 0
    v = t + "/verifier/test-stdout.txt"
    txt = read_text(v)[-8000:] if os.path.exists(v) else ""
    if reward:
        s = "pass"
    elif GRADER_OFFLINE.search(txt) and not TESTS_RAN.search(txt):
        s = "grader-offline"
    elif exc and exc not in AGENT_FAULT:
        s = "harness:" + exc
    else:
        s = "fail"
    ar = r.get("agent_result") or {}
    model = providers.of_record((r.get("agent_info") or {}).get("model_info"))
    return (
        s,
        mins,
        ar.get("n_input_tokens") or 0,
        ar.get("n_output_tokens") or 0,
        ar.get("n_cache_tokens") or 0,
        model,
    )


# `arm=job,job,…`: later jobs are make-ups, and their trials replace the earlier ones for a task.
arms = {a: js.split(",") for a, js in (x.split("=", 1) for x in sys.argv[1:])}
table = collections.defaultdict(dict)
cost = collections.defaultdict(lambda: [0, 0, 0])
model_of = collections.defaultdict(str)
for a, jobs in arms.items():
    for j in jobs:
        for t in glob.glob(f"{JOBS}/{j}/*/"):
            if not os.path.exists(t + "result.json"):
                continue
            n = os.path.basename(t.rstrip("/")).split("__")[0]
            s, m, i, o, c, model = status(t.rstrip("/"))
            table[n][a] = (s, m)
            cost[a][0] += i
            cost[a][1] += o
            cost[a][2] += c
            model_of[a] = model_of[a] or model
tasks = sorted(table)


def ok(s):
    return s == "pass"


def bad(s):
    return s not in ("pass", "fail")


common = [n for n in tasks if all(a in table[n] and not bad(table[n][a][0]) for a in arms)]
print(f"tasks graded: {len(tasks)} · clean for every arm: {len(common)}")
for a in arms:
    p = sum(1 for n in common if ok(table[n][a][0]))
    allp = sum(1 for n in tasks if a in table[n] and ok(table[n][a][0]))
    h = [n for n in tasks if a in table[n] and bad(table[n][a][0])]
    rate = 100 * p / len(common) if common else 0
    print(
        f"  {a:12s} {p}/{len(common)} on common ({rate:.0f}%) · {allp}/{len(tasks)} overall · harness-error trials: {len(h)} {h}"
    )
print(
    "cost at list price:",
    {
        a: (
            round(v, 2)
            if (v := providers.list_cost(model_of[a], c[0], c[1], c[2])) is not None
            else "unpriced"
        )
        for a, c in cost.items()
    },
)
print("\nper task (✓ pass ✗ fail ! harness/grader), minutes:")
for n in tasks:
    row = []
    for a in arms:
        if a in table[n]:
            s, m = table[n][a]
            row.append(f"{'✓' if ok(s) else '✗' if s == 'fail' else '!'} {m:3.0f}m")
        else:
            row.append("  –  ")
    print(f"  {n:34s} {'  '.join(row)}")
names = list(arms)
if len(names) >= 2:
    a, b = names[0], names[1]
    print(
        f"\n{a} failed, {b} passed:",
        [n for n in common if table[n][b][0] == "pass" and table[n][a][0] == "fail"],
    )
    print(
        f"{a} passed, {b} failed:",
        [n for n in common if table[n][a][0] == "pass" and table[n][b][0] == "fail"],
    )
