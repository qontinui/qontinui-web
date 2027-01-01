"""Client telemetry: the same-origin ingest and coord's window read.

Phase 5 (W1) of plan
``2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry``.
The browser beacon's in-house target
(``frontend/src/lib/telemetry/inhouse-target.ts``) posts its events here. The
window route is there for coord's client-telemetry observer to read their
per-minute aggregate from (Phase 6). Storage is
``app.services.client_telemetry_store``.

``POST /api/v1/client-telemetry/events`` — public, one event per request
=========================================================================

A browser holds no secret, so the route takes no credential (plan D3, "not a
fork"). Its bounds (plan D9) are, outermost first:

* **Body size** — ``BodyLimitMiddleware`` refuses a body over 16 KiB with its
  own 413 ``telemetry_event_too_large`` (``app.main``), before anything parses.
* **Rate** — one CONSTANT-key bucket for every caller,
  :data:`CLIENT_TELEMETRY_INGEST_LIMIT`, answering 429 with ``Retry-After`` and
  ``X-RateLimit-Key-Kind: global``. A per-peer bucket would put every visitor
  behind the frontend host's few egress addresses into one.

Then, in order:

1. **Body** — the raw body is parsed as a JSON object whatever its
  ``Content-Type`` (a beacon may send ``text/plain`` to stay a CORS-simple
  request). Not JSON, or not an object: 400.
2. **Origin** — the request's ``Origin``, or when that is absent its
  ``Referer``'s origin, must be one the CORS middleware answers
  (``app.core.cors.origin_is_allowed``), and the event's own ``origin`` must
  name the same origin: else 403.
3. **Validation** — :class:`ClientTelemetryEventIn`: else 422, naming each
  failing field and never echoing its value. Unknown fields are ignored, so a
  frontend deployed ahead of the backend still lands; the free-text and
  identifying fields the event type carries (``error_message_norm``,
  ``stack_top``, ``error_name``, ``request_path_tmpl``, ``http_status``,
  ``browser_family``, ``client_ts``, ``event_id``) are among them, so they are
  discarded here and never stored.
4. **Opt-out** — ``opt_out: true`` answers 204 and stores nothing.
5. **Store** — the event is folded into its receive-minute bucket: 204.

Nothing logs the caller's address on this path (plan D6):
``app.core.log_sanitizer.is_unlogged_caller_path`` names it to the request log,
the request-id middleware, the ``uvicorn.access`` log and the catch-all
exception handler. Nor does Sentry receive it: ``app.core.sentry_config``
sends an ingest error with its stack, exception, path and method alone (no
URL built from the caller's ``Host``, no request headers or body, no frame
locals, no sampling context from the caller's ``baggage``) and drops the
ingest's sampled transactions.

``GET /api/v1/client-telemetry/window`` — coord's read
======================================================

Authorised by a coord-signed bearer (plan D3): verified against coord's JWKS
(``app.services.coord_jwks``), with ``token_kind == "coord_service"``,
``sub == "coord-client-telemetry-observer"`` and a lifetime of at most
:data:`OBSERVER_TOKEN_MAX_TTL_S` seconds. Any other bearer, or none, is a 401;
an unreachable JWKS is a 503. The memory proxy's subject is refused here, and
the memory routes refuse this one (``memory._principal_from_service_claims``).

The answer is the cross-repo contract coord's observer will parse (its
``WebAggregateSource``, plan Phase 6): :class:`ClientTelemetryWindow`. An
empty window answers 200 with zero counts and empty lists.
"""

from __future__ import annotations

import json
import re
from datetime import UTC, datetime
from typing import Annotated, Any, Literal, NoReturn
from urllib.parse import urlsplit

import structlog
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    ValidationError,
    field_validator,
    model_validator,
)
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import ClientDisconnect

from app.api.deps import get_async_db
from app.api.strict_query import StrictQueryRoute
from app.core.cors import origin_is_allowed
from app.middleware.rate_limit import (
    get_client_telemetry_global_identifier,
    user_limiter,
)
from app.services import client_telemetry_store as store
from app.services.coord_jwks import (
    CoordJWKSUnavailableError,
    CoordTokenInvalidError,
    coord_jwks_client,
    jwks_failure_log_fields,
)

