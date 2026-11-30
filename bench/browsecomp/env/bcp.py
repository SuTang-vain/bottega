#!/usr/local/bin/python3 -I
"""BrowseComp-Plus's two tools, over a BM25 index of its corpus, as a service the box's commands ask.

    bcp.py serve        answer `search` and `get_document` on a Unix socket, over $BCP_INDEX

In the box, root starts the service over an index the agent's account cannot
read; read directly, the index is a grep over the whole corpus, which the
benchmark's tools are not, and an agent given the files used it. The commands
are `ask.py`, installed as `search` and `get_document`: they hold nothing and
name nothing, and this file is root's, so the agent's account reads no more of
the harness than the tools' output. `index.py` builds the index on the host
and shares `analyze` with this file.

BM25 as Pyserini's defaults, which BrowseComp-Plus's own BM25 runs use: Lucene's
scoring, k1 0.9, b 0.4, English stop words, Porter stems. The snippet is the
document's first 512 tokens under Qwen3's tokenizer, as the benchmark's search
tool cuts it; where it ends is computed once, at indexing.

`get_document` opens only a docid that a search in this run has listed. The
benchmark's agent calls its tools one per turn, so a docid it could open was
always one a search gave it; here the tools are shell commands, and in the
first pilot both runtimes' agents scripted `get_document` over docid ranges
(0, 1, 2, …) and filtered the whole corpus with regular expressions — a grep
over the corpus again, through the front door. Searches in a loop stay open:
each still returns BM25's top five. One service runs per box, so "this run"
is the service's own memory. Each request is one line on stdout (the run's
`search.log`), so a run's search and document counts can be read afterwards.

Searches in a loop are bounded too: a run's searches and `get_document`s
together get BUDGET answers, and after that each prints that the budget is
spent and to answer with what was found. In the second pilot most runs asked
for fewer than 100, while scripted loops ran into the thousands (one, 23,243
searches and 1,684 documents) — a scan of the corpus by BM25 rather than by
regular expression. The question tells the agent the budget. A refused
`get_document` counts: a request is a request.
"""

import json
import os
import re
import sqlite3
import sys
import threading
import time

K = 5
INDEX = os.environ.get("BCP_INDEX", "/var/lib/bottega/index")
SOCKET = os.environ.get("SEARCH_SOCKET", "/run/search/socket")

# Lucene's English stop words (EnglishAnalyzer.ENGLISH_STOP_WORDS_SET).
STOP = frozenset(
    "a an and are as at be but by for if in into is it no not of on or such that the "  # noqa: SIM905
    "their then there these they this to was will with".split()
)
WORD = re.compile(r"\w+", re.UNICODE)


def stemmer():
    import Stemmer

    return Stemmer.Stemmer("porter")


def words(text: str) -> list[str]:
    """Lowercased words of a text, without the stop words: what is stemmed."""
    return [w for w in WORD.findall(text.lower()) if w not in STOP]


def analyze(text: str, stem=None) -> list[str]:
    """A text's terms, as the index holds them."""
    stem = stem or stemmer()
    return stem.stemWords(words(text))


def connect(name: str) -> sqlite3.Connection:
    # immutable: the mount is read-only, and nothing writes it while a run reads.
    return sqlite3.connect(
        f"file:{os.path.join(INDEX, name)}?mode=ro&immutable=1", uri=True
    )


def search(query: str, k: int = K) -> list[dict]:
    import numpy as np

    with open(os.path.join(INDEX, "meta.json")) as f:
        meta = json.load(f)
    terms = analyze(query)
    if not terms:
        return []
    postings = connect("postings.sqlite")
    scores = np.zeros(meta["docs"], dtype=np.float32)
    # A term the query repeats counts as often as it is said, as Lucene's query parser has it.
    for term in set(terms):
        row = postings.execute(
            "SELECT docs, weights FROM terms WHERE term = ?", (term,)
        ).fetchone()
        if row:
            docs = np.frombuffer(row[0], dtype=np.int32)
            scores[docs] += np.frombuffer(row[1], dtype=np.float32) * terms.count(term)
    hits = np.flatnonzero(scores)
    if hits.size > k:
        hits = hits[np.argpartition(-scores[hits], k - 1)[:k]]
    # Ties go to the lower internal number, as Lucene's go to the lower doc id.
    hits = sorted(hits.tolist(), key=lambda n: (-float(scores[n]), n))
    docs = connect("docs.sqlite")
    out = []
    for n in hits:
        docid, url, snippet = docs.execute(
            "SELECT docid, url, substr(text, 1, snippet_end) FROM docs WHERE n = ?",
            (n,),
        ).fetchone()
        out.append(
            {
                "docid": docid,
                "score": round(float(scores[n]), 4),
                "url": url,
                "snippet": snippet,
            }
        )
    return out


