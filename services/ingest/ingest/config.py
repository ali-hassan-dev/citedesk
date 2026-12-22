"""Settings, read once from environment variables."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass

REQUIRED = ("SUPABASE_URL", "SUPABASE_SECRET_KEY", "INGEST_SIGNING_SECRET")


class ConfigError(Exception):
    """A required setting is missing or malformed."""


@dataclass(frozen=True, slots=True)
class Settings:
    supabase_url: str
    supabase_secret_key: str
    signing_secret: str
    signing_secret_previous: str | None = None
    environment: str = "production"
    sweep_budget_seconds: float = 50.0
    # Lets the end-to-end tests import a page they serve themselves.
    dev_page_origin: str | None = None

    @property
    def is_production(self) -> bool:
        return self.environment == "production"

    @property
    def signing_secrets(self) -> tuple[str, ...]:
        """The current secret first, then the previous one while a rotation is under way."""
        if self.signing_secret_previous:
            return (self.signing_secret, self.signing_secret_previous)
        return (self.signing_secret,)

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> Settings:
        source = os.environ if env is None else env
        missing = [name for name in REQUIRED if not source.get(name)]
        if missing:
            raise ConfigError(f"Missing environment variables: {', '.join(missing)}")

        secrets = [source["INGEST_SIGNING_SECRET"], source.get("INGEST_SIGNING_SECRET_PREVIOUS", "")]
        if any(secret and not secret.startswith("whsec_") for secret in secrets):
            raise ConfigError("Signing secrets must start with whsec_")

        environment = source.get("INGEST_ENV", "production")
        dev_page_origin = source.get("INGEST_DEV_PAGE_ORIGIN") or None
        if dev_page_origin and environment != "development":
            # It switches off the check that keeps private addresses out.
            raise ConfigError("INGEST_DEV_PAGE_ORIGIN may only be set in development")

        return cls(
            supabase_url=source["SUPABASE_URL"].rstrip("/"),
            supabase_secret_key=source["SUPABASE_SECRET_KEY"],
            signing_secret=source["INGEST_SIGNING_SECRET"],
            signing_secret_previous=source.get("INGEST_SIGNING_SECRET_PREVIOUS") or None,
            environment=environment,
            dev_page_origin=dev_page_origin,
        )


def environment_name() -> str:
    """Whether docs pages may be shown. Anything but "development" counts as production."""
    return "development" if os.environ.get("INGEST_ENV") == "development" else "production"