logger = structlog.get_logger(__name__)

#: ``StrictQueryRoute``: a query key a handler here does not declare is a 422,
#: so a misspelt ``release`` filter cannot read as the all-release window.
router = APIRouter(route_class=StrictQueryRoute)

#: The ingest's one constant-key bucket. Plan D9 sized it from 600: the peak
#: estimate is 4 x 23 page loads/min + 179 incidents/h / 60 = about 95
#: events/min, and 600 is not 10 x that, so it is raised to 1000 before W1
#: merges, as D9 directs. The two inputs are Phase 1's measurements, recorded
#: in coord finding eb9382ed-0507-4cfe-8bad-4946f2e13a63 (the busiest minute's
#: page loads, the busiest hour's incidents). Phase 10's soak counts this
#: route's ``rate_limit_refused`` lines: any refusal means the limit is
#: clipping data.
CLIENT_TELEMETRY_INGEST_LIMIT = "1000 per minute"

#: Coord's service-token kind (``memory.COORD_SERVICE_TOKEN_KIND``) and the
#: one subject this route admits (plan D3).
COORD_SERVICE_TOKEN_KIND = "coord_service"
CLIENT_TELEMETRY_OBSERVER_SUBJECT = "coord-client-telemetry-observer"

#: The observer's token lives 300 s: plan D3 sets that lifetime, and coord will
#: mint it (``issue_client_telemetry_reader`` in coord's ``jwt.rs``, plan Phase
#: 6) with ``iat`` and ``exp`` that far apart. A token claiming a longer life,
#: or none, is refused. ``verify_token`` allows 30 s of clock skew either side
#: (``coord_jwks._CLOCK_SKEW_LEEWAY_S``), accepting a token from 30 s before
#: its ``iat`` to 30 s after its ``exp``, so a leaked one reads this route for
#: at most 360 s of this backend's clock.
OBSERVER_TOKEN_MAX_TTL_S = 300

#: The lowest ``sample_rate`` accepted: one page load in a hundred. Plan D4
#: names it, and the beacon clamps its configured rate to it. A
#: ``page_view`` weighs ``count / sample_rate``, so the floor bounds what one
#: anonymous event adds to ``estimated_sessions``: at most 1000 / 0.01 = 1e5,
#: a hundred times its unsampled weight. A floor of 1e-6 let one post add 1e9,
#: and a rate nearer zero overflows the weight to infinity, which would fail
#: every window read for the row's 15 minutes. An event with no rate reads as 1.
SAMPLE_RATE_FLOOR = 0.01

FailureClass = Literal[
    "cors",
    "network",
    "dns",
    "timeout",
    "http_4xx",
    "http_5xx",
    "opaque",
    # A report-only policy's violation: nothing was blocked, so the window does
    # not count it as an incident (``client_telemetry_store.REPORT_ONLY``).
    "report_only",
]
VitalName = Literal["LCP", "INP", "CLS"]
VitalRating = Literal["good", "needs-improvement", "poor"]

#: The C0 controls, DEL, the C1 controls, and Unicode's line and paragraph
#: separators. Postgres refuses a NUL in a ``text`` value, so one that passed
#: validation would fail the INSERT as a 500; a line-oriented reader of the
#: window would split on several of the rest; and none of them belongs in a
#: surface, an origin, a release or a route.
_CONTROL_CHARACTER = re.compile(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]")

#: An ``@``, or a ``%40`` whose ``%`` was itself encoded any number of times. The
#: beacon looks for the same in a path (``looksLikeIdentifier`` in ``scrub.ts``).
#: Decoding the value until nothing changes would find more, such as
#: ``%25%34%30``, but the route is anonymous, and 16 KiB of a ``%40`` encoded over
#: and over takes over 8,000 passes.
_AT_SIGN = re.compile(r"@|%(?:25)*40")

#: A lone surrogate, which JSON's ``\uD800`` escape carries and UTF-8 cannot
#: encode: the driver would fail to send one, a 500 whose error text quotes
#: the value. Pydantic refuses one (``string_unicode``) only in a field it
#: constrains, and a plain ``str`` field added later would let one through, so
#: the same validator refuses it in every text field, whatever its constraints.
_LONE_SURROGATE = re.compile(r"[\ud800-\udfff]")

