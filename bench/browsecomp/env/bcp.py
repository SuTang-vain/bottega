#!/usr/local/bin/python3 -I
"""BrowseComp-Plus's two tools as shell commands, over a BM25 index of its corpus.

    search "<query>"         the top 5 documents: docid, score, url, and the first 512 tokens
    get_document <docid>     one document, whole
    bcp.py serve             the service both of them ask, over $BCP_INDEX (root, in the box)

Installed in the box under both names (the program reads which it was called
as). The commands hold nothing: they ask a service on a Unix socket, which
the box's root starts over an index the agent's account cannot read. Read
directly, the index is a grep over the whole corpus, which the benchmark's
tools are not; an agent given the files used it. The index is built on the
host by `index.py`, which shares `analyze` with this file.

BM25 as Pyserini's defaults, which BrowseComp-Plus's own BM25 runs use: Lucene's
scoring, k1 0.9, b 0.4, English stop words, Porter stems. The snippet is the
document's first 512 tokens under Qwen3's tokenizer, as the benchmark's search
tool cuts it; where it ends is computed once, at indexing.
"""

import json
import os
import re
import socket
import sqlite3
import sys
import time

K = 5
INDEX = os.environ.get("BCP_INDEX", "/var/lib/bottega/index")
SOCKET = os.environ.get("BCP_SOCKET", "/run/bcp/bcp.sock")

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


def answer(tool: str, args: list[str]) -> tuple[int, str]:
    """What a command prints, and its exit code."""
    if tool == "search":
        query = " ".join(args).strip()
        if not query or query in ("-h", "--help"):
            return 2, (
                'usage: search "<query>"   — the top 5 documents: docid, score, url, '
                "and the first 512 tokens\n"
            )
        hits = search(query)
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
        doc = get_document(args[0].strip())
        if not doc:
            return 1, f"no document {args[0]}\n"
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


def ask(tool: str, args: list[str]) -> int:
    """A command: the service's answer, printed. The service may still be starting."""
    for _ in range(100):
        try:
            conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            conn.connect(SOCKET)
            break
        except (FileNotFoundError, ConnectionRefusedError):
            conn.close()
            time.sleep(0.2)
    else:
        print(f"{tool}: the search service is not answering", file=sys.stderr)
        return 1
    with conn:
        conn.sendall(json.dumps({"tool": tool, "args": args}).encode() + b"\n")
        chunks = []
        while chunk := conn.recv(1 << 16):
            chunks.append(chunk)
    reply = json.loads(b"".join(chunks))
    try:
        sys.stdout.write(reply["out"])
        sys.stdout.flush()
    except BrokenPipeError:
        # `get_document 9 | head`: the reader has what it wanted.
        os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stdout.fileno())
    return int(reply["code"])


def main() -> int:
    name = os.path.basename(sys.argv[0])
    if name in ("search", "get_document"):
        return ask(name, sys.argv[1:])
    if sys.argv[1:2] == ["serve"]:
        serve()
        return 0
    print("call this as `search` or `get_document`, or `bcp.py serve`", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
