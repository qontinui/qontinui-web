"""Bodies of ``POST /plan-library/tenant-settlements``."""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

TENANT_SETTLEMENT_BATCH_MAX = 200

TenantSettlementOutcome = Literal[
    "settled",
    "would_settle",
    "already_attributed",
    "contested",
    "no_repo_named",
    "repos_disagree",
    "owner_not_proven_for_caller",
    "coord_unavailable",
    "row_changed",
    "not_found",
]


class TenantSettlementRequest(BaseModel):
    """Which rows to settle.

    It names no tenant and no repo on purpose: the tenant is the token's and the
    repos are the row's, so a caller cannot choose its own evidence. Sending
    either is a 422.
    """

    model_config = ConfigDict(extra="forbid")

    artifact_ids: list[UUID] = Field(
        min_length=1, max_length=TENANT_SETTLEMENT_BATCH_MAX
    )
    dry_run: bool = True


class TenantSettlementResult(BaseModel):
    """One row's outcome.

    ``owner_not_proven_for_caller`` is not "no evidence": coord answers only for
    the tenants the calling device is bound to, so another tenant's credential
    may still settle the row. ``coord_unavailable`` is UNKNOWN; ask again.
    """

    artifact_id: UUID
    outcome: TenantSettlementOutcome
    #: The registered repos the decision rests on.
    repos: list[str] = Field(default_factory=list)


class TenantSettlementResponse(BaseModel):
    dry_run: bool
    tenant_id: UUID
    #: Rows per outcome; outcomes that did not occur are absent.
    counts: dict[TenantSettlementOutcome, int]
    #: One entry per distinct requested id, in request order.
    results: list[TenantSettlementResult]