#: The same rule as a ``pattern``, for the window's query filters.
NO_CONTROL_CHARACTERS = r"^[^\x00-\x1f\x7f-\x9f\u2028\u2029]*$"

_DEFAULT_PORTS = {"http": 80, "https": 443}

# ---------------------------------------------------------------------------
# Origins
# ---------------------------------------------------------------------------


def canonical_origin(value: str, *, default_scheme: str | None = None) -> str | None:
    """``scheme://host[:port]``, lower-cased, a scheme's default port dropped.

    ``None`` when ``value`` is not an origin: a path, query, fragment or
    user-info part, no host, or (unless ``default_scheme`` supplies one) no
    scheme.
    """
    candidate = value.strip()
    if not candidate or "@" in candidate:
        return None
    if "://" not in candidate:
        if default_scheme is None:
            return None
        candidate = f"{default_scheme}://{candidate}"
    try:
        parts = urlsplit(candidate)
        port = parts.port
    except ValueError:
        return None
    scheme = parts.scheme.lower()
    host = parts.hostname or ""
    if not scheme or not host:
        return None
    if parts.path not in ("", "/") or parts.query or parts.fragment:
        return None
    if ":" in host:
        host = f"[{host}]"
    if port is not None and port != _DEFAULT_PORTS.get(scheme):
        host = f"{host}:{port}"
    return f"{scheme}://{host}"


def normalize_origin(value: str) -> str | None:
    """The stored form of an origin: ``https://<host>[:port]``. A bare host is
    accepted (``qontinui.io``)."""
    canonical = canonical_origin(value, default_scheme="https")
    if canonical is None:
        return None
    return "https://" + canonical.split("://", 1)[1]


def request_origin(request: Request) -> str | None:
    """The origin the request came from: its ``Origin`` header, else the
    origin of its ``Referer``, else ``None``.

    ``Origin`` is returned as sent (an opaque ``null`` included), because the
    CORS rule it is checked against compares exactly.
    """
    origin = request.headers.get("origin")
    if origin:
        return origin
    referer = request.headers.get("referer")
    if not referer:
        return None
    try:
        parts = urlsplit(referer)
    except ValueError:
        return None
    if not parts.scheme or not parts.netloc or "@" in parts.netloc:
        return None
    return f"{parts.scheme.lower()}://{parts.netloc.lower()}"


# ---------------------------------------------------------------------------
# The event
# ---------------------------------------------------------------------------


