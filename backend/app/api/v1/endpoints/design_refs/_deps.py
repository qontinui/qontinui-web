"""Who may call the design reference routes, and the lookups they share.

Every route resolves its caller with
:func:`app.api.v1.endpoints.memory.get_memory_tenant`: a coord device JWT, the
coord service token, or an operator's session, the tenant taken only from the
principal and every row filtered on it (no FK, no RLS — the image store's
posture). On top of that:

* **The operator gate** (``services.design_refs.access``). "Operator" is a human
  session of the owning tenant (``principal.actor == "operator"``); a device or
  service credential gets 403. It guards confirming a site context or a
  personality row, curation (review state, quality), takedown,
  approving/rejecting/cancelling capture jobs, and ``include_holdout=true``.
* **Approving or retiring a principle** additionally follows the taste
  ``get_labeller`` pattern: :func:`get_principle_approver` requires coord-tenant
  admin in the effective tenant (``require_coord_tenant_admin_target``) plus an
  authenticated user.
* **The rater is derived, never read**: operator → ``operator``, any other
  principal → ``ai``.
* **Source copies and replay bundles** go to an operator session or a device
  credential minted by pairing (``mint_provenance == "paired"``, the
  ``get_paired_device`` allowlist); a bootstrap-minted credential gets 403.
"""

from __future__ import annotations

from typing import Annotated, Any
from uuid import UUID

from fastapi import Depends, status
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import deps as api_deps
from app.api.deps import get_async_db, get_current_active_user_async
from app.api.v1.endpoints.memory import get_memory_tenant
from app.api.v1.endpoints.operations import require_coord_tenant_admin_target
from app.models.design_refs import Blob, Page, Site
from app.models.user import User
from app.services.design_refs.access import _not_found, _refusal, is_operator
from app.services.design_refs.blobs import parse_blob_key
from app.services.design_refs.sites import is_hidden_holdout
from app.services.memory_principal import MemoryPrincipal
from app.services.storage import ObjectStorageService, object_storage

Principal = Annotated[MemoryPrincipal, Depends(get_memory_tenant)]

Db = Annotated[AsyncSession, Depends(get_async_db)]


def get_design_refs_storage() -> ObjectStorageService:
    """The object store design-refs blobs live in (overridable in tests)."""
    return object_storage


Storage = Annotated[ObjectStorageService, Depends(get_design_refs_storage)]


def gate_include_holdout(principal: MemoryPrincipal, include_holdout: bool) -> bool:
    if include_holdout and not is_operator(principal):
        raise _refusal(
            status.HTTP_403_FORBIDDEN,
            "include_holdout_operator_only",
            "include_holdout=true is accepted only from an operator principal "
            "(the review UI); holdout sites are never served to an agent.",
        )
    return include_holdout


def derive_rater(
    principal: MemoryPrincipal, model_id: str | None, prompt_version: str | None
) -> tuple[str, str]:
    """``(rater_kind, rater_id)`` from the credential arm — never the body."""
    if is_operator(principal):
        return "operator", str(principal.user_id)
    who = model_id or (
        f"device:{principal.device_id}" if principal.device_id else principal.actor
    )
    return "ai", f"{who}@{prompt_version}" if prompt_version else who


class PrincipleApprover:
    """The operator approving or retiring a principle, and the tenant."""

    def __init__(self, tenant_id: UUID, user: User) -> None:
        self.tenant_id = tenant_id
        self.user = user


async def get_principle_approver(
    tenant_id: UUID = Depends(require_coord_tenant_admin_target),
    user: User = Depends(get_current_active_user_async),
) -> PrincipleApprover:
    """The taste ``get_labeller`` pattern: coord-tenant admin in the
    effective tenant (or a qontinui superuser) plus an authenticated user."""
    return PrincipleApprover(tenant_id=tenant_id, user=user)


async def get_source_reader(
    principal: Principal,
    credentials: HTTPAuthorizationCredentials | None = Depends(
        api_deps._optional_bearer_scheme
    ),
) -> MemoryPrincipal:
    """An operator session, or a device credential minted by PAIRING.

    The ``get_paired_device`` allowlist: ``mint_provenance == "paired"`` on a
    device principal. A bootstrap-minted ``/agents/credential`` token (an
    agent principal), an unknown provenance and the coord service token all
    get 403 — source copies and bundles are the corpus's most sensitive
    bytes.
    """
    if is_operator(principal):
        return principal
    if principal.actor != "device":
        raise _refusal(
            status.HTTP_403_FORBIDDEN,
            "paired_credential_required",
            "Source copies and replay bundles are readable by an operator's "
            "session or a paired device credential only.",
        )
    await api_deps.get_paired_device(credentials)
    return principal


SourceReader = Annotated[MemoryPrincipal, Depends(get_source_reader)]


async def _owned[RowT](
    db: AsyncSession, model: type[RowT], tenant_id: UUID, row_id: UUID
) -> RowT | None:
    table: Any = model
    row: RowT | None = (
        await db.execute(
            select(model).where(table.tenant_id == tenant_id, table.id == row_id)
        )
    ).scalar_one_or_none()
    return row


async def _site_or_404(
    db: AsyncSession, principal: MemoryPrincipal, site_id: UUID
) -> Site:
    """A site of the tenant a CRUD read may show this caller: a CONFIRMED
    holdout is hidden from every non-operator."""
    site = await _owned(db, Site, principal.tenant_id, site_id)
    if site is None or (is_hidden_holdout(site) and not is_operator(principal)):
        raise _not_found("site")
    return site


async def _page_and_site(
    db: AsyncSession, principal: MemoryPrincipal, page_id: UUID
) -> tuple[Page, Site]:
    page = await _owned(db, Page, principal.tenant_id, page_id)
    if page is None:
        raise _not_found("page")
    site = await _site_or_404(db, principal, page.site_id)
    return page, site


async def _require_blobs(
    db: AsyncSession, tenant_id: UUID, keys: list[str], *, tier: str, field: str
) -> None:
    """Every key is a verified blob of this tenant under ``tier``'s prefix."""
    for key in keys:
        parsed = parse_blob_key(key)
        if parsed is None or parsed.tenant_id != tenant_id or parsed.tier != tier:
            raise _refusal(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "blob_key_refused",
                f"{field} must be a design-refs/{tier}/ key of this tenant.",
                key=key,
            )
        # FOR SHARE: a concurrent takedown (which takes FOR UPDATE on the
        # same row) waits for this record's transaction, then sees it.
        held = (
            await db.execute(
                select(Blob.key)
                .where(Blob.tenant_id == tenant_id, Blob.key == key)
                .with_for_update(read=True)
            )
        ).scalar()
        if held is None:
            raise _refusal(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "blob_not_verified",
                f"{field} names a blob that was never uploaded and verified.",
                key=key,
            )
