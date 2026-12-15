"""Fixtures shared by the unit tests."""

from __future__ import annotations

from collections.abc import Iterator

import httpx
import pytest

from ingest.config import Settings
from ingest.supabase import SupabaseClient
from tests.support import PREVIOUS_SECRET, SECRET_KEY, SIGNING_SECRET, FakeSupabase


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
