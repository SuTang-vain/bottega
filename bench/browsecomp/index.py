"""A BM25 index of BrowseComp-Plus's corpus, for the box's `search` and `get_document` (`env/bcp.py`).

    uv run --with pyarrow --with numpy --with PyStemmer --with tokenizers \
        python -I bench/browsecomp/index.py <corpus parquet dir> <tokenizer.json> <index dir> [workers]

Reads `Tevatron/browsecomp-plus-corpus` (100,195 documents) and writes:

- `docs.sqlite`: each document's docid, url and text, and where its first 512
  tokens end under `<tokenizer.json>` (Qwen3's, which the benchmark's search
  tool cuts snippets with).
- `postings.sqlite`: for each term, the documents it is in and its BM25 weight
  in each, ready to add up: Lucene's formula, k1 0.9, b 0.4, Pyserini's
  defaults, over the terms `bcp.analyze` makes.
- `meta.json`: the counts and the parameters.
"""

import glob
import json
import os
import sqlite3
import sys
import time
from collections import Counter
from multiprocessing import Pool

import numpy as np
import pyarrow.parquet as pq

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "env"))
import bcp

K1, B = 0.9, 0.4
SNIPPET_TOKENS = 512

_stem = None
_tok = None


def _init(tokenizer_path: str) -> None:
    global _stem, _tok
    from tokenizers import Tokenizer

    _stem = bcp.stemmer()
    _tok = Tokenizer.from_file(tokenizer_path)


def snippet_end(text: str) -> int:
    """Characters in the first 512 tokens of a text."""
    for cut in (8_000, 40_000, None):
        part = text if cut is None else text[:cut]
        enc = _tok.encode(part, add_special_tokens=False)
        if len(enc.ids) >= SNIPPET_TOKENS:
            return enc.offsets[SNIPPET_TOKENS - 1][1]
        if cut is None or len(text) <= cut:
            return len(text)
    return len(text)


def work(chunk: tuple[int, list[str]]):
    start, texts = chunk
    cache: dict[str, str] = {}
    terms: dict[str, int] = {}
    doc_rel, term_rel, tfs, lengths, ends = [], [], [], [], []
    for i, text in enumerate(texts):
        counts = Counter(bcp.words(text))
        stems: Counter = Counter()
        fresh = [w for w in counts if w not in cache]
        if fresh:
            cache.update(zip(fresh, _stem.stemWords(fresh)))
        for word, n in counts.items():
            stems[cache[word]] += n
        lengths.append(sum(stems.values()))
        for stem, n in stems.items():
            doc_rel.append(i)
            term_rel.append(terms.setdefault(stem, len(terms)))
            tfs.append(n)
        ends.append(snippet_end(text))
    return (
        start,
        list(terms),
        np.array(doc_rel, dtype=np.int32),
        np.array(term_rel, dtype=np.int32),
        np.array(tfs, dtype=np.int32),
        np.array(lengths, dtype=np.int32),
        np.array(ends, dtype=np.int32),
    )