def get_document(docid: str) -> dict | None:
    row = (
        connect("docs.sqlite")
        .execute("SELECT docid, url, text FROM docs WHERE docid = ?", (docid,))
        .fetchone()
    )
    return {"docid": row[0], "url": row[1], "text": row[2]} if row else None


#: Docids the run's searches have listed: the only ones `get_document` opens.
LISTED: set[str] = set()
LOCK = threading.Lock()
#: Searches and documents a run may ask for, together.
BUDGET = 200
ASKED = 0
SPENT = f"this question's {BUDGET} searches and documents are used up: answer with what you have found\n"


def spend() -> bool:
    """Count one request against the run's budget: False once it is spent."""
    global ASKED
    with LOCK:
        if ASKED >= BUDGET:
            return False
        ASKED += 1
        return True


def log(entry: dict) -> None:
    with LOCK:
        print(json.dumps({"at": round(time.time(), 3), **entry}), flush=True)


def answer(tool: str, args: list[str]) -> tuple[int, str]:
    """What a command prints, and its exit code."""
    if tool == "search":
        query = " ".join(args).strip()
        if not query or query in ("-h", "--help"):
            return 2, (
                'usage: search "<query>"   — the top 5 documents: docid, score, url, '
                "and the first 512 tokens\n"
            )
        if not spend():
            log({"tool": "search", "query": query, "spent": True})
            return 1, SPENT
        hits = search(query)
        with LOCK:
            LISTED.update(str(hit["docid"]) for hit in hits)
        log({"tool": "search", "query": query, "hits": [str(hit["docid"]) for hit in hits]})
        if not hits:
            return 0, "no documents match\n"
        out = []
        for rank, hit in enumerate(hits, 1):
            out.append(f"[{rank}] docid: {hit['docid']}  score: {hit['score']}\n")
            if hit["url"]:
                out.append(f"url: {hit['url']}\n")
            out.append(f"{hit['snippet'].strip()}\n\n")
        return 0, "".join(out)
    if tool == "get_document":
        if len(args) != 1 or args[0] in ("-h", "--help"):
            return 2, "usage: get_document <docid>   — the whole document\n"
        docid = args[0].strip()
        if not spend():
            log({"tool": "get_document", "docid": docid, "spent": True})
            return 1, SPENT
        with LOCK:
            listed = docid in LISTED
        log({"tool": "get_document", "docid": docid, "listed": listed})
        if not listed:
            return 1, f"no document {docid} among those your searches listed: open a docid a search returned\n"
        doc = get_document(docid)
        if not doc:
            return 1, f"no document {docid}\n"
        url = f"url: {doc['url']}\n" if doc["url"] else ""
        return 0, f"docid: {doc['docid']}\n{url}\n{doc['text']}\n"
    return 2, "call this as `search` or `get_document`\n"


def serve() -> None:
    """Answer the commands on the socket, as whoever can read the index."""
    import socketserver

    class Handler(socketserver.StreamRequestHandler):
        def handle(self) -> None:
            try:
                request = json.loads(self.rfile.readline())
                code, out = answer(
                    str(request["tool"]), [str(a) for a in request["args"]]
                )
            except (ValueError, KeyError, TypeError) as error:
                # A request that is not one is the asker's to fix, and the service goes on.
                code, out = 2, f"bad request: {error}\n"
            self.wfile.write(json.dumps({"code": code, "out": out}).encode() + b"\n")

    os.makedirs(os.path.dirname(SOCKET), mode=0o755, exist_ok=True)
    if os.path.exists(SOCKET):
        os.unlink(SOCKET)
    server = socketserver.ThreadingUnixStreamServer(SOCKET, Handler)
    os.chmod(SOCKET, 0o666)
    server.serve_forever()


def main() -> int:
    if sys.argv[1:] == ["serve"]:
        serve()
        return 0
    print("usage: bcp.py serve", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
