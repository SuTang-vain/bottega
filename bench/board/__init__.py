"""The bench board: Harbor job directories as an evaluation record, and a page over it.

    python3 -m bench.board.server --jobs <jobs dir> --datasets <harbor datasets dir> --port 8080

Runs, trials and comparisons are read off disk on every request, so the page is as current as
the files and nothing has to be written for it. Annotations — a run that was discarded and why, an
arm stopped mid-run, a name for a group of runs — live in `board-notes.json` beside the jobs.
"""
