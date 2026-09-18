"""Price a job's tokens at list price: `cost.py <job dir>…`. The only cost figure that compares
across harnesses — Claude Code prices whatever model it is given as if it were Claude."""

import glob
import json
import sys

PRICES = {"deepseek": (0.15, 0.60), "sonnet": (2, 10), "opus": (5, 25), "haiku": (1, 5)}


def read_json(path):
    with open(path) as f:
        return json.load(f)


for job in sys.argv[1:]:
    inp = out = 0
    n = 0
    model = ""
    for f in glob.glob(job + "/*/result.json"):
        r = read_json(f)
        ar = r.get("agent_result") or {}
        inp += ar.get("n_input_tokens") or 0
        out += ar.get("n_output_tokens") or 0
        n += 1
        model = ((r.get("agent_info") or {}).get("model_info") or {}).get("name", "")
    p_in, p_out = next((v for k, v in PRICES.items() if k in model), (0, 0))
    print(
        f"  {job.split('-', 2)[2]:12s} {n} trials · in {inp / 1e6:5.1f}M out {out / 1e6:4.2f}M · ${(inp * p_in + out * p_out) / 1e6:.2f}"
    )
