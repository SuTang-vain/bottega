"""Price a job's tokens at list: `cost.py <job dir>…`. The only cost figure that compares
across harnesses — Claude Code prices whatever model it is given as if it were Claude."""

import glob
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import providers  # noqa: E402

for job in sys.argv[1:]:
    inp = out = cache = 0
    n = 0
    model = ""
    for f in glob.glob(job + "/*/result.json"):
        with open(f) as handle:
            r = json.load(handle)
        ar = r.get("agent_result") or {}
        inp += ar.get("n_input_tokens") or 0
        out += ar.get("n_output_tokens") or 0
        cache += ar.get("n_cache_tokens") or 0
        n += 1
        model = providers.of_record((r.get("agent_info") or {}).get("model_info"))
    cost = providers.list_cost(model, inp, out, cache)
    print(
        f"  {job.split('-', 2)[2]:12s} {n} trials · in {inp / 1e6:5.1f}M out {out / 1e6:4.2f}M · "
        + (f"${cost:.2f}" if cost is not None else f"unpriced ({model or 'no model'})")
    )
