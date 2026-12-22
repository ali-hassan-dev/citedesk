from __future__ import annotations

import pytest

from ingest.config import ConfigError, Settings, environment_name
from tests.support import PREVIOUS_SECRET, SIGNING_SECRET

BASE = {
    "SUPABASE_URL": "http://127.0.0.1:54321/",
    "SUPABASE_SECRET_KEY": "unit-test-secret-key",
    "INGEST_SIGNING_SECRET": SIGNING_SECRET,
}


def test_reads_settings_and_defaults_to_production() -> None:
    settings = Settings.from_env(BASE)
    assert settings.supabase_url == "http://127.0.0.1:54321"
    assert settings.is_production
    assert settings.signing_secrets == (SIGNING_SECRET,)


def test_previous_secret_is_accepted_after_the_current_one() -> None:
    settings = Settings.from_env(
        {**BASE, "INGEST_SIGNING_SECRET_PREVIOUS": PREVIOUS_SECRET, "INGEST_ENV": "development"}
    )
    assert settings.signing_secrets == (SIGNING_SECRET, PREVIOUS_SECRET)
    assert not settings.is_production


def test_missing_settings_are_named() -> None:
    with pytest.raises(ConfigError, match="SUPABASE_SECRET_KEY"):
        Settings.from_env({k: v for k, v in BASE.items() if k != "SUPABASE_SECRET_KEY"})


def test_signing_secrets_must_use_the_standard_prefix() -> None:
    with pytest.raises(ConfigError, match="whsec_"):
        Settings.from_env({**BASE, "INGEST_SIGNING_SECRET": "plain-text"})


@pytest.mark.parametrize(
    ("value", "expected"), [("development", "development"), ("preview", "production"), (None, "production")]
)
def test_docs_only_show_in_development(value: str | None, expected: str, monkeypatch: pytest.MonkeyPatch) -> None:
    if value is None:
        monkeypatch.delenv("INGEST_ENV", raising=False)
    else:
        monkeypatch.setenv("INGEST_ENV", value)
    assert environment_name() == expected


def test_the_test_page_origin_is_refused_outside_development() -> None:
    origin = {"INGEST_DEV_PAGE_ORIGIN": "http://127.0.0.1:4010"}
    assert Settings.from_env(BASE).dev_page_origin is None
    settings = Settings.from_env({**BASE, **origin, "INGEST_ENV": "development"})
    assert settings.dev_page_origin == "http://127.0.0.1:4010"
    for environment in ({}, {"INGEST_ENV": "production"}, {"INGEST_ENV": "preview"}):
        with pytest.raises(ConfigError, match="only be set in development"):
            Settings.from_env({**BASE, **origin, **environment})
