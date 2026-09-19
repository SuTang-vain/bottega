"""Where bottega's runs lost their time and steps, over every trial of the full 2.1 run — the harness's
frictions, not the tasks': how runs ended, refused/failed actions by kind, re-reads of what was on
screen, long single actions, provider stalls."""

import collections
import glob
import json
import os
import re
import statistics as st


def read_text(path, **kw):
    """A file's contents, closed behind it."""
    with open(path, errors="replace", **kw) as f:
        return f.read()


JOBS = os.path.expanduser("~/umwelt/bench/terminal_bench/jobs/0918-080856-blit-r3")
ends = collections.Counter()
errkinds = collections.Counter()
tools = collections.Counter()
rereads = 0
reads = 0
long_actions = []
stalls = 0
steps_all = []
refused_first = 0
solved_ok = 0
passed = set()
notes_total = 0
for t in sorted(glob.glob(JOBS + "/*/")):
    name = os.path.basename(t.rstrip("/")).split("__")[0]
    log = t + "agent/bottega.log"
    if not os.path.exists(log):
        continue
    txt = read_text(log)
    m = re.search(r'"outcome":"([^"]*)","steps":(\d+)', txt)
    if m:
        ends[m.group(1).split(":")[0]] += 1
        steps_all.append(int(m.group(2)))
    else:
        ends["killed (no result line)"] += 1
    if os.path.exists(t + "verifier/reward.txt") and read_text(t + "verifier/reward.txt").strip() == "1":
        passed.add(name)
    for line in txt.splitlines():
        mm = re.match(r"· (\w+) → (.*)", line)
        if not mm:
            continue
        tool, note = mm.groups()
        tools[tool] += 1
        notes_total += 1
        if re.search(
            r"failed|rejected|refused|not yet|no such|not in |Validation failed|cannot be closed|nothing called",
            note,
        ):
            kind = re.sub(r"[^a-z ]", "", note.lower())[:38].strip()
            errkinds[f"{tool}: {kind}"] += 1
        if tool == "read":
            reads += 1
    # re-reads: same read args in consecutive steps
    seen = (
        collections.Counter(
            re.findall(
                r'read\((\{"path":"[^"]+"\})',
                read_text(t + "agent/trajectory/script.txt"),
            )
        )
        if os.path.exists(t + "agent/trajectory/script.txt")
        else collections.Counter()
    )
    rereads += sum(v - 1 for v in seen.values() if v > 1)
    refused_first += txt.count("not yet: read the statement again")
    solved_ok += txt.count("solved; the run is over")
    stalls += txt.count("inference failed")
    tr = t + "agent/trajectory/trace.jsonl"
    if os.path.exists(tr):
        for l in read_text(tr).splitlines():
            e = json.loads(l)
            if e.get("ms", 0) > 300000:
                long_actions.append(
                    (
                        name,
                        e["step"],
                        round(e["ms"] / 60000, 1),
                        [a.get("tool") for a in e.get("actions", [])],
                    )
                )
print("runs:", sum(ends.values()), "· passed:", len(passed))
print("endings:", dict(ends))
print(f"steps: median {st.median(steps_all):.0f} max {max(steps_all)}")
print("tool calls:", dict(tools.most_common(12)))
print("actions refused/failed (top):")
[print(f"  {c:4d}  {k}") for k, c in errkinds.most_common(18)]
print("re-reads of an already-read path:", rereads, "of", reads, "reads")
print(
    "first-solved refusals:",
    refused_first,
    "· accepted solved:",
    solved_ok,
    "· inference retries logged:",
    stalls,
)
print("single steps over 5 min:", len(long_actions))
[print("  ", x) for x in sorted(long_actions, key=lambda x: -x[2])[:12]]
