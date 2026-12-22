"""Test helpers: a fake Supabase that answers like the real API, a fake
embedder, and request signing."""

from __future__ import annotations

import json
import uuid
from collections import defaultdict, deque
from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from typing import Any

import httpx
from standardwebhooks.webhooks import Webhook

SECRET_KEY = "unit-test-secret-key"
SIGNING_SECRET = "whsec_dW5pdCB0ZXN0IHNpZ25pbmcgc2VjcmV0IG9ubHkuLi4="
PREVIOUS_SECRET = "whsec_b2xkIHVuaXQgdGVzdCBzaWduaW5nIHNlY3JldC4uLi4="
WORKSPACE = "11111111-1111-4111-8111-111111111111"
RUN_ID = "22222222-2222-4222-8222-222222222222"
FAKE_MODEL = "test/fake-model@0000000:int8"


class FakeEmbedder:
    """Counts one token per word plus [CLS] and [SEP], like a tiny tokenizer.
    Every embedding is the same unit vector. `on_embed` lets a test make
    embedding take (fake) time."""

    model_id = FAKE_MODEL

    def __init__(self, on_embed: Callable[[int], None] | None = None) -> None:
        self.passages: list[str] = []
        self.queries: list[tuple[str, bool]] = []
        self.on_embed = on_embed

    def count_tokens(self, text: str) -> int:
        return len(text.split()) + 2

    def embed_passages(self, texts: Sequence[str]) -> list[list[float]]:
        self.passages.extend(texts)
        if self.on_embed:
            self.on_embed(len(texts))
        return [unit_vector() for _ in texts]

    def embed_query(self, text: str, *, instruction: bool = True) -> list[float]:
        self.queries.append((text, instruction))
        return unit_vector()


def unit_vector(axis: int = 0) -> list[float]:
    return [1.0 if i == axis else 0.0 for i in range(384)]


def storage_path(extension: str = "pdf", document_id: str | None = None) -> str:
    return f"{WORKSPACE}/{document_id or uuid.uuid4()}.{extension}"


def claim_row(path: str, *, attempt: int = 1) -> dict[str, Any]:
    document_id = path.split("/")[1].split(".")[0]
    return {
        "job_id": str(uuid.uuid4()),
        "lease_id": str(uuid.uuid4()),
        "attempt": attempt,
        "document_id": document_id,
        "workspace_id": WORKSPACE,
        "storage_path": path,
        "extension": path.rsplit(".", 1)[1],
        "document_name": "Help.pdf",
    }


class FakeSupabase:
    """Records every call. RPC answers come from queues set by each test."""

    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}
        self.answers: dict[str, deque[Any]] = defaultdict(deque)
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.removed: list[str] = []
        self.down = False
        self.storage_status: int | None = None
        self.rpc_status: dict[str, int] = {}
        self.missing_status = 404
        self.time = 0.0
        self.seconds_per_download = 0.0
        # The sections of the one indexing run a test works with, by ordinal.
        self.sections: dict[int, dict[str, Any]] = {}
        self.embeddings: dict[int, str] = {}
        # The address of the web page the claimed job imports.
        self.source_url: str | None = None

    def answer(self, name: str, *values: Any) -> None:
        self.answers[name].extend(values)

    def rpc_calls(self, name: str) -> list[dict[str, Any]]:
        return [params for called, params in self.calls if called == name]

    def clock(self) -> float:
        return self.time

    def handler(self, request: httpx.Request) -> httpx.Response:
        if self.down:
            raise httpx.ConnectError("Supabase is down", request=request)
        assert request.headers["apikey"] == SECRET_KEY
        assert "authorization" not in request.headers
        path = request.url.path

        if path.startswith("/rest/v1/rpc/"):
            name = path.removeprefix("/rest/v1/rpc/")
            params = json.loads(request.content or b"{}")
            self.calls.append((name, params))
            if name in self.rpc_status:
                return httpx.Response(self.rpc_status[name], json={"message": "error"})
            return httpx.Response(200, json=self._default_answer(name, params))

        if path.startswith("/storage/v1/object/documents/") and request.method == "GET":
            self.time += self.seconds_per_download
            if self.storage_status is not None:
                return httpx.Response(self.storage_status, json={"error": "internal"})
            key = path.removeprefix("/storage/v1/object/documents/")
            if key not in self.objects:
                if self.missing_status == 400:
                    return httpx.Response(400, json={"statusCode": "404", "error": "not_found"})
                return httpx.Response(404, json={"error": "not_found"})
            return httpx.Response(200, content=self.objects[key])

        if path == "/storage/v1/object/documents" and request.method == "DELETE":
            if self.storage_status is not None:
                return httpx.Response(self.storage_status, json={"error": "internal"})
            prefixes = json.loads(request.content)["prefixes"]
            for prefix in prefixes:
                self.objects.pop(prefix, None)
            self.removed.extend(prefixes)
            return httpx.Response(200, json=[{"name": prefix} for prefix in prefixes])

        return httpx.Response(404, json={"error": "unexpected request"})

    def _default_answer(self, name: str, params: dict[str, Any]) -> Any:
        if self.answers[name]:
            return self.answers[name].popleft()
        defaults: dict[str, Callable[[], Any]] = {
            "ingest_claim_job": list,
            "ingest_claim_due_jobs": list,
            "ingest_indexing_state": list,
            "ingest_source_url": lambda: self.source_url,
            "ingest_begin_indexing": lambda: {"outcome": "started", "run_id": RUN_ID},
            "ingest_add_sections": lambda: self._add_sections(params["p_sections"]),
            "ingest_pending_sections": lambda: self._pending(params["p_limit"]),
            "ingest_save_embeddings": lambda: self._save(params["p_embeddings"]),
            "ingest_finish_indexing": lambda: "incomplete" if self._pending(1) else "ready",
            "ingest_continue_later": lambda: "continuing",
            "ingest_record_cpu": lambda: None,
            "ingest_fail_job": lambda: "failed" if params.get("p_permanent") else "retry_scheduled",
            "ingest_housekeeping": lambda: {"expired_uploads": 0, "exhausted_jobs": 0},
            "ingest_take_cleanup_batch": list,
            "ingest_finish_cleanup": lambda: len(params.get("p_ids", [])),
        }
        return defaults[name]()

    def _add_sections(self, rows: list[dict[str, Any]]) -> int:
        for row in rows:
            self.sections.setdefault(row["ordinal"], row)
        return len(self.sections)

    def _pending(self, limit: int) -> list[dict[str, Any]]:
        waiting = [self.sections[o] for o in sorted(self.sections) if o not in self.embeddings]
        return [{"ordinal": r["ordinal"], "heading": r["heading"], "content": r["content"]} for r in waiting[:limit]]

    def _save(self, rows: list[dict[str, Any]]) -> int:
        for row in rows:
            self.embeddings.setdefault(row["ordinal"], row["embedding"])
        return len(self.embeddings)


def signed_headers(body: str, secret: str = SIGNING_SECRET, *, when: datetime | None = None) -> dict[str, str]:
    msg_id = f"msg_{uuid.uuid4().hex}"
    moment = when or datetime.now(UTC)
    return {
        "webhook-id": msg_id,
        "webhook-timestamp": str(int(moment.timestamp())),
        "webhook-signature": Webhook(secret).sign(msg_id, moment, body),
        "content-type": "application/json",
    }
