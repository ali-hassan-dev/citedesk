"""Searches the demo help centre for the answer test, which is written in
TypeScript because it runs the web app's own code (apps/web/evals).

    uv run python -m evals.serve

It indexes the help centre once, prints {"ready": true}, and then answers one
JSON line at a time: {"question": "..."} gives {"sections": [...]}, the same
sections in the same order as the app's search. Everything is rolled back
when its input ends, like the retrieval eval.
"""

from __future__ import annotations

import json
import sys
from typing import Any

from evals.corpus import load_documents
from evals.metrics import HIT_AT
from evals.run import (
    APP,
    CANDIDATES,
    DEFAULT_DATABASE_URL,
    Database,
    IndexingCost,
    embed_sections,
    prepare,
    vector_text,
)
from ingest.embeddings import OnnxEmbedder
from ingest.model_files import find_model_dir

SEARCH = """
select s.chunk_id, s.document_id, s.document_name, s.heading, s.content, s.page_start, s.page_end,
       s.similarity, s.keyword_rank
from private.search_chunks_core(
  cast(:ws as uuid), cast(:embedding as extensions.halfvec(384)), :text, :k, :model,
  :keywords, :keyword_weight, :rrf_k, :candidates
) as s
"""


def search(database: Database, embedder: OnnxEmbedder, workspace_id: str, question: str) -> list[dict[str, Any]]:
    rows = database.run(
        SEARCH,
        ws=workspace_id,
        embedding=vector_text(embedder.embed_query(question)),
        text=question,
        k=HIT_AT,
        model=embedder.model_id,
        keywords=APP.keyword_mode,
        keyword_weight=APP.keyword_weight,
        rrf_k=APP.rrf_k,
        candidates=CANDIDATES,
    )
    return [
        {
            "id": row[0],
            "documentId": str(row[1]),
            "documentName": row[2],
            "heading": row[3],
            "content": row[4],
            "pageStart": row[5],
            "pageEnd": row[6],
            "similarity": row[7],
            # Next to a meaning search, only codes and numbers match as words.
            "exactMatch": row[8] is not None,
        }
        for row in rows
    ]


def reply(message: dict[str, Any]) -> None:
    # ASCII only, so the console's encoding can't change a character.
    print(json.dumps(message), flush=True)


def main() -> int:
    database = Database(DEFAULT_DATABASE_URL)
    try:
        embedder = OnnxEmbedder(find_model_dir(), precision="int8")
        cost = IndexingCost()
        prepared = prepare(load_documents(), embedder, cost)
        embed_sections(prepared, embedder, cost)
        workspace_id = database.store(prepared, embedder.model_id)
        reply({"ready": True, "sections": sum(len(item.sections) for item in prepared)})
        for line in sys.stdin:
            reply({"sections": search(database, embedder, workspace_id, json.loads(line)["question"])})
    finally:
        database.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
