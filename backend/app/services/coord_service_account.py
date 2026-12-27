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
Set-but-mint-fails (wrong secret / coord unreachable) = misconfig =
fail-fast at startup, per the prompt's "don't run indefinitely
without coord access".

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


class CoordServiceAccountDisabledError(RuntimeError):
    """Raised when a coord service-account call is attempted but the
    feature is off (COORD_ADMIN_SECRET unset). Surfaced as HTTP 503."""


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
        self._lock = asyncio.Lock()
        self._refresh_task: asyncio.Task | None = None

    @property
    def enabled(self) -> bool:
        return bool(self._admin_secret)

    # -- token lifecycle ------------------------------------------------

    async def _mint(self) -> None:
        """Obtain a fresh service token from coord. Raises on failure."""
        assert self._admin_secret is not None
        async with httpx.AsyncClient(timeout=10.0) as c:
            resp = await c.post(
                f"{self._coord_url}/coord/auth/service-token",
                headers={"X-Coord-Admin-Secret": self._admin_secret},
                json={
                    "service_name": self._service_name,
                    "scopes": {"git_read": ["*"], "strategy_admin": True},
                },
            )
        if resp.status_code != 200:
            raise RuntimeError(
                f"coord service-token mint failed: {resp.status_code} {resp.text[:200]}"
            )
        body = resp.json()
        self._token = body["token"]
        self._exp = int(body["exp"])
        logger.info(
            "coord_service_account_token_minted",
            sub=body.get("sub"),
            exp=self._exp,
            ttl_s=self._exp - int(time.time()),
        )

    async def _ensure_token(self) -> str:
        """Return a valid token, minting if absent or within the refresh
        buffer. Serialised so concurrent requests mint at most once."""
        if not self.enabled:
            raise CoordServiceAccountDisabledError("COORD_ADMIN_SECRET not set")
        async with self._lock:
            if self._token is None or self._exp - int(time.time()) <= _REFRESH_BUFFER_S:
                await self._mint()
            assert self._token is not None
            return self._token

    async def _refresh_loop(self) -> None:
        """Background: sleep until ~5 min before expiry (jittered), then
        re-mint. On error, short-backoff retry (token is still valid)."""
        while True:
            try:
                await self._ensure_token()
                sleep_s = max(
                    _RETRY_BACKOFF_S,
                    self._exp
                    - int(time.time())
                    - _REFRESH_BUFFER_S
                    + random.uniform(-_JITTER_S, _JITTER_S),
                )
            except Exception as exc:  # noqa: BLE001 — loop must survive
                logger.warning(
                    "coord_service_account_token_refresh_failed", error=str(exc)
                )
                sleep_s = _RETRY_BACKOFF_S
            await asyncio.sleep(sleep_s)

    async def check(self) -> None:
        """A deploy candidate's half of :meth:`startup`: the same fail-fast
        mint, without the refresh loop. Disabled → no-op."""
        if self.enabled:
            await self._mint()

    async def startup(self) -> None:
        """Called from app startup. Disabled → no-op. Enabled →
        fail-fast initial mint, then spawn the refresh loop."""
        if not self.enabled:
            logger.warning(
                "coord_service_account_disabled",
                reason="COORD_ADMIN_SECRET not set — coord service-account bridge is off",
            )
            return
        # Fail-fast: a wrong secret or unreachable coord is a misconfig
        # we want surfaced at boot, not as silent 5xx forever.
        await self._mint()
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
        off, and lets a mint failure (``RuntimeError``) or an httpx transport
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
        when the feature is off (COORD_ADMIN_SECRET unset) so the caller
        can surface a 503.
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
