from __future__ import annotations

import pytest

from ingest.supabase import SupabaseClient, check_path
from tests.support import WORKSPACE, FakeSupabase, storage_path


def test_only_ingest_functions_can_be_called(client: SupabaseClient) -> None:
    with pytest.raises(ValueError, match="ingest_"):
        client.rpc("create_workspace", {})


@pytest.mark.parametrize(
    "path",
    [
        "../secrets.txt",
        f"{WORKSPACE}/../../other.pdf",
        f"{WORKSPACE}/report.exe",
        "https://example.test/file.pdf",
        f"{WORKSPACE}/Returns policy.pdf",
    ],
)
def test_unexpected_storage_paths_are_refused(path: str) -> None:
    with pytest.raises(ValueError, match="storage path"):
        check_path(path)


def test_remove_sends_paths_in_one_call(fake: FakeSupabase, client: SupabaseClient) -> None:
    paths = [storage_path() for _ in range(3)]
    client.remove(paths)
    assert fake.removed == paths


def test_remove_with_no_paths_makes_no_request(fake: FakeSupabase, client: SupabaseClient) -> None:
    client.remove([])
    assert fake.removed == []


def test_remove_refuses_more_than_1000_paths(client: SupabaseClient) -> None:
    with pytest.raises(ValueError, match="1000"):
        client.remove([storage_path() for _ in range(1001)])
