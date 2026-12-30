"""Pydantic schemas for the unified device API surface.

Phase 5 of the Unified Devices Registry plan
(``D:/qontinui-root/plans/2026-05-18-unified-devices-registry.md``)
replaces the previous ``schemas/runner.py`` + ``schemas/runner_token.py``.

The canonical wire shape for a device row continues to come from
``qontinui_schemas`` (Phase 7 of the plan will rename the generated
module from ``per_type/runner.py`` → ``per_type/device.py``; until that
ships, the legacy ``Runner`` types are reused here for the response
payload).
"""

from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field
from qontinui_schemas.generated.per_type.runner import Runner as RunnerWire

from app.schemas.base import IsoDatetime


class DeviceTenantBinding(BaseModel):
    """One tenant a device is paired to, as coord reports it.

    Mirrors one element of the ``tenant_bindings`` array on coord's
    ``GET /coord/devices/by-user`` rows (``coord.tenant_devices``).
    """

    tenant_id: str = Field(..., description="Tenant identifier (UUID as a string).")
    tenant_slug: str | None = Field(
        default=None,
        description="Tenant slug when coord resolved one; ``null`` otherwise.",
    )
    last_active_at: str | None = Field(
        default=None,
        description=(
            "RFC 3339 timestamp of the binding's last activity; ``null`` when "
            "coord holds none."
        ),
    )


class DevicePrimaryConnection(BaseModel):
    """The latest connection of a device's primary runner, open or closed."""

    runner_version: str | None = Field(
        ...,
        description=(
            "Version the runner reported when it connected. ``null`` means no "
            "usable version is recorded, and says nothing about the runner's age."
        ),
    )
    last_seen_at: IsoDatetime = Field(
        ..., description="When the runner was last seen on this connection (UTC)."
    )
    connected: bool = Field(
        ..., description="True while this connection is the device's live one."
    )


class DeviceResponse(RunnerWire):
    """Response shape for ``GET /api/v1/devices`` and ``GET /api/v1/devices/{id}``.

    The canonical ``Runner`` wire entity from ``qontinui_schemas`` (which
    forbids extra keys, so it cannot be extended in place) plus the web's own
    per-device tenant-binding presentation, sourced from coord's
    ``GET /coord/devices/by-user``.

    ``tenant_bindings`` is **tri-state** and every consumer must keep it so:

    * ``null`` — UNKNOWN. Coord did not hydrate bindings (its
      ``coord.tenant_devices`` table is absent, or it predates the field).
      Never render this as "no tenants".
    * ``[]`` — coord measured ZERO bindings for this device.
    * a non-empty list — the tenants the device is paired to.

    ``last_primary_connection`` comes from this backend's own connection log.
    ``null`` means no primary runner of the caller has ever connected.
    """

    tenant_bindings: list[DeviceTenantBinding] | None = Field(
        default=None,
        description=(
            "Tenants this device is paired to. ``null`` means coord did not "
            "report bindings (UNKNOWN, never zero); ``[]`` means coord measured "
            "zero bindings."
        ),
    )
    last_primary_connection: DevicePrimaryConnection | None = Field(
        default=None,
        description=(
            "The latest connection of this device's primary runner under the "
            "calling user. ``null`` means none has ever connected."
        ),
    )


class DispatchDeviceRequest(BaseModel):
    """Request body for ``POST /api/v1/devices/{id}/dispatch``."""

    workflow_id: UUID = Field(..., description="Workflow to dispatch to the device.")
    payload: dict | None = Field(
        default=None,
        description="Optional opaque payload forwarded verbatim to the device.",
    )


class DispatchDeviceResponse(BaseModel):
    """Response body for ``POST /api/v1/devices/{id}/dispatch``."""

    run_id: str = Field(..., description="Server-side identifier for this dispatch.")
    dispatched_at: IsoDatetime
    transport: str = Field(
        ...,
        description="Transport used: ``ws`` (preferred) or ``http`` (fallback).",
    )


