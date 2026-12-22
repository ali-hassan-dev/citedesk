"""Fixtures shared by the unit tests."""

from __future__ import annotations

import importlib.util
import sys
from collections.abc import Iterator
from pathlib import Path

import httpx
import pytest

from ingest.config import Settings
from ingest.supabase import SupabaseClient
from tests.support import PREVIOUS_SECRET, SECRET_KEY, SIGNING_SECRET, FakeSupabase

# ONNX Runtime has no build for Python 3.15 yet. Tests that need it are
# skipped there and nowhere else: on 3.14 a missing ONNX Runtime fails them.
# Remove this once ONNX Runtime ships 3.15 wheels.
NO_ONNX_ON_315 = sys.version_info >= (3, 15) and importlib.util.find_spec("onnxruntime") is None


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    if not NO_ONNX_ON_315:
        return
    skip = pytest.mark.skip(reason="ONNX Runtime has no build for Python 3.15 yet")
    for item in items:
        if "requires_onnx" in item.keywords:
            item.add_marker(skip)


@pytest.fixture(scope="session")
def model_dir() -> Path:
    """The real model files, both precisions. Downloaded once (about 170 MB)
    if they aren't there yet, and checked against their pinned SHA-256."""
    from ingest.model_files import DEFAULT_DIR, prepare

    prepare(DEFAULT_DIR, precisions=["int8", "fp32"])
    return DEFAULT_DIR


@pytest.fixture
def fake() -> FakeSupabase:
    return FakeSupabase()


@pytest.fixture
def client(fake: FakeSupabase) -> Iterator[SupabaseClient]:
    with httpx.Client(transport=httpx.MockTransport(fake.handler)) as http:
        yield SupabaseClient("http://supabase.test", SECRET_KEY, http)


@pytest.fixture
def settings() -> Settings:
    return Settings(
        supabase_url="http://supabase.test",
        supabase_secret_key=SECRET_KEY,
        signing_secret=SIGNING_SECRET,
        signing_secret_previous=PREVIOUS_SECRET,
        environment="production",
    )