def main() -> None:
    if len(sys.argv) not in (4, 5):
        sys.exit(
            "usage: index.py <corpus parquet dir> <tokenizer.json> <index dir> [workers]"
        )
    src, tokenizer, out = sys.argv[1], sys.argv[2], sys.argv[3]
    workers = (
        int(sys.argv[4]) if len(sys.argv) == 5 else max(1, (os.cpu_count() or 2) - 2)
    )
    os.makedirs(out, exist_ok=True)
    for name in ("docs.sqlite", "postings.sqlite", "meta.json"):
        if os.path.exists(os.path.join(out, name)):
            os.remove(os.path.join(out, name))
    began = time.time()

    docs_db = sqlite3.connect(os.path.join(out, "docs.sqlite"))
    docs_db.execute("PRAGMA journal_mode = OFF")
    docs_db.execute("PRAGMA synchronous = OFF")
    docs_db.execute(
        "CREATE TABLE docs (n INTEGER PRIMARY KEY, docid TEXT NOT NULL, url TEXT, snippet_end INTEGER, text TEXT)"
    )

    def chunks():
        n = 0
        for shard in sorted(glob.glob(os.path.join(src, "*.parquet"))):
            table = pq.read_table(shard, columns=["docid", "url", "text"])
            docids = [str(d) for d in table.column("docid").to_pylist()]
            urls = table.column("url").to_pylist()
            texts = [t or "" for t in table.column("text").to_pylist()]
            for at in range(0, len(texts), 500):
                part = texts[at : at + 500]
                pending[n] = list(zip(docids[at : at + 500], urls[at : at + 500], part))
                yield n, part
                n += len(part)

    pending: dict[int, list] = {}
    vocab: dict[str, int] = {}
    docs_parts, terms_parts, tf_parts, lengths, ends = [], [], [], [], []
    total = 0
    with Pool(workers, initializer=_init, initargs=(tokenizer,)) as pool:
        for start, terms, doc_rel, term_rel, tfs, dl, end in pool.imap(work, chunks()):
            ids = np.fromiter(
                (vocab.setdefault(t, len(vocab)) for t in terms),
                dtype=np.int32,
                count=len(terms),
            )
            docs_parts.append(doc_rel + start)
            terms_parts.append(ids[term_rel])
            tf_parts.append(tfs)
            lengths.append(dl)
            ends.append(end)
            rows = pending.pop(start)
            docs_db.executemany(
                "INSERT INTO docs VALUES (?, ?, ?, ?, ?)",
                [(start + i, d, u, int(end[i]), t) for i, (d, u, t) in enumerate(rows)],
            )
            total += len(rows)
            if total % 10_000 < 500:
                print(
                    f"{time.time() - began:6.0f} s  {total} documents, {len(vocab)} terms",
                    flush=True,
                )
    docs_db.execute("CREATE UNIQUE INDEX docs_docid ON docs (docid)")
    docs_db.commit()
    docs_db.close()

    doc = np.concatenate(docs_parts)
    term = np.concatenate(terms_parts)
    tf = np.concatenate(tf_parts).astype(np.float32)
    dl = np.concatenate(lengths).astype(np.float32)
    del docs_parts, terms_parts, tf_parts
    n_docs = len(dl)
    avgdl = float(dl.mean())
    df = np.bincount(term, minlength=len(vocab))
    idf = np.log(1 + (n_docs - df + 0.5) / (df + 0.5)).astype(np.float32)
    weight = idf[term] * tf / (tf + K1 * (1 - B + B * dl[doc] / avgdl))
    del tf
    print(f"{time.time() - began:6.0f} s  {len(doc)} postings; sorting", flush=True)
    order = np.argsort(term, kind="stable")
    doc, weight = doc[order], weight[order].astype(np.float32)
    del order
    bounds = np.concatenate([[0], np.cumsum(df)])

    post_db = sqlite3.connect(os.path.join(out, "postings.sqlite"))
    post_db.execute("PRAGMA journal_mode = OFF")
    post_db.execute("PRAGMA synchronous = OFF")
    post_db.execute(
        "CREATE TABLE terms (term TEXT PRIMARY KEY, docs BLOB NOT NULL, weights BLOB NOT NULL) WITHOUT ROWID"
    )
    words = list(vocab)

    def rows():
        for t, word in enumerate(words):
            a, b = int(bounds[t]), int(bounds[t + 1])
            yield word, doc[a:b].tobytes(), weight[a:b].tobytes()

    post_db.executemany("INSERT INTO terms VALUES (?, ?, ?)", rows())
    post_db.commit()
    post_db.close()

    meta = {
        "docs": n_docs,
        "terms": len(vocab),
        "postings": len(doc),
        "avgdl": avgdl,
        "k1": K1,
        "b": B,
        "analyzer": "lowercase, \\w+ words, Lucene English stop words, Porter stems (PyStemmer)",
        "snippet": f"first {SNIPPET_TOKENS} tokens of {os.path.basename(tokenizer)}",
        "seconds": round(time.time() - began),
    }
    with open(os.path.join(out, "meta.json"), "w") as f:
        json.dump(meta, f, indent=2)
        f.write("\n")
    print(json.dumps(meta))


if __name__ == "__main__":
    main()
