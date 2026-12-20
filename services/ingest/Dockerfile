# The ingest service as a container. Production runs on Vercel; this image is
# for anyone who wants to host it elsewhere, and CI builds it on every change.
# Base images are pinned by digest, so a build today and a build next month
# use the same bytes. Dependabot proposes digest updates.

# Stage 1: install the locked dependencies (no dev tools) into /app/.venv.
FROM ghcr.io/astral-sh/uv:0.13.15@sha256:9e1afff0fa28872489c48436636abdb8b81f1a7cb4ad2052e73cb28b834f0027 AS uv
FROM python:3.14-slim-trixie@sha256:03d49e06b761277805c529646a538515c22d7b1e2240fc62b704b0e027a2ae2e AS build

COPY --from=uv /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never

WORKDIR /app
COPY pyproject.toml uv.lock README.md ./
RUN uv sync --frozen --no-dev --no-install-project
COPY ingest ./ingest
RUN uv sync --frozen --no-dev --no-editable

# The embedding model: downloaded at the pinned commit, made into int8 and
# checked against its pinned SHA-256. Never stored in git.
ENV INGEST_MODEL_DIR=/app/models
RUN /app/.venv/bin/python -m ingest.model_files

# Stage 2: a small runtime image with only the virtual environment.
FROM python:3.14-slim-trixie@sha256:03d49e06b761277805c529646a538515c22d7b1e2240fc62b704b0e027a2ae2e

RUN groupadd --system --gid 10001 ingest \
    && useradd --system --uid 10001 --gid ingest --no-create-home --shell /usr/sbin/nologin ingest

COPY --from=build --chown=ingest:ingest /app/.venv /app/.venv
COPY --from=build --chown=ingest:ingest /app/models /app/models
ENV PATH="/app/.venv/bin:$PATH" \
    INGEST_MODEL_DIR=/app/models \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

USER ingest
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["python", "-c", "import urllib.request, sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/healthz', timeout=4).status == 200 else 1)"]

CMD ["uvicorn", "ingest.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers"]
