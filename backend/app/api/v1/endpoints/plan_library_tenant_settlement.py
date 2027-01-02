"""Settle the tenant of plan-library rows no writer pushes again.

Plan
``2026-09-22-the-plan-corpus-has-no-tenant-axis-so-a-multi-bound-device-cannot-scope-its-plans``,
Phase 3b.

``POST /plan-library/tenant-settlements`` sets ``tenant_id`` on rows whose
``tenant_source`` is ``unknown``, when coord says the CALLER's tenant owns the
repo the row names, and records ``tenant_source = 'derived_repo'``. Re-posting a
body to get ``declared`` instead would claim that the artifact's own writer
asserted the tenant.

Three things keep it from becoming a guess:

* it accepts only a PAIRED device token, and forwards exactly that token to
  coord, so the proof is read under the identity that asks for it;
* it never overwrites a tenant a writer DECLARED, nor a contested row. A
  ``derived_repo`` attribution is this door's own earlier reading, so a proof
  for a different tenant replaces it: that is how a wrong one is corrected;
* coord is read before any row is locked, and the row is then re-read under the
  lock: a row that moved in between is refused.

Each row is settled and committed alone, so one refusal never fails the batch.
"""

from __future__ import annotations

from collections import Counter
from typing import Any
from uuid import UUID

import httpx
import structlog
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import DeviceTokenContext, get_async_db, get_paired_device
from app.api.strict_query import StrictQueryRoute
from app.api.v1.endpoints.operations import (
    CoordTransportUnavailable,
    _proxy_coord_get,
)
from app.api.v1.endpoints.plan_library import _resolve_org_id
from app.core.refusal import (
    GlossaryTerm,
    NextActionKind,
    RefusalCode,
    refusal_error,
)
from app.crud import work_artifact as crud
from app.schemas.plan_library_tenant_settlement import (
    TenantSettlementOutcome,
    TenantSettlementRequest,
    TenantSettlementResponse,
    TenantSettlementResult,
)
from app.services.plan_library.tenant_proof import (
    CoordRead,
    CoordUnreadable,
    RepoTenantProver,
)

logger = structlog.get_logger(__name__)

router = APIRouter(route_class=StrictQueryRoute)


def _coord_reader(token: str | None, client: httpx.AsyncClient) -> CoordRead:
    """Coord reads under the verified device token, failures typed."""

    async def read(path: str, params: dict[str, Any] | None) -> Any:
        try:
            return await _proxy_coord_get(
                path,
                params=params,
                headers={"Authorization": f"Bearer {token}"},
                client=client,
            )
        except (HTTPException, httpx.HTTPError, ValueError) as exc:
            logger.warning(
                "plan_library.tenant_settlement_coord_unreadable",
                path=path,
                params=params,
                error_type=type(exc).__name__,
                status_code=getattr(exc, "status_code", None),
            )
            raise CoordUnreadable(
                type(exc).__name__,
                transport=isinstance(exc, CoordTransportUnavailable | httpx.HTTPError),
            ) from exc

    return read


async def _settle_one(
    db: AsyncSession,
    evidence: crud.TenantEvidence,
    *,
    org_id: UUID | None,
    tenant_id: UUID,
    prover: RepoTenantProver,
    dry_run: bool,
) -> TenantSettlementResult:
    def result(
        outcome: TenantSettlementOutcome, repos: tuple[str, ...] = ()
    ) -> TenantSettlementResult:
        return TenantSettlementResult(
            artifact_id=evidence.artifact_id, outcome=outcome, repos=list(repos)
        )

    if evidence.tenant_source == "ambiguous":
        return result("contested")
    settleable = (
        evidence.tenant_id != tenant_id
        if evidence.tenant_source == "derived_repo"
        else evidence.tenant_source == "unknown" and evidence.tenant_id is None
    )
    if not settleable:
        return result("already_attributed")
    proof = await prover.prove(source_repo=evidence.source_repo, repos=evidence.repos)
    if proof.refusal is not None:
        return result(proof.refusal, proof.repos)
    if dry_run:
        return result("would_settle", proof.repos)
    settled = await crud.settle_derived_tenant(
        db, evidence=evidence, org_id=org_id, tenant_id=tenant_id
    )
    return result("settled" if settled else "row_changed", proof.repos)


@router.post("/tenant-settlements", response_model=TenantSettlementResponse)
async def settle_work_artifact_tenants(
    payload: TenantSettlementRequest,
    db: AsyncSession = Depends(get_async_db),
    device: DeviceTokenContext = Depends(get_paired_device),
) -> TenantSettlementResponse:
    """Attribute rows to the caller's tenant, on coord's proof of repo ownership.

    Settles rows no tenant was ever recorded for, and corrects one an earlier
    proof gave to another tenant. Dry run by default. Rows outside the caller's
    organization are ``not_found``. The answer is a 200 even when nothing
    settled: read ``counts``.
    """
    tenant_id = device.tenant_id_optional
    if tenant_id is None:
        raise refusal_error(
            status.HTTP_403_FORBIDDEN,
            RefusalCode.permission_denied,
            NextActionKind.pair_device,
            "This device token names no tenant, so it can prove none.",
            discriminator="tenant_claim_required",
            glossary_terms=[GlossaryTerm.device, GlossaryTerm.tenant],
            error_code="tenant_claim_required",
        )
    org_id = await _resolve_org_id(db, device.user)
    ids = list(dict.fromkeys(payload.artifact_ids))
    evidence = await crud.list_tenant_evidence(db, ids, org_id=org_id)

    results: list[TenantSettlementResult] = []
    async with httpx.AsyncClient() as client:
        prover = RepoTenantProver(
            _coord_reader(device.token, client), tenant_id=tenant_id
        )
        for artifact_id in ids:
            row = evidence.get(artifact_id)
            if row is None:
                results.append(
                    TenantSettlementResult(artifact_id=artifact_id, outcome="not_found")
                )
                continue
            results.append(
                await _settle_one(
                    db,
                    row,
                    org_id=org_id,
                    tenant_id=tenant_id,
                    prover=prover,
                    dry_run=payload.dry_run,
                )
            )

    counts = Counter(r.outcome for r in results)
    logger.info(
        "plan_library.tenant_settlement",
        tenant_id=str(tenant_id),
        dry_run=payload.dry_run,
        counts=dict(counts),
    )
    return TenantSettlementResponse(
        dry_run=payload.dry_run,
        tenant_id=tenant_id,
        counts=dict(counts),
        results=results,
    )