class ClientTelemetryEventIn(BaseModel):
    """One beacon event, as the ingest accepts it.

    Every text value is bounded, and one containing ``@`` or ``%40`` is refused,
    however often that ``%`` was itself encoded: an address or an e-mail in a
    "template" means the client failed to scrub it. So is one containing a
    control character (U+0000-U+001F or U+007F-U+009F), a line or paragraph
    separator (U+2028, U+2029) or a lone surrogate (U+D800-U+DFFF).
    ``route_template`` loses any ``?…`` or ``#…`` before its length is checked.
    ``request_host`` is a lower-case name of letters, digits, ``.``, ``-`` and
    ``_``, or an IPv6 address in brackets, with or without a port of at most
    65535. A browser can report other characters in a host, and the beacon sends
    ``_`` for each. ``vital_name`` and ``vital_rating`` are required for a
    ``web_vital`` and are dropped from any other kind.
    """

    model_config = ConfigDict(extra="ignore")

    kind: store.StoredKind
    surface: str = Field(min_length=1, max_length=32)
    origin: str = Field(
        min_length=1,
        max_length=300,
        description="The page origin; stored as https://<host>[:port].",
    )
    release: str | None = Field(default=None, max_length=100)
    route_template: str | None = Field(default=None, max_length=16 * 1024)
    request_host: str | None = Field(
        default=None,
        pattern=r"^(\[[0-9a-f:.]{2,45}\]|[a-z0-9._-]{1,253})(:[0-9]{1,5})?$",
    )
    failure_class: FailureClass | None = None
    vital_name: VitalName | None = None
    vital_rating: VitalRating | None = None
    session_hash: str = Field(pattern=r"^[0-9a-f]{8}$")
    count: int = Field(default=1, ge=1, le=1000)
    sample_rate: float = Field(
        default=1.0, ge=SAMPLE_RATE_FLOOR, le=1.0, allow_inf_nan=False
    )
    opt_out: bool = False

    @field_validator(
        "surface", "origin", "release", "route_template", "request_host", mode="before"
    )
    @classmethod
    def _refuse_unscrubbed_text(cls, value: Any) -> Any:
        if isinstance(value, str):
            if _AT_SIGN.search(value):
                raise ValueError("must not contain '@', encoded or not")
            if _CONTROL_CHARACTER.search(value):
                raise ValueError("must not contain a control or separator character")
            if _LONE_SURROGATE.search(value):
                raise ValueError("must not contain a lone surrogate")
        return value

    @field_validator("origin")
    @classmethod
    def _normalize_origin(cls, value: str) -> str:
        normalized = normalize_origin(value)
        if normalized is None:
            raise ValueError("must be an origin: [scheme://]host[:port]")
        return normalized

    @field_validator("request_host")
    @classmethod
    def _refuse_an_impossible_port(cls, value: str | None) -> str | None:
        if value is not None:
            # Reading the port is the check: over 65535 it raises ValueError.
            _ = urlsplit(f"//{value}").port
        return value

    @field_validator("route_template")
    @classmethod
    def _strip_query_and_fragment(cls, value: str | None) -> str | None:
        if value is None:
            return None
        for separator in ("?", "#"):
            value = value.split(separator, 1)[0]
        if len(value) > 200:
            raise ValueError("must be at most 200 characters without its query")
        return value

    @model_validator(mode="after")
    def _vitals_belong_to_web_vital(self) -> ClientTelemetryEventIn:
        if self.kind == store.WEB_VITAL:
            if self.vital_name is None or self.vital_rating is None:
                raise ValueError("a web_vital needs vital_name and vital_rating")
        else:
            self.vital_name = None
            self.vital_rating = None
        return self

    def to_bucket_event(self) -> store.BucketEvent:
        return store.BucketEvent(
            surface=self.surface,
            origin=self.origin,
            release=self.release or "",
            kind=self.kind,
            route_template=self.route_template or "",
            request_host=self.request_host or "",
            failure_class=self.failure_class or "",
            vital_name=self.vital_name or "",
            vital_rating=self.vital_rating or "",
            session_hash=self.session_hash,
            count=self.count,
            sample_rate=self.sample_rate,
        )


def _refuse(status_code: int, error: str, message: str, **extra: Any) -> NoReturn:
    raise HTTPException(
        status_code=status_code,
        detail={"error": error, "message": message, **extra},
    )


def _refuse_json_constant(constant: str) -> Any:
    raise ValueError(f"{constant} is not JSON")


def _parse_event_body(raw: bytes) -> dict[str, Any]:
    try:
        payload = json.loads(raw, parse_constant=_refuse_json_constant)
    except (ValueError, UnicodeDecodeError, RecursionError):
        _refuse(
            status.HTTP_400_BAD_REQUEST,
            "telemetry_event_invalid_json",
            "A telemetry event must be one JSON object.",
        )
    if not isinstance(payload, dict):
        _refuse(
            status.HTTP_400_BAD_REQUEST,
            "telemetry_event_invalid_json",
            "A telemetry event must be one JSON object.",
        )
    return payload


def _require_allowed_origin(request: Request, payload: dict[str, Any]) -> None:
    sent_from = request_origin(request)
    if sent_from is None or not origin_is_allowed(sent_from):
        _refuse(
            status.HTTP_403_FORBIDDEN,
            "telemetry_origin_refused",
            "A telemetry event is accepted only from an allowed page origin.",
        )
    claimed = payload.get("origin")
    claimed_origin = (
        canonical_origin(claimed, default_scheme="https")
        if isinstance(claimed, str)
        else None
    )
    if claimed_origin is None or claimed_origin != canonical_origin(sent_from):
        _refuse(
            status.HTTP_403_FORBIDDEN,
            "telemetry_origin_mismatch",
            "A telemetry event's origin must be the page origin it was sent from.",
        )


