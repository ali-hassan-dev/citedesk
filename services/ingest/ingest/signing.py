"""Checks that a request really came from CiteDesk.

Requests are signed with Standard Webhooks (https://www.standardwebhooks.com):
the web app signs the doorbell, the database signs the Cron sweep. The
official library checks the signature in constant time and refuses
timestamps more than 5 minutes away from now.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from standardwebhooks.webhooks import Webhook, WebhookVerificationError


class InvalidSignature(Exception):
    """The request is not signed with any secret we accept."""


def verify(body: bytes, headers: Mapping[str, str], secrets: Sequence[str]) -> Any:
    """Return the parsed JSON body if any of the secrets signed it.

    Pass the current secret first and the previous one second, so requests
    signed before a rotation still pass until every sender has the new one.
    """
    plain_headers = {name.lower(): value for name, value in headers.items()}
    for secret in secrets:
        try:
            return Webhook(secret).verify(body, plain_headers)
        except WebhookVerificationError:
            continue
        except ValueError as error:
            raise InvalidSignature("The body is not valid JSON.") from error
    raise InvalidSignature("No accepted signature.")