class DeviceConnectionResponse(BaseModel):
    """Slim response shape for one row in the device connections audit log."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    device_id: UUID
    user_id: UUID
    connected_at: IsoDatetime
    disconnected_at: IsoDatetime | None
    duration_seconds: int | None
    ip_address: str | None
    project_id: UUID | None
    session_id: str | None


class DeviceConnectionHistoryResponse(BaseModel):
    """One page of the device connections audit log.

    ``total`` counts every row matching the filters, not the rows in the page.
    """

    connections: list[DeviceConnectionResponse]
    total: int


class DeviceIdentityResponse(BaseModel):
    """Response shape for ``GET /api/v1/devices/me``.

    The device-principal identity resolved from a coord-issued device-token
    JWT: the device's own id, the paired operator (owning user), and the
    tenant the device belongs to. All three are emitted as UUID strings so
    the relay's ``_auth.ts`` can use them directly as a principal.
    """

    device_id: str
    user_id: str
    tenant_id: str


class PairConfirmRequest(BaseModel):
    """Request body for ``POST /api/v1/devices/pair-confirm``.

    Issued by the ``/connect-runner`` page after the user clicks
    "Connect". The web backend forwards ``(state, device_id)`` to coord's
    ``POST /coord/devices/pair-complete`` under its service token plus
    ``X-Qontinui-User-Id`` (the signed-in user), and coord returns the
    device-token JWT once it has verified that user's membership in the
    flow's tenant.
    """

    state: str = Field(
        ...,
        min_length=8,
        max_length=128,
        description="Pairing-flow nonce minted by coord's pair-start endpoint.",
    )
    device_id: str = Field(
        ...,
        description="Device UUID from machine.json, forwarded by the runner via the redirect URL.",
    )
    device_name: str | None = Field(
        default=None,
        max_length=255,
        description="User-supplied display name (defaults to runner hostname).",
    )


class PairConfirmTenantResult(BaseModel):
    """One tenant's outcome in a collect-mode (multi-tenant) pairing.

    Mirrors coord's ``pair-complete`` ``results[]`` entry. Deliberately has no
    token field: the tokens reach the runner only over coord's
    ``pair-collect``, never through the browser.
    """

    tenant_id: UUID
    status: str = Field(
        ...,
        description='"minted" or "skipped" (coord\'s vocabulary, passed through).',
    )
    skipped_reason: str | None = None


class PairConfirmResponse(BaseModel):
    """Response body for ``POST /api/v1/devices/pair-confirm``.

    The browser receives this and redirects the runner's local callback
    server to
    ``callback?state=<state>&token=<jwt>&token_id=<device_id>`` -- or, when
    ``collect`` is true (multi-tenant flow), to
    ``callback?state=<state>&token_id=<device_id>&collect=1`` with NO token,
    so no tenant credential ever rides a URL.
    """

    device_id: UUID
    token: str | None = Field(
        default=None,
        description=(
            "Coord-issued device-token JWT. Always present in the legacy "
            "single-tenant flow; optional in collect mode, where the runner "
            "fetches every tenant's token itself over pair-collect."
        ),
    )
    state: str = Field(..., description="Echoed pairing-flow nonce.")
    collect: bool = Field(
        default=False,
        description=(
            "True when coord ran a multi-tenant (collect-mode) flow. The page "
            "then redirects the runner's callback WITHOUT a token param; the "
            "runner collects the per-tenant tokens from coord's "
            "pair-collect with its PKCE-style verifier."
        ),
    )
    results: list[PairConfirmTenantResult] | None = Field(
        default=None,
        description="Per-tenant outcome of a collect-mode flow. Never carries tokens.",
    )


class PairCliRequest(BaseModel):
    """Request body for ``POST /api/v1/devices/pair-cli``.

    Headless analogue of the browser-mediated pair-confirm flow: the
    runner authenticates with its existing user access token (no browser
    redirect) and asks the web backend to mint a device-token JWT via
    coord. The backend proxies the request to coord's
    ``POST /coord/devices/pair-cli``, forwarding the caller's operator
    bearer and injecting ``user_id`` server-side.

    ``tenant_id`` is an optional HINT, not an authority: when a real tenant
    is supplied it is forwarded and coord validates it
    (``authorize_pairing_tenant`` refuses a tenant the principal cannot
    pair). When it is absent, coord derives the tenant from the operator
    bearer. The nil UUID is treated as absent — runner UI sign-in sends it
    as a placeholder on every first pairing, and forwarding it would fail
    coord's membership check. A refresh MUST send the tenant its credential
    is for, or coord's derivation silently re-points the device at the
    user's home tenant (plan
    ``2026-09-17-device-jwt-refresh-drops-the-requested-tenant-and-coord-mints-the-home-tenant``).
    """

    device_id: UUID = Field(
        ...,
        description="Stable device UUID the runner generated on first launch.",
    )
    hostname: str = Field(
        ...,
        min_length=1,
        max_length=255,
        description="Runner's hostname (used for display + audit).",
    )
    name: str | None = Field(
        default=None,
        max_length=255,
        description="Optional display name; defaults to hostname server-side.",
    )
    tenant_id: UUID | None = Field(
        default=None,
        description=(
            "Optional tenant the device JWT should be minted for. Coord "
            "validates membership; absent or the nil UUID means coord derives "
            "the tenant from the operator bearer."
        ),
    )


class PairCliResponse(BaseModel):
    """Response body for ``POST /api/v1/devices/pair-cli``.

    Mirrors :class:`PairConfirmResponse` minus the ``state`` echo
    (headless flow has no pairing nonce), plus a ``user_id`` echo so the
    runner-side ``PairCompleteResponse`` decoder (which has been
    ``{token, user_id, device_id?}`` shaped since the unify-devices
    migration) doesn't need a new variant. The runner stores the
    returned ``token`` as its device-JWT and uses it on the
    ``/api/v1/devices/ws`` connection.
    """

    device_id: UUID
    token: str = Field(..., description="Coord-issued device-token JWT.")
    user_id: UUID = Field(
        ..., description="Calling user's UUID, echoed for the runner's decoder."
    )
    device_machine_key: str | None = Field(
        default=None,
        description=(
            "Long-lived device machine key (``dmk_<token>``) auto-minted at "
            "pairing so a runner offline past its Cognito refresh window can "
            "still exchange for a device JWT with no user session (4b "
            "cold-start recovery). Returned ONCE — the plaintext is "
            "unrecoverable thereafter. ``None`` when auto-mint is unavailable "
            "(the runner falls back to the interactive re-login path)."
        ),
    )


class DeviceMachineCredentialMintResponse(BaseModel):
    """Response body for ``POST /api/v1/devices/{id}/machine-credential/mint``.

    Delivers the freshly minted plaintext ``dmk_`` key exactly ONCE (only its
    hash + prefix are persisted; the plaintext is unrecoverable after this
    response). The ``prefix`` is a non-secret display fragment the owner can
    use to recognize the key; ``expires_at`` is when the key lapses (renewed
    opportunistically on each successful exchange).
    """

    device_id: UUID
    device_machine_key: str = Field(
        ..., description="Plaintext ``dmk_`` key — returned ONCE, never again."
    )
    prefix: str = Field(..., description="Non-secret display prefix (first 14 chars).")
    expires_at: IsoDatetime | None = Field(
        default=None, description="When the key lapses (UTC), or null if none."
    )


class DeviceMachineCredentialExchangeResponse(BaseModel):
    """Response body for ``POST /api/v1/devices/{id}/machine-credential/exchange``.

    The device JWT minted by coord (via web's trusted service token) in
    exchange for a valid ``dmk_``. Shape mirrors the ``token`` the runner
    already stores from the pairing flow, so the runner reuses its existing
    device-JWT handling.
    """

    token: str = Field(..., description="Coord-issued device-token JWT.")


# ---------------------------------------------------------------------------
# Operator credential controls — plan
# ``2026-09-26-authenticate-and-perpetually-renew-a-specific-runner-from-qontinui-web``
# ---------------------------------------------------------------------------


class DeviceMachineKeyPosture(BaseModel):
    """web's own ``device_machine_credentials`` row for a device, reduced to
    what an operator needs: whether a key exists, when it lapses, and whether
    it was revoked. Never any key material."""

    present: bool = Field(
        ..., description="True when the device has a machine-key row at all."
    )
    expires_at: IsoDatetime | None = Field(
        default=None, description="When the key lapses (UTC), or null."
    )
    revoked_at: IsoDatetime | None = Field(
        default=None, description="When the key was revoked (UTC), or null."
    )


class PendingRedeemPosture(BaseModel):
    """An operator authorization the runner has not redeemed yet."""

    expires_at: IsoDatetime = Field(
        ..., description="When the bound pair code lapses (UTC)."
    )
    delivered_at: IsoDatetime | None = Field(
        default=None,
        description=(
            "When a device collected the code via /pending-redeem (UTC), or "
            "null while uncollected. Collected-but-unredeemed for long means "
            "the collector never finished pairing — after a theft-driven "
            "revoke, re-pair interactively instead."
        ),
    )


class DeviceCredentialOverviewRow(BaseModel):
    """One device in ``GET /api/v1/devices/credential-overview``.

    Credential POSTURE (live/expiring/expired/…) is deliberately NOT here — it
    is coord's ``GET /coord/status`` report, joined on ``device_id`` by the
    frontend, so a missing report renders UNKNOWN rather than a web default.
    """

    device_id: UUID
    hostname: str | None = None
    machine_key: DeviceMachineKeyPosture
    credential_revoked_at: IsoDatetime | None = Field(
        default=None,
        description="Device-scoped credential deny (UTC), or null when not revoked.",
    )
    pending_redeem: PendingRedeemPosture | None = Field(
        default=None,
        description=(
            "The newest operator authorization the runner has not redeemed, or "
            "null. It has lapsed once expires_at is past."
        ),
    )


class DeviceCredentialOverviewResponse(BaseModel):
    """Response body for ``GET /api/v1/devices/credential-overview``."""

    devices: list[DeviceCredentialOverviewRow]


class AuthorizeRedeemResponse(BaseModel):
    """Response body (202) for ``POST /api/v1/devices/{id}/authorize-redeem``.

    Carries NO code: the code is delivered only to the device itself, through
    ``/pending-redeem``.
    """

    device_id: UUID
    expires_at: IsoDatetime = Field(
        ..., description="When the authorization lapses unredeemed (UTC)."
    )


class PendingRedeemResponse(BaseModel):
    """Response body (200) for ``GET /api/v1/devices/{id}/pending-redeem``."""

    code: str = Field(..., min_length=6, max_length=6)
    expires_at: IsoDatetime


class DeviceCredentialRevokeResponse(BaseModel):
    """Response body for ``POST /api/v1/devices/{id}/machine-credential/revoke``."""

    device_id: UUID
    revoked_at: IsoDatetime
