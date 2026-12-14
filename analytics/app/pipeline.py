"""Reproducible AI knowledge pipeline: ingest -> validate -> normalize -> dedupe -> chunk -> embed, resumable + idempotent.
Embedding matches api/src/ai/embed.ts (hashbow-64-v1). Run: python -m app.pipeline data/sample_docs_v1.jsonl out.jsonl"""
from __future__ import annotations
import hashlib, json, math, re, sys, time
from pathlib import Path
from pydantic import BaseModel, Field

VERSION = "hashbow-64-v1"; DIM = 64
STOP = set("the and for are was were what when where which who how with from that this have has you your can not but all any our its they them their there into about show list tell give please".split())

class Doc(BaseModel):
    id: str = Field(min_length=1)
    tenant_id: str
    title: str = Field(min_length=1)
    body: str = Field(min_length=1)
    access_roles: list[str] = Field(min_length=1)

def tokens(t: str) -> list[str]:
    return [re.sub(r"(ing|es|s)$", "", w) for w in re.findall(r"[a-z0-9]+", t.lower()) if len(w) > 2 and w not in STOP]

def embed(text: str) -> list[float]:
    v = [0.0] * DIM
    for w in tokens(text):
        h = hashlib.md5(w.encode()).digest(); v[h[0] % DIM] += 1 if h[1] & 1 else -1
    n = math.sqrt(sum(x * x for x in v)) or 1
    return [x / n for x in v]

def chunk(text: str, size: int = 400) -> list[str]:
    out, cur = [], ""
    for p in re.split(r"(?<=[.!?\n])\s+", text):
        if len(cur) + len(p) + 1 > size and cur: out.append(cur.strip()); cur = p
        else: cur += " " + p
    return out + ([cur.strip()] if cur.strip() else [])

def normalize(s: str) -> str: return re.sub(r"\s+", " ", s).strip()

def run(src: Path, dst: Path, embedder=embed, max_retries: int = 3) -> dict:
    ckpt = dst.with_suffix(".ckpt"); done = set(ckpt.read_text().split()) if ckpt.exists() else set()
    stats = {"read": 0, "invalid": 0, "duplicate": 0, "skipped_done": 0, "written": 0, "chunks": 0}
    seen: set[str] = set()
    with dst.open("a") as out, ckpt.open("a") as ck:
        for line in src.read_text().splitlines():
            if not line.strip(): continue
            stats["read"] += 1
            try: d = Doc(**json.loads(line))
            except Exception: stats["invalid"] += 1; continue
            body = normalize(d.body); h = hashlib.sha256((d.title + body).encode()).hexdigest()
            if h in seen: stats["duplicate"] += 1; continue
            seen.add(h)
            if h in done: stats["skipped_done"] += 1; continue
            for i, c in enumerate(chunk(body)):
                for attempt in range(max_retries):
                    try: vec = embedder(d.title + " " + c); break
                    except TimeoutError: time.sleep(0.01 * 2 ** attempt)  # provider throttling -> bounded backoff
                else: raise RuntimeError(f"embedding failed for {d.id}")
                out.write(json.dumps({"doc_id": d.id, "tenant_id": d.tenant_id, "access_roles": d.access_roles, "chunk": i, "content": c, "embedding": vec, "embedding_version": VERSION, "content_hash": h}) + "\n")
                stats["chunks"] += 1
            ck.write(h + "\n"); ck.flush(); stats["written"] += 1
    return stats

if __name__ == "__main__":
    print(json.dumps(run(Path(sys.argv[1]), Path(sys.argv[2]))))
