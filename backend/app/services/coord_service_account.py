"""Coord service-account bridge.

`CoordServiceAccountClient` is the web backend's single trusted identity at
qontinui-coord. It obtains a 4h service JWT via
`POST /coord/auth/service-token` (admin-secret gated), refreshes it
~5 min before expiry on a jittered background loop, and is used by device
pairing (`app/api/v1/endpoints/devices.py`, `app/api/v1/endpoints/pair_codes.py`)
to authenticate to coord's device-identity surface — forwarding the
authenticated end-user as `X-Qontinui-User-Id` so coord can
dual-identity-audit (`service_principal` = our sub, `acting_user` = the
human).

Auth-bridge contract (Option 3, locked + tested coord-side at
`strategy-phase-1-coord`): coord issues, web refetches <4h. The
private signing key never leaves coord; we only ever hold the
issued token string. We never mint or verify JWTs locally — `exp`
comes back in the issuance response, so no JWT library is needed.

Enablement: the feature is OFF until `COORD_ADMIN_SECRET` is set.
Unset = intentionally disabled (endpoints 503), web starts normally
(coord isn't deployed yet — code lands now, goes live later).
Set-but-refused (wrong secret, a COORD_URL no request can be sent to) = misconfig = the start
ends. Set-but-unanswered (timeout, connection error, 408/429/5xx) says
nothing about this process, so the start goes on without a token: the
refresh loop keeps asking, the routes that need the token answer 503, and
``GET /api/v1/health`` reads ``degraded`` until coord answers (plan
``2026-12-29-devops-web-cannot-start-while-coord-does-not-answer``).

This module was extracted from the former `app/services/strategy.py`
(plan `2026-09-20-remove-the-strategy-collaboration-feature`, Phase 2) as
a pure move with no behaviour change: this client is ALSO the web
backend's service-account bridge to coord, used by device pairing, and
that usage predates and outlives the deleted Strategy collaboration
feature — only the device-pairing bridge survives here.
"""

from __future__ import annotations

import asyncio
import random
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal

import httpx

from app.config.logging_config import get_logger
from app.core.config import settings

logger = get_logger(__name__)

# Refresh this many seconds before `exp` (design §8: 4h TTL, 5min
# buffer). The jitter spreads refreshes so N web workers don't stampede
# coord at the same instant.
_REFRESH_BUFFER_S = 300
_JITTER_S = 30
# Backoff when a refresh fails mid-life (token still valid for a while;
# retry well before it actually expires).
_RETRY_BACKOFF_S = 30
# A token this close to `exp` is not handed out: it could expire on the way.
_EXPIRY_MARGIN_S = 30
# One mint attempt, whole. httpx's own timeout bounds each phase (connect,
# write, every read), so alone it lets a slow answer take any length of time.
# The phase bound is shorter so that the error usually names the phase.
_MINT_TIMEOUT_S = 10.0
_MINT_PHASE_TIMEOUT_S = 8.0
# How long a failed mint answers for later callers, so they fail at once
# instead of waiting out an attempt. Longer than the refresh loop's sleep plus
# its next attempt: while the loop runs, no request ever waits for a stall.
_FAILURE_MEMORY_S = _RETRY_BACKOFF_S + _MINT_TIMEOUT_S + 5


class CoordServiceAccountDisabledError(RuntimeError):
    """Raised when a coord service-account call is attempted but the
    feature is off (COORD_ADMIN_SECRET unset). Surfaced as HTTP 503."""


class CoordServiceTokenError(RuntimeError):
    """Coord issued no service token. The message may quote coord, so log it
    and never answer a request with it."""


class CoordServiceTokenRefusedError(CoordServiceTokenError):
    """Coord refused this process's configuration, or COORD_URL cannot be
    called at all. Asking again does not help; ends a start."""


class CoordServiceTokenUnavailableError(CoordServiceTokenError):
    """Coord did not answer, or answered that it cannot right now. Says
    nothing about this process; never ends a start."""


@dataclass(frozen=True, slots=True)
class _MintFailure:
    """A failed mint, without the exception: its traceback would keep the
    frames of the request that met it alive."""

    kind: type[CoordServiceTokenError]
    message: str
    at: float  # time.monotonic() when the attempt ended


