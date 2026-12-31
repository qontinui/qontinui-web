"""Single-use pair-code HTTP surface — Phase 2a.1.

Plan:
``D:/qontinui-root/plans/2026-05-22-mtc-iter3-remediation-web-dashboard.md``.

Two endpoints, mounted under ``/api/v1/devices/pair-codes``:

* ``POST /api/v1/devices/pair-codes`` — **operator JWT required.** Mints
  a fresh 6-char code with a 5-minute TTL. The operator's home tenant is
  sourced from coord's ``GET /admin/coord/me`` (over the HTTP boundary)
  and burned in at mint time.

* ``POST /api/v1/devices/pair-codes/{code}/redeem`` — **no operator JWT
  required.** The runner posts ``(device_id, hostname)`` and gets back
  the canonical ``PairCompleteResponse`` shape. The endpoint is
  unauthenticated by design — the pair code IS the credential. The
  resulting device JWT is tenant-scoped to the code's mint-time tenant,
  so even though anyone with the code can redeem, the blast radius is
  bounded by what the issuing operator could have done.
"""

from __future__ import annotations

from datetime import UTC
from typing import Any
from uuid import UUID

import structlog
from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db, get_current_active_user_async
from app.crud import pair_code_crud
from app.models.user import User as UserModel
from app.schemas.pair_code import (
    PairCodeMintIn,
    PairCodeMintOut,
    PairCodeRedeemIn,
    PairCodeRedeemOut,
)
from app.services.coord_identity import get_coord_identity
from app.services.coord_proxy import post_to_coord, service_token_unavailable
from app.services.coord_service_account import (
    CoordServiceTokenError,
    coord_service_account,
)
from app.services.device_credential_deny import refuse_if_credential_revoked
from app.services.device_machine_key_automint import automint_on_pairing

logger = structlog.get_logger(__name__)

router = APIRouter()


# ---------------------------------------------------------------------------
# Mint
# ---------------------------------------------------------------------------


@router.post(
    "",
    response_model=PairCodeMintOut,
    status_code=status.HTTP_201_CREATED,
)
async def mint_pair_code_endpoint(
    *,
    request: Request,
    db: AsyncSession = Depends(get_async_db),
    current_user: UserModel = Depends(get_current_active_user_async),
    _payload: PairCodeMintIn = PairCodeMintIn(),
) -> Any:
    """Mint a fresh single-use pair code (5-minute TTL).

    The operator's home tenant is sourced from coord's ``/admin/coord/me``
    (over the HTTP boundary, authorized on the forwarded bearer) and
    burned into the row so the runner that later redeems the code gets a
    correctly-scoped device JWT without trusting any runner-supplied
    tenant_id. A coord 403 for an unlinked operator propagates as-is.
    """
    identity = await get_coord_identity(request)
    tenant_id = identity.home_tenant_id
    if tenant_id is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="tenant_not_resolved",
        )
    row = await pair_code_crud.mint_pair_code(
        db,
        tenant_id=tenant_id,
        issued_by_user_id=current_user.id,
    )
    await db.commit()
    return PairCodeMintOut(code=row.code, expires_at=row.expires_at)


# ---------------------------------------------------------------------------
# Redeem
# ---------------------------------------------------------------------------


