"""The runner's CSV from job directories that already exist: `csv_of_jobs.py out.csv label=<job dir> …`.

For a run whose runner did not get to write it — killed, or a make-up assembled by hand
— so every run on record has the same rows. `--drop task,task` leaves named trials out,
for a job that ended on a provider fault and holds trials that never ran."""

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import bench  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("csv")
ap.add_argument("jobs", nargs="+", metavar="LABEL=DIR")
ap.add_argument("--drop", default="", help="task names to leave out, comma-separated")
args = ap.parse_args()
drop = {t for t in args.drop.split(",") if t}
runs = []
for spec in args.jobs:
    label, _, path = spec.partition("=")
    run = bench.AgentRun(label)
    run.trials = [t for t in bench.collect(Path(path), label) if t.task.split("/")[-1] not in drop]
    runs.append(run)
bench.write_csv(runs, Path(args.csv))
print(f"{args.csv}: " + ", ".join(f"{r.label} {len(r.trials)} trials" for r in runs))
