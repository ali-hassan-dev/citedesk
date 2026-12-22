"""The ingest service's HTTP endpoints.

POST /v1/jobs   The doorbell: the web app asks us to process one job now.
POST /v1/sweep  The safety net: Supabase Cron asks us to do whatever is due.
POST /v1/embed  The web app turns a search question into an embedding.
GET  /healthz   The process is running.
GET  /readyz    The process can reach Supabase.

Every POST must carry a valid Standard Webhooks signature. Each request does
its work and then returns: nothing runs after the response.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from functools import cache, partial
from typing import Any
from uuid import UUID

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from starlette.concurrency import run_in_threadpool

from ingest.config import ConfigError, Settings, environment_name
from ingest.embeddings import get_embedder
from ingest.fetch import fetch_page
from ingest.log import get_logger
from ingest.signing import InvalidSignature, verify
from ingest.supabase import SupabaseClient, SupabaseError
from ingest.worker import EmbedderFactory, PageFetcher, claim_job, process_claim, run_sweep

MAX_BODY_BYTES = 1024
# 500 characters, each up to 12 bytes once escaped in JSON (an emoji is two
# "\uXXXX" escapes), plus room for the rest of the body.
MAX_EMBED_BODY_BYTES = 8192
MAX_QUERY_CHARACTERS = 500
TIMEOUT = httpx.Timeout(20.0, connect=5.0)


class JobRequest(BaseModel):
    """The doorbell carries only a job id. Paths or URLs are never accepted."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    job_id: UUID


class EmbedRequest(BaseModel):
    """A search question. The instruction in front is on by default, as the model card says."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    text: str = Field(min_length=1, max_length=MAX_QUERY_CHARACTERS)
    instruction: bool = True


def create_app(
    settings: Settings | None = None,
    *,
    transport: httpx.BaseTransport | None = None,
    clock: Callable[[], float] = time.monotonic,
    embedder: EmbedderFactory = get_embedder,
) -> FastAPI:
    show_docs = (settings.environment if settings else environment_name()) == "development"
    app = FastAPI(
        title="CiteDesk ingest",
        docs_url="/docs" if show_docs else None,
        redoc_url=None,
        openapi_url="/openapi.json" if show_docs else None,
    )
    log = get_logger()

    @cache
    def get_settings() -> Settings:
        return settings or Settings.from_env()

    def pages() -> PageFetcher:
        return partial(fetch_page, dev_origin=get_settings().dev_page_origin)

    @contextmanager
    def supabase() -> Iterator[SupabaseClient]:
        current = get_settings()
        with httpx.Client(transport=transport, timeout=TIMEOUT) as http:
            yield SupabaseClient(current.supabase_url, current.supabase_secret_key, http)

    async def verified_payload(request: Request, max_bytes: int = MAX_BODY_BYTES) -> Any:
        body = await request.body()
        if len(body) > max_bytes:
            raise HTTPException(status_code=413, detail="Body too large.")
        try:
            return verify(body, request.headers, get_settings().signing_secrets)
        except InvalidSignature as error:
            log.warning("Rejected an unsigned or badly signed request", extra={"path": request.url.path})
            raise HTTPException(status_code=401, detail="Invalid signature.") from error

    @app.get("/healthz")
    def healthz() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/readyz")
    def readyz() -> JSONResponse:
        try:
            with supabase() as client:
                client.rpc("ingest_take_cleanup_batch", {"p_limit": 0})
        except (ConfigError, SupabaseError) as error:
            log.error("Not ready", extra={"error": str(error)})
            return JSONResponse({"status": "not_ready"}, status_code=503)
        return JSONResponse({"status": "ready"})

    @app.post("/v1/jobs")
    async def process_job(request: Request) -> dict[str, str]:
        payload = await verified_payload(request)
        try:
            job = JobRequest.model_validate(payload)
        except ValidationError as error:
            raise HTTPException(status_code=422, detail="Expected exactly one job_id.") from error

        def work() -> str:
            with supabase() as client:
                claim = claim_job(client, str(job.job_id))
                if claim is None:
                    return "nothing_to_do"
                return process_claim(client, claim, log, embedder=embedder, pages=pages(), clock=clock)

        try:
            return {"outcome": await run_in_threadpool(work)}
        except SupabaseError as error:
            log.error("Could not claim the job", extra={"job_id": str(job.job_id), "error": str(error)})
            raise HTTPException(status_code=503, detail="Supabase is unavailable.") from error

    @app.post("/v1/sweep")
    async def sweep(request: Request) -> dict[str, object]:
        payload = await verified_payload(request)
        if payload != {}:
            raise HTTPException(status_code=422, detail="The sweep takes an empty JSON object.")

        def work() -> dict[str, object]:
            with supabase() as client:
                return run_sweep(
                    client, log, get_settings().sweep_budget_seconds, clock, embedder=embedder, pages=pages()
                )

        return await run_in_threadpool(work)

    @app.post("/v1/embed")
    async def embed(request: Request) -> dict[str, object]:
        payload = await verified_payload(request, MAX_EMBED_BODY_BYTES)
        try:
            query = EmbedRequest.model_validate(payload)
        except ValidationError as error:
            raise HTTPException(status_code=422, detail="Expected text of 1 to 500 characters.") from error

        def work() -> dict[str, object]:
            model = embedder()
            return {"embedding": model.embed_query(query.text, instruction=query.instruction), "model": model.model_id}

        try:
            return await run_in_threadpool(work)
        except Exception as error:
            # Never log the question itself: it may hold a customer's personal details.
            log.error("Could not embed a search question", extra={"error": type(error).__name__})
            raise HTTPException(status_code=503, detail="The embedding model is unavailable.") from error

    return app


app = create_app()