@router.post(
    "/{code}/redeem",
    response_model=PairCodeRedeemOut,
    status_code=status.HTTP_200_OK,
)
async def redeem_pair_code_endpoint(
    *,
    db: AsyncSession = Depends(get_async_db),
    code: str,
    payload: PairCodeRedeemIn,
) -> Any:
    """Redeem a single-use pair code for a device JWT.

    **UNAUTHENTICATED ON PURPOSE.** This endpoint deliberately requires
    NO operator JWT — the pair code IS the credential. The runner has
    no operator JWT yet (that's why it needs to pair), so any
    auth-gated alternative would defeat the entire flow.

    The resulting device JWT is tenant-scoped to the **code's**
    mint-time tenant, NOT to anything the runner asserts in the request
    body. The runner's ``device_id`` is recorded but used only as the
    new device's stable identity — the runner cannot escalate to a
    different tenant by claiming a different ``device_id``.

    The call to coord's ``pair-cli`` rides the web service token +
    ``X-Qontinui-User-Id = issued_by_user_id`` (coord's pairing arm B).
    Coord verifies that credential and then REFUSES the redeem (403
    ``tenant_membership_required`` → 502 here) when the code's issuer no
    longer belongs to the code's tenant, matched by Cognito subject — a
    code outlives its issuer's membership only as a row, never as a
    credential.

    Returns:

    * **200** + :class:`PairCodeRedeemOut` on success.
    * **404** for a device-bound code (operator ``authorize-redeem``) that
      its device has not yet collected through ``/pending-redeem``.
    * **403** ``pair_code_bound_to_other_device`` if a collected bound code
      is presented for a different device; **403**
      ``device_credential_revoked`` while the device's credentials are
      revoked (a failed read of that state → **503**). Neither consumes it.
    * **404** if the code doesn't exist (or never did).
    * **409** if the code has already been redeemed (single-use).
    * **410** if the code has expired.
    * **502** if the downstream coord ``pair-cli`` call fails — including
      coord's own refusal when the issuer is no longer a member of the
      code's tenant.
    * **503** + ``Retry-After`` if coord is temporarily unavailable
      (e.g. mid-deploy) after the proxy's connect-failure retries.
    * **504** if coord did not respond in time (no retry — the request
      may have been processed).
    """
    code_upper = code.upper()
    row = await pair_code_crud.get_redeemable(db, code_upper)
    if row is None:
        # Differentiate 404 (never existed) from 409 (already redeemed)
        # from 410 (expired). A second unlocked lookup gives us the
        # discriminator. The unlocked re-query is safe: if the row is
        # genuinely missing, both queries see NULL; if it's redeemed or
        # expired, both queries see the same row state.
        existing = await pair_code_crud.find_by_code(db, code_upper)
        if existing is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={
                    "error": "pair_code_not_found",
                    "code": "pair_code_not_found",
                    "message": "Pair code not found.",
                },
            )
        if existing.redeemed_at is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "error": "pair_code_already_redeemed",
                    "code": "pair_code_already_redeemed",
                    "message": "Pair code has already been redeemed.",
                },
            )
        # Expired (the only remaining failure case from get_redeemable).
        raise HTTPException(
            status_code=status.HTTP_410_GONE,
            detail={
                "error": "pair_code_expired",
                "code": "pair_code_expired",
                "message": "Pair code has expired.",
            },
        )

    # A code an operator's ``authorize-redeem`` bound to one device exists,
    # as far as this door is concerned, only once the device collected it
    # through ``/pending-redeem`` (which a device-JWT anchors). Until then it
    # answers exactly like an unknown code, so a guess can neither use it nor
    # learn that it is live.
    if row.bound_device_id is not None and row.delivered_at is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={
                "error": "pair_code_not_found",
                "code": "pair_code_not_found",
                "message": "Pair code not found.",
            },
        )

    # A bound code is redeemable for its device only. Checked before any
    # outbound call, and without consuming the code, so the rightful device
    # can still use it.
    if row.bound_device_id is not None and row.bound_device_id != payload.device_id:
        logger.warning(
            "pair_code_bound_to_other_device",
            code_prefix=code_upper[:2],
            bound_device_id=str(row.bound_device_id),
            presented_device_id=str(payload.device_id),
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "error": "pair_code_bound_to_other_device",
                "code": "pair_code_bound_to_other_device",
                "message": "This pair code was issued for a different device.",
            },
        )

    # A device whose credentials an operator revoked is re-armed only by an
    # operator's authorize-redeem (which clears the deny before its bound code
    # can be collected), never by redeeming a code. A failed read refuses.
    await refuse_if_credential_revoked(db, payload.device_id, door="pair_code_redeem")

    # Forward to coord's pair-cli endpoint to mint the device JWT,
    # reusing the same backend code path the authenticated /pair-cli
    # endpoint uses (modulo the user-JWT — here we trust the pair code
    # itself, so we mint with the code's burned-in tenant + issuer).
    if not coord_service_account.enabled:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "Coord integration disabled (COORD_ADMIN_SECRET unset); "
                "device pairing unavailable."
            ),
        )

    try:
        headers = await coord_service_account._headers(str(row.issued_by_user_id))  # noqa: SLF001
    except CoordServiceTokenError as exc:
        raise service_token_unavailable(exc) from exc
    body: dict[str, Any] = {
        "device_id": str(payload.device_id),
        "hostname": payload.hostname,
        "name": payload.hostname,
        "user_id": str(row.issued_by_user_id),
        "tenant_id": str(row.tenant_id),
    }

    # post_to_coord retries never-reached-coord failures (connect errors,
    # gateway 502/503/504 — the rolling-deploy window) and raises an
    # honest 503 + Retry-After when coord stays unavailable. Safe here:
    # the code is only marked redeemed after coord succeeds, and the
    # row lock from get_redeemable() serializes concurrent attempts.
    #
    # That row lock is held across this call, and coord's pair-cli upserts
    # the device's coord.devices row on its own connection. An operator's
    # revoke or authorize-redeem, which lock that device row before the
    # pair-code rows, can therefore wait on this redeem — but only when this
    # code is BOUND to that device, because their ``cancel_pending_for_device``
    # touches bound codes only. An unbound code's redeem shares no pair-code
    # lock with them; its auto-mint serializes with them on the device row
    # instead (FOR SHARE; see ``revoke_device_credentials``). When coord is
    # blocked on that row it has received the request, so the call is not
    # retried: it ends after one 10 s read timeout with a 504. Postgres sees
    # no cycle, so it is a bounded stall, not an aborted deadlock. (When coord
    # is unreachable, connect failures are retried — up to 3 x 10 s plus
    # backoff, ~32 s, then 503 — and the operator path waits that long.) See
    # ``revoke_device_credentials`` for what the 504 leaves behind in coord.
    resp = await post_to_coord(
        "/coord/devices/pair-cli",
        headers=headers,
        json_body=body,
        log_event="pair_code_redeem",
        code_prefix=code_upper[:2],
    )

    if resp.status_code not in (200, 201):
        logger.warning(
            "pair_code_redeem_coord_rejected",
            code_prefix=code_upper[:2],
            status=resp.status_code,
            body=resp.text[:500],
        )
        # The code's holder reads this answer, so coord's 5xx text (which can
        # carry SQL/pool context, ``pg_error::wrap``) stays in the log above,
        # as ``fleet_targets._reraise_coord_refusal`` keeps it from the
        # browser: the status and a fixed sentence only. A 4xx is coord's
        # refusal of this device, and its body says why.
        if resp.status_code >= 500:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail={
                    "coord_status": resp.status_code,
                    "message": (
                        f"Coord failed to pair the device (HTTP {resp.status_code}). "
                        "Retry; if it persists, check coord."
                    ),
                },
            )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail={
                "coord_status": resp.status_code,
                "coord_body": resp.text[:500],
            },
        )

    try:
        coord_body = resp.json()
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Coord pair-cli returned non-JSON.",
        ) from exc

    coord_device_id_raw = coord_body.get("device_id")
    coord_token = coord_body.get("token")
    if not coord_device_id_raw or not coord_token:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Coord pair-cli response missing device_id/token.",
        )

    try:
        coord_device_id = UUID(str(coord_device_id_raw))
    except (ValueError, TypeError) as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Coord pair-cli returned malformed device_id.",
        ) from exc

    # Defence in depth: a bound code must yield a JWT for its own device. If
    # coord answered for any other, withhold the token and leave the code
    # unconsumed.
    if row.bound_device_id is not None and coord_device_id != row.bound_device_id:
        logger.error(
            "pair_code_redeem_coord_device_mismatch",
            code_prefix=code_upper[:2],
            bound_device_id=str(row.bound_device_id),
            coord_device_id=str(coord_device_id),
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail={
                "error": "coord_device_mismatch",
                "code": "coord_device_mismatch",
                "message": "Coord paired a different device than the code is bound to.",
            },
        )

    # All-clear — mark the code redeemed. The row lock from
    # get_redeemable() guarantees this is the single successful
    # consume; concurrent attempts will have failed at that gate.
    await pair_code_crud.mark_redeemed(db, row=row, device_id=coord_device_id)

    # Hand the box a device machine key (``dmk_``) exactly as pair-cli does,
    # so a pair-code-paired runner can recover a device JWT with no user
    # session (plan ``2026-11-03-pair-code-pairing-mints-no-device-machine-key``).
    # Minted under the code's burned-in issuer + tenant, in a SAVEPOINT, before
    # the single commit: the code's consumption and the key's issuance commit
    # together under the row lock, and a mint failure rolls back only the key
    # row — it never fails the redeem (the key is then simply ``None``).
    device_machine_key = await automint_on_pairing(
        db,
        device_id=coord_device_id,
        owner_user_id=row.issued_by_user_id,
        tenant_id=row.tenant_id,
        door="pair_code_redeem",
        # Lock the device row only for an UNBOUND code: a bound code's row
        # lock (held here) already serializes this redeem with the operator
        # paths, which would deadlock against a device-row request.
        lock_device_row=row.bound_device_id is None,
    )
    await db.commit()
    # The auto-mint's own outcome line is pre-commit (a ``minted`` outcome
    # carries ``committed=false``); ``dmk_minted`` on ``pair_code_redeemed``
    # below is the committed record.

    expires_at_raw = coord_body.get("exp")
    from datetime import datetime as _dt

    expires_at_dt: _dt | None = None
    if isinstance(expires_at_raw, int):
        expires_at_dt = _dt.fromtimestamp(expires_at_raw, tz=UTC)

    logger.info(
        "pair_code_redeemed",
        code_prefix=code_upper[:2],
        tenant_id=str(row.tenant_id),
        device_id=str(coord_device_id),
        issued_by=str(row.issued_by_user_id),
        dmk_minted=device_machine_key is not None,
    )
    return PairCodeRedeemOut(
        user_id=row.issued_by_user_id,
        tenant_id=row.tenant_id,
        device_id=coord_device_id,
        expires_at=expires_at_dt,
        device_token_jwt=str(coord_token),
        device_machine_key=device_machine_key,
    )
