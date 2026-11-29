#!/usr/local/bin/python3 -I
"""BrowseComp-Plus's two tools as shell commands, over a BM25 index of its corpus.

    search "<query>"         the top 5 documents: docid, score, url, and the first 512 tokens
    get_document <docid>     one document, whole

Installed in the box as both names (the program reads which it was called as).
The index is built on the host by `index.py`, which shares `analyze` with this
file, and mounted read-only at $BCP_INDEX (default /opt/bcp/index).

BM25 as Pyserini's defaults, which BrowseComp-Plus's own BM25 runs use: Lucene's
scoring, k1 0.9, b 0.4, English stop words, Porter stems. The snippet is the
document's first 512 tokens under Qwen3's tokenizer, as the benchmark's search
tool cuts it; where it ends is computed once, at indexing.
"""

import json
import os
import re
import sqlite3
import sys

K = 5
INDEX = os.environ.get("BCP_INDEX", "/opt/bcp/index")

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


def main() -> int:
    name = os.path.basename(sys.argv[0])
    args = sys.argv[1:]
    if name == "search":
        query = " ".join(args).strip()
        if not query or query in ("-h", "--help"):
            print(
                'usage: search "<query>"   — the top 5 documents: docid, score, url, and the first 512 tokens'
            )
            return 2
        hits = search(query)
        if not hits:
            print("no documents match")
            return 0
        for rank, hit in enumerate(hits, 1):
            print(f"[{rank}] docid: {hit['docid']}  score: {hit['score']}")
            if hit["url"]:
                print(f"url: {hit['url']}")
            print(hit["snippet"].strip())
            print()
        return 0
    if name == "get_document":
        if len(args) != 1 or args[0] in ("-h", "--help"):
            print("usage: get_document <docid>   — the whole document")
            return 2
        doc = get_document(args[0].strip())
        if not doc:
            print(f"no document {args[0]}")
            return 1
        print(f"docid: {doc['docid']}")
        if doc["url"]:
            print(f"url: {doc['url']}")
        print()
        print(doc["text"])
        return 0
    print("call this as `search` or `get_document`", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
