"""The board's HTTP side: a JSON API over `index.scan`, and the static page.

    python3 -m bench.board.server --jobs ~/umwelt/bench/terminal_bench/jobs \
        --datasets ~/.cache/harbor-datasets --port 8080 [--token SECRET] [--only 0916-] [--status-cmd CMD]

Everything is computed per request from disk (a scan is ~100 ms for a night's worth of trials),
so a page is never stale and nothing has to be kept in sync. `--token` puts every path under
`/<token>/`, which is the only access control a machine on the open internet gets tonight.
`--status-cmd` is a shell command whose stdout is shown on the overview (spend, load, whatever the
deployment knows that the files do not).
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import subprocess
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from . import index

STATIC = Path(__file__).parent / "static"


def make_handler(
    jobs: list[Path],
    datasets: Path | None,
    token: str,
    only: str | None,
    status_cmd: str | None,
):
    prefix = f"/{token}" if token else ""

    def status() -> dict:
        out: dict = {"now": time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime())}
        try:
            out["load"] = round(os.getloadavg()[0], 1)
        except OSError:
            out["load"] = None
        if status_cmd:
            try:
                out["text"] = subprocess.run(
                    status_cmd,
                    shell=True,
                    capture_output=True,
                    text=True,
                    timeout=20,
                    check=False,
                ).stdout.strip()
            except (OSError, subprocess.SubprocessError) as e:
                out["text"] = f"status command failed: {e}"
        return out

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def send(self, code: int, body: bytes, ctype: str):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def json(self, obj, code=200):
            self.send(code, json.dumps(obj, default=str).encode(), "application/json")

        def do_GET(self):
            u = urlparse(self.path)
            path = u.path
            if prefix:
                if path == prefix:
                    # The page's links are relative, so it has to live under a directory path.
                    self.send_response(302)
                    self.send_header(
                        "Location", prefix + "/" + (("?" + u.query) if u.query else "")
                    )
                    self.end_headers()
                    return
                if not path.startswith(prefix + "/"):
                    return self.send(404, b"not found", "text/plain")
                path = path[len(prefix) :] or "/"
            q = parse_qs(u.query)
            if path.startswith("/api/"):
                return self.api(unquote(path[5:]).rstrip("/"), q)
            # static: "/" → index.html; anything else under static/
            rel = "index.html" if path in ("", "/") else path.lstrip("/")
            f = (STATIC / rel).resolve()
            if not str(f).startswith(str(STATIC.resolve())) or not f.is_file():
                f = (
                    STATIC / "index.html"
                )  # hash routes never reach here, but a deep link should still load the app
            ctype = mimetypes.guess_type(str(f))[0] or "application/octet-stream"
            return self.send(
                200,
                f.read_bytes(),
                ctype
                + (
                    "; charset=utf-8"
                    if ctype.startswith("text/") or "javascript" in ctype
                    else ""
                ),
            )

        def api(self, route: str, q: dict):
            board = index.scan(jobs, datasets, only)
            if route == "board":
                runs = {k: index.as_dict(v) for k, v in board.runs.items()}
                # trials, slimmed: the page needs status, timing, cost per (run, task); the rest is per-trial
                trials = [
                    {
                        "id": t.id,
                        "run": t.run,
                        "task": t.task,
                        "status": t.status,
                        "detail": t.detail,
                        "wall_s": t.wall_s,
                        "agent_s": t.agent_s,
                        "cost_usd": t.cost_usd,
                        "est_cost_usd": t.est_cost_usd,
                        "steps": t.steps,
                        "input_tokens": t.input_tokens,
                        "output_tokens": t.output_tokens,
                        "started": t.started,
                        "finished": t.finished,
                    }
                    for t in board.trials.values()
                ]
                tasks = {
                    k: index.as_dict(v)
                    for k, v in board.tasks.items()
                    if any(k in r.tasks for r in board.runs.values())
                }
                return self.json(
                    {
                        "runs": runs,
                        "trials": trials,
                        "tasks": tasks,
                        "groups": board.groups,
                        "series": board.series,
                        "notes": board.notes,
                        "status": status(),
                    }
                )
            if route.startswith("trial/"):
                tid = route[6:]
                t = board.trials.get(tid)
                if not t:
                    return self.json({"error": "no such trial"}, 404)
                run = board.runs[t.run]
                return self.json(
                    {
                        "trial": index.as_dict(t),
                        "run": index.as_dict(run),
                        "task": index.as_dict(board.tasks.get(t.task))
                        if board.tasks.get(t.task)
                        else None,
                        "transcript": index.transcript(run, t),
                        "verifier": index.verifier_output(t),
                        "result": index._load(Path(t.dir) / "result.json"),
                    }
                )
            if route.startswith("run/"):
                rid = route[4:]
                run = board.runs.get(rid)
                if not run:
                    return self.json({"error": "no such run"}, 404)
                cfg = next(
                    (
                        index._load(d / rid / "config.json")
                        for d in jobs
                        if (d / rid / "config.json").exists()
                    ),
                    None,
                )
                return self.json(
                    {
                        "run": index.as_dict(run),
                        "trials": [
                            index.as_dict(t)
                            for t in board.trials.values()
                            if t.run == rid
                        ],
                        "config": cfg,
                    }
                )
            return self.json({"error": "no such route"}, 404)

    return Handler


def main():
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument(
        "--jobs",
        required=True,
        type=Path,
        action="append",
        help="a jobs directory; repeatable",
    )
    ap.add_argument("--datasets", type=Path, default=None)
    ap.add_argument("--port", type=int, default=8080)
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--token", default="")
    ap.add_argument(
        "--only",
        default=None,
        help="job-name prefix to show, e.g. a campaign's stamp prefix",
    )
    ap.add_argument("--status-cmd", default=None)
    args = ap.parse_args()
    handler = make_handler(
        [j.expanduser() for j in args.jobs],
        args.datasets.expanduser() if args.datasets else None,
        args.token,
        args.only,
        args.status_cmd,
    )
    print(f"board on http://{args.host}:{args.port}/{args.token}")
    ThreadingHTTPServer((args.host, args.port), handler).serve_forever()


if __name__ == "__main__":
    main()
