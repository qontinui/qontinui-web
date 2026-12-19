"""The browser-origin allow-list, held in one place.

Two readers, one list. The CORS middleware ``app.main`` installs answers a
cross-origin browser request only for these origins, and the client-telemetry
ingest (``app/api/v1/endpoints/client_telemetry.py``) refuses an event whose
``Origin`` is not one of them: plan
``2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry``
D9 checks the ingest's Origin "against the same allow-list the CORS
middleware uses". Reading both from here keeps that sentence true when either
side changes.
"""

from __future__ import annotations

import re

from app.core.config import settings

#: The origins a development backend answers when ``BACKEND_CORS_ORIGINS`` is
#: unset. A deployed backend always sets it.
DEVELOPMENT_CORS_ORIGINS: tuple[str, ...] = (
    "http://localhost:3001",
    "http://localhost:3000",
    "http://localhost:3002",
    "http://localhost:3003",
    "http://localhost:3004",
    "http://localhost:3011",  # dev-local-auth verify-web frontend (/verify-web on-ramp)
    "http://localhost:1420",  # qontinui-runner Tauri app
    "tauri://localhost",  # Tauri custom protocol
    "https://tauri.localhost",  # Tauri HTTPS protocol
    # Allow frontend on Windows to access WSL backend
    # Note: WSL IP may change, consider using localhost instead
    "http://172.27.67.252:3001",
    "http://172.27.67.252:3000",
    "http://172.24.89.15:3001",
    "http://172.24.89.15:3000",
)


def cors_origins_from_settings() -> bool:
    """Whether :func:`cors_allowed_origins` reads ``BACKEND_CORS_ORIGINS``."""
    return bool(settings.BACKEND_CORS_ORIGINS)


def cors_allowed_origins() -> list[str]:
    """``BACKEND_CORS_ORIGINS`` with trailing slashes stripped, else
    :data:`DEVELOPMENT_CORS_ORIGINS`."""
    if cors_origins_from_settings():
        return [str(origin).rstrip("/") for origin in settings.BACKEND_CORS_ORIGINS]
    return list(DEVELOPMENT_CORS_ORIGINS)


def cors_origin_regex() -> str | None:
    """``BACKEND_CORS_ORIGIN_REGEX``, or ``None`` when it is unset."""
    return settings.BACKEND_CORS_ORIGIN_REGEX or None


def origin_is_allowed(origin: str) -> bool:
    """Whether the CORS middleware would answer ``origin``.

    Starlette's ``CORSMiddleware.is_allowed_origin`` rule, applied to the same
    two settings: every origin when the list holds ``*``, else a FULL match of
    the regex, else exact membership of the list. Exact means exact: no case
    folding and no trailing-slash tolerance, as there.
    """
    allowed = cors_allowed_origins()
    if "*" in allowed:
        return True
    regex = cors_origin_regex()
    if regex is not None and re.fullmatch(regex, origin) is not None:
        return True
    return origin in allowed