@dataclass(frozen=True, slots=True)
class CoordServiceTokenState:
    """What the health route may say about the token. ``reason`` and ``since``
    are set only when ``status`` is ``degraded``."""

    status: Literal["healthy", "degraded", "disabled"]
    reason: Literal["unanswered", "refused"] | None = None
    since: datetime | None = None


class CoordServiceAccountClient:
    def __init__(
        self,
        coord_url: str,
        admin_secret: str | None,
        service_name: str,
    ) -> None:
        self._coord_url = coord_url.rstrip("/")
        self._admin_secret = admin_secret
        self._service_name = service_name
        self._token: str | None = None
        self._exp: int = 0  # unix seconds
        self._created_at = time.time()
        self._failure: _MintFailure | None = None
        self._lock = asyncio.Lock()
        self._refresh_task: asyncio.Task | None = None

    @property
    def enabled(self) -> bool:
        return bool(self._admin_secret)

    # -- token lifecycle ------------------------------------------------

    async def _mint(self) -> None:
        """Obtain a fresh service token from coord. Raises
        :class:`CoordServiceTokenError` on failure, and remembers it."""
        try:
            self._token, self._exp = await self._request_token()
        except CoordServiceTokenError as exc:
            self._failure = _MintFailure(type(exc), str(exc), time.monotonic())
            raise
        self._failure = None
        logger.info(
            "coord_service_account_token_minted",
            exp=self._exp,
            ttl_s=self._exp - int(time.time()),
        )

    async def _request_token(self) -> tuple[str, int]:
        """One attempt: ``(token, exp)``, or which of the two failures it was."""
        assert self._admin_secret is not None
        try:
            # The client first: building it loads the CA store, which is not
            # coord's time.
            async with (
                httpx.AsyncClient(timeout=_MINT_PHASE_TIMEOUT_S) as c,
                asyncio.timeout(_MINT_TIMEOUT_S),
            ):
                resp = await c.post(
                    f"{self._coord_url}/coord/auth/service-token",
                    headers={"X-Coord-Admin-Secret": self._admin_secret},
                    json={
                        "service_name": self._service_name,
                        "scopes": {"git_read": ["*"], "strategy_admin": True},
                    },
                )
        except (
            httpx.InvalidURL,
            httpx.UnsupportedProtocol,
            # What httpx calls a header it may not send, e.g. a secret that
            # ends in a newline.
            httpx.LocalProtocolError,
            # A secret that is not ASCII.
            UnicodeEncodeError,
        ) as exc:
            raise CoordServiceTokenRefusedError(
                f"coord service-token request cannot be sent: {type(exc).__name__}"
            ) from None  # httpx's text quotes the header, so the secret
        except (httpx.HTTPError, TimeoutError) as exc:
            raise CoordServiceTokenUnavailableError(
                f"coord did not answer the service-token mint: "
                f"{type(exc).__name__}: {exc}"
            ) from exc

        # Only an error's body: any other may hold a token.
        said = str(resp.status_code)
        if resp.status_code >= 400:
            said += f" {resp.text[:200]}"
        if resp.status_code in (408, 429) or resp.status_code >= 500:
            raise CoordServiceTokenUnavailableError(
                f"coord cannot mint a service token now: {said}"
            )
        if resp.status_code != 200:
            raise CoordServiceTokenRefusedError(
                f"coord refused the service-token mint: {said}"
            )
        try:
            body = resp.json()
            token, exp = body["token"], int(body["exp"])
            seconds_left = exp - time.time()
        except (KeyError, TypeError, ValueError, OverflowError) as exc:
            # Never the body here: it may hold a token beside a bad `exp`.
            raise CoordServiceTokenRefusedError(
                "coord answered the service-token mint without a usable token"
            ) from exc
        if not isinstance(token, str) or not token:
            raise CoordServiceTokenRefusedError(
                "coord answered the service-token mint without a usable token"
            )
        if seconds_left <= _EXPIRY_MARGIN_S:
            # The two clocks disagree, or coord is wrong; not our configuration.
            raise CoordServiceTokenUnavailableError(
                "coord answered the service-token mint with an expired token"
            )
        return token, exp

    def _seconds_left(self) -> float:
        """Until the held token expires; 0 when there is none."""
        return self._exp - time.time() if self._token is not None else 0.0

    def _raise_recent_failure(self) -> None:
        failure = self._failure
        if failure is not None and time.monotonic() - failure.at < _FAILURE_MEMORY_S:
            raise failure.kind(failure.message)

    async def _ensure_token(self) -> str:
        """Return a token that has not expired, minting only when there is none.

        A held token is returned without the lock, so a refresh that hangs or
        fails takes nothing from requests while the old token still works;
        inside the refresh buffer only :meth:`_refresh_loop` mints. Without a
        token, concurrent requests share one attempt, and its failure answers
        for :data:`_FAILURE_MEMORY_S`, also while the loop's next attempt
        holds the lock."""
        if not self.enabled:
            raise CoordServiceAccountDisabledError("COORD_ADMIN_SECRET not set")
        if self._seconds_left() <= _EXPIRY_MARGIN_S:
            self._raise_recent_failure()
            async with self._lock:
                if self._seconds_left() <= _EXPIRY_MARGIN_S:
                    self._raise_recent_failure()  # of the attempt just waited for
                    await self._mint()
        assert self._token is not None
        return self._token

    def token_state(self) -> CoordServiceTokenState:
        """Whether requests have a token now. Reads memory only, never mints."""
        if not self.enabled:
            return CoordServiceTokenState("disabled")
        if self._seconds_left() > _EXPIRY_MARGIN_S:
            return CoordServiceTokenState("healthy")
        refused = self._failure is not None and issubclass(
            self._failure.kind, CoordServiceTokenRefusedError
        )
        since = (
            self._created_at if self._token is None else self._exp - _EXPIRY_MARGIN_S
        )
        return CoordServiceTokenState(
            "degraded",
            reason="refused" if refused else "unanswered",
            since=datetime.fromtimestamp(since, UTC),
        )

    async def _refresh_loop(self) -> None:
        """Background: sleep until ~5 min before expiry (jittered), then
        re-mint. Without a token, or after an error, sleep the short backoff."""
        while True:
            await asyncio.sleep(
                max(
                    _RETRY_BACKOFF_S,
                    self._seconds_left()
                    - _REFRESH_BUFFER_S
                    + random.uniform(-_JITTER_S, _JITTER_S),
                )
            )
            try:
                async with self._lock:
                    # A request may have minted while this slept. The jitter can
                    # wake it early, hence the slack.
                    if self._seconds_left() <= _REFRESH_BUFFER_S + _JITTER_S:
                        await self._mint()
            except CoordServiceTokenRefusedError as exc:
                # Not the end of the process: it is serving.
                logger.error("coord_service_account_token_refused", error=str(exc))
            except Exception as exc:  # noqa: BLE001 — loop must survive
                logger.warning(
                    "coord_service_account_token_refresh_failed", error=str(exc)
                )

    async def check(self) -> None:
        """The one mint a start makes; all a deploy candidate runs of
        :meth:`startup`. Disabled → no-op. Raises when coord refuses, and only
        warns when coord does not answer."""
        if not self.enabled:
            return
        try:
            await self._mint()
        except CoordServiceTokenUnavailableError as exc:
            logger.warning(
                "coord_service_account_started_without_token", error=str(exc)
            )

    async def startup(self) -> None:
        """Called from app startup. Disabled → no-op. Enabled →
        :meth:`check`, then spawn the refresh loop."""
        if not self.enabled:
            logger.warning(
                "coord_service_account_disabled",
                reason="COORD_ADMIN_SECRET not set — coord service-account bridge is off",
            )
            return
        await self.check()
        self._refresh_task = asyncio.create_task(self._refresh_loop())
        logger.info("coord_service_account_started", coord_url=self._coord_url)

    async def shutdown(self) -> None:
        if self._refresh_task is not None:
            self._refresh_task.cancel()

    # -- proxied reads --------------------------------------------------

    async def _headers(self, acting_user_id: str | None) -> dict[str, str]:
        """The service bearer, plus the acting human when there is one. A
        scheduler tick acts for nobody, so it sends no ``X-Qontinui-User-Id``."""
        token = await self._ensure_token()
        headers = {"Authorization": f"Bearer {token}"}
        if acting_user_id is not None:
            headers["X-Qontinui-User-Id"] = acting_user_id
        return headers

    async def _post(
        self,
        path: str,
        acting_user_id: str | None,
        json_body: object | None = None,
    ) -> tuple[int, object]:
        headers = await self._headers(acting_user_id)
        async with httpx.AsyncClient(timeout=10.0) as c:
            resp = await c.post(
                f"{self._coord_url}{path}",
                headers=headers,
                json=json_body,
            )
        # 204 No Content has no body to parse.
        if resp.status_code == 204 or not resp.content:
            return resp.status_code, None
        try:
            body: object = resp.json()
        except ValueError:
            body = {"error": resp.text[:500]}
        return resp.status_code, body

    async def get(
        self,
        path: str,
        *,
        params: dict[str, str] | None = None,
        timeout_s: float = 10.0,
    ) -> tuple[int, object]:
        """``GET`` ``path`` on coord as web's service principal, for web's OWN
        scheduled work — so no ``X-Qontinui-User-Id``: there is no end-user it
        acts for. First consumer: the ``followup_reconcile`` task reading
        coord's ``GET /coord/pr/{repo}/{n}/landed`` (plan
        ``2026-10-10-small-followups-are-recorded-but-nothing-burns-them-down``
        Phase 5).

        Returns ``(status_code, body)`` — the body parsed as JSON, or
        ``{"error": <text>}`` when it is not JSON, or ``None`` when empty.
        Raises :class:`CoordServiceAccountDisabledError` when the feature is
        off, and lets a mint failure (:class:`CoordServiceTokenError`, a
        ``RuntimeError``) or an httpx transport
        error propagate: the caller decides what an unreachable coord means.
        """
        token = await self._ensure_token()
        async with httpx.AsyncClient(timeout=timeout_s) as c:
            resp = await c.get(
                f"{self._coord_url}{path}",
                headers={"Authorization": f"Bearer {token}"},
                params=params,
            )
        if resp.status_code == 204 or not resp.content:
            return resp.status_code, None
        try:
            body: object = resp.json()
        except ValueError:
            body = {"error": resp.text[:500]}
        return resp.status_code, body

    # -- spend alerts (plan 2026-10-03-provider-reported-spend-…) ---------

    async def get_tenant_admins(self, tenant_id: str) -> tuple[int, object]:
        """``GET /coord/service/tenant-admins?tenant_id=`` — the tenant's
        coord admins (``{admins: [{operator_id, email, cognito_sub}]}``), read
        as web's service principal because a scheduler tick has no caller
        whose bearer could be forwarded. Raises
        :class:`CoordServiceAccountDisabledError` when the bridge is off."""
        return await self.get(
            "/coord/service/tenant-admins", params={"tenant_id": tenant_id}
        )

    async def post_spend_alert(self, body: dict[str, object]) -> tuple[int, object]:
        """``POST /coord/spend-alerts`` — the agents' delivery of a spend
        alert; tenant-scoped by ``body["tenant_id"]``. Acts for nobody (a
        scheduler tick), so no ``X-Qontinui-User-Id``."""
        return await self._post("/coord/spend-alerts", None, json_body=body)

    # -- device machine-key exchange (4b cold-start recovery) ------------

    async def mint_device_token(
        self, acting_user_id: str, device_id: str
    ) -> tuple[int, object]:
        """Mint a device JWT for ``device_id`` via coord's service-mint.

        Rides web's trusted service identity: coord's
        ``POST /devices/{device_id}/service-mint`` accepts our service
        bearer and resolves the device's owner/tenant server-side from
        ``coord.devices`` (web never asserts them). Used by the ``dmk_``
        exchange endpoint after web has verified the credential.

        Returns ``(status_code, body)``; raises
        :class:`CoordServiceAccountDisabledError` (via ``_ensure_token``)
        when the feature is off (COORD_ADMIN_SECRET unset) and
        :class:`CoordServiceTokenError` when coord issued web no token, so the
        caller can surface a 503. An httpx error is from the service-mint call
        itself.
        """
        return await self._post(
            f"/devices/{device_id}/service-mint",
            acting_user_id,
            json_body=None,
        )


# Process-wide singleton, wired in app startup.
coord_service_account = CoordServiceAccountClient(
    coord_url=settings.COORD_URL,
    admin_secret=settings.COORD_ADMIN_SECRET,
    service_name=settings.STRATEGY_SERVICE_NAME,
)