@router.post(
    "/events",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    summary="Ingest one client-telemetry event",
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/json": {
                    "schema": ClientTelemetryEventIn.model_json_schema()
                }
            },
        }
    },
    responses={
        400: {"description": "The body is not one JSON object."},
        403: {
            "description": "The page origin is not allowed, or the event names another."
        },
        413: {"description": "The body is over 16 KiB (telemetry_event_too_large)."},
        422: {"description": "The event failed validation; no value is echoed."},
        429: {
            "description": "The ingest's constant-key limit refused it (X-RateLimit-Key-Kind: global)."
        },
    },
)
@user_limiter.limit(
    CLIENT_TELEMETRY_INGEST_LIMIT, key_func=get_client_telemetry_global_identifier
)
async def ingest_client_telemetry_event(
    request: Request,
    db: AsyncSession = Depends(get_async_db),
) -> Response:
    """Validate one event and fold it into its receive-minute bucket."""
    try:
        raw = await request.body()
    except ClientDisconnect:
        # The caller sent part of a body and left. FastAPI answers 400 for a
        # declared body it could not read; this one is read here, and left
        # unguarded it is a 500 and an ERROR line per request.
        _refuse(
            status.HTTP_400_BAD_REQUEST,
            "telemetry_event_incomplete",
            "The telemetry event did not arrive whole.",
        )
    payload = _parse_event_body(raw)
    _require_allowed_origin(request, payload)
    try:
        event = ClientTelemetryEventIn.model_validate(payload)
    except ValidationError as exc:
        _refuse(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "telemetry_event_invalid",
            "The telemetry event failed validation.",
            details=[
                {
                    "field": ".".join(str(part) for part in error["loc"]),
                    "type": error["type"],
                }
                for error in exc.errors(include_url=False, include_input=False)
            ],
        )
    if event.opt_out:
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    await store.upsert_event(db, event.to_bucket_event())
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------------------
# The window
# ---------------------------------------------------------------------------

_observer_bearer = HTTPBearer(auto_error=False)


def _unauthorized(message: str) -> NoReturn:
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail={"error": "client_telemetry_observer_unauthorized", "message": message},
        headers={"WWW-Authenticate": "Bearer"},
    )


def _lifetime_within_bound(claims: dict[str, Any]) -> bool:
    issued, expires = claims.get("iat"), claims.get("exp")
    numeric = (int, float)
    if isinstance(issued, bool) or isinstance(expires, bool):
        return False
    if not isinstance(issued, numeric) or not isinstance(expires, numeric):
        return False
    return 0 < expires - issued <= OBSERVER_TOKEN_MAX_TTL_S


async def require_client_telemetry_observer(
    credentials: Annotated[
        HTTPAuthorizationCredentials | None, Depends(_observer_bearer)
    ],
) -> None:
    """Admit only coord's client-telemetry observer (plan D3)."""
    if credentials is None:
        _unauthorized("A coord client-telemetry observer token is required.")
    try:
        claims = await coord_jwks_client.verify_token(credentials.credentials)
    except CoordJWKSUnavailableError as exc:
        logger.error(
            "client_telemetry_window_jwks_unavailable", **jwks_failure_log_fields(exc)
        )
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "error": "client_telemetry_observer_auth_unavailable",
                "message": "Observer authentication is temporarily unavailable.",
            },
        ) from exc
    except CoordTokenInvalidError:
        _unauthorized("The token is not a valid coord-signed token.")
    if (
        claims.get("token_kind") != COORD_SERVICE_TOKEN_KIND
        or claims.get("sub") != CLIENT_TELEMETRY_OBSERVER_SUBJECT
    ):
        _unauthorized("The token is not coord's client-telemetry observer token.")
    if not _lifetime_within_bound(claims):
        _unauthorized(
            f"The observer token must carry iat and exp at most "
            f"{OBSERVER_TOKEN_MAX_TTL_S} s apart."
        )


class TelemetryKindCount(BaseModel):
    kind: str
    events: int
    sessions: int


class TelemetryHostCount(BaseModel):
    kind: str
    request_host: str
    events: int
    sessions: int


class TelemetryAuthCallback(BaseModel):
    page_loads: int
    failure_sessions: int


class TelemetryVitalCount(BaseModel):
    name: str
    rating: str
    events: int


class ClientTelemetryWindow(BaseModel):
    """The window, as coord's observer reads it.

    ``observed_sessions`` counts distinct page loads over every row;
    ``estimated_sessions`` is the rounded sum of ``page_view`` weights (page
    loads the sampled ones stand for); ``error_sessions`` counts distinct page
    loads with any incident kind. ``kinds`` holds the incident kinds observed;
    ``hosts`` the ``cors_failure`` / ``csp_violation`` / ``fetch_failure`` rows
    that name a host (violations of a report-only policy are listed here and
    counted in neither ``error_sessions`` nor ``kinds``),
    at most 200 hosts of each kind: those seen by the most page loads, then
    with the most events, then first by name. ``hosts_truncated_kinds`` names
    the kinds with hosts left out: a host of such a kind that is not listed was
    not necessarily unobserved, and since the ingest is public, a sender can
    choose which hosts make the list;
    ``auth_callback.page_loads`` the distinct page loads whose ``page_view``
    was on ``/auth/callback``. Window bounds are UTC, minute-aligned, start
    inclusive and end exclusive.
    """

    surface: str
    origin: str
    release: str | None
    window_start: str
    window_end: str
    observed_sessions: int
    estimated_sessions: int
    error_sessions: int
    kinds: list[TelemetryKindCount]
    hosts: list[TelemetryHostCount]
    hosts_truncated_kinds: list[str]
    auth_callback: TelemetryAuthCallback
    vitals: list[TelemetryVitalCount]


def _utc_z(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


@router.get(
    "/window",
    response_model=ClientTelemetryWindow,
    summary="Coord's read of the client-telemetry aggregate",
    responses={
        401: {"description": "No coord client-telemetry observer token."},
        503: {"description": "Coord's JWKS could not be read."},
    },
)
async def read_client_telemetry_window(
    _observer: Annotated[None, Depends(require_client_telemetry_observer)],
    surface: Annotated[
        str, Query(min_length=1, max_length=32, pattern=NO_CONTROL_CHARACTERS)
    ],
    origin: Annotated[
        str,
        Query(
            min_length=1,
            max_length=300,
            pattern=NO_CONTROL_CHARACTERS,
            description="The page origin, bare (qontinui.io) or with a scheme.",
        ),
    ],
    db: Annotated[AsyncSession, Depends(get_async_db)],
    minutes: Annotated[int, Query(ge=1, le=60)] = 15,
    release: Annotated[
        str | None, Query(max_length=100, pattern=NO_CONTROL_CHARACTERS)
    ] = None,
) -> ClientTelemetryWindow:
    """The last ``minutes`` complete minutes for one surface and origin."""
    normalized = normalize_origin(origin)
    if normalized is None:
        _refuse(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "telemetry_window_invalid_origin",
            "origin must be [scheme://]host[:port].",
        )
    window = await store.read_window(
        db, surface=surface, origin=normalized, minutes=minutes, release=release
    )
    return ClientTelemetryWindow(
        surface=window.surface,
        origin=window.origin,
        release=window.release,
        window_start=_utc_z(window.window_start),
        window_end=_utc_z(window.window_end),
        observed_sessions=window.observed_sessions,
        estimated_sessions=window.estimated_sessions,
        error_sessions=window.error_sessions,
        kinds=[
            TelemetryKindCount(kind=k.kind, events=k.events, sessions=k.sessions)
            for k in window.kinds
        ],
        hosts=[
            TelemetryHostCount(
                kind=h.kind,
                request_host=h.request_host,
                events=h.events,
                sessions=h.sessions,
            )
            for h in window.hosts
        ],
        hosts_truncated_kinds=window.hosts_truncated_kinds,
        auth_callback=TelemetryAuthCallback(
            page_loads=window.auth_callback_page_loads,
            failure_sessions=window.auth_callback_failure_sessions,
        ),
        vitals=[
            TelemetryVitalCount(name=v.name, rating=v.rating, events=v.events)
            for v in window.vitals
        ],
    )
