"""``GET /api/v1/operations/pr-merge/cross-tenant-repos`` — the census-only door.

The onboarding page's "Held here, governed elsewhere" card reads coord's
cross-tenant census through this route instead of ``/pr-merge/health``, whose
dozen other reads overran the 5 s proxy timeout on a loaded coord (2026-12-21:
UNKNOWN on 4 of 4 loads, coord finding f4bd6ae6). These tests pin the route's
contract:

* it calls coord's census route with the census's OWN short timeout,
* coord's body (list, or ``null`` + ``cross_tenant_repos_error``) passes
  through verbatim,
* a coord timeout/outage is RAISED (no ``{}`` that the card would have to
  guess about),
* a 404 from a coord build predating the route falls back to the census
  fields of ``/pr-merge/health`` and nothing else.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import operations as ops
from tests._ops_patch import patch_ops

CENSUS = {
    "cross_tenant_repos": [
        {
            "repo": "portofino-pizzeria/web",
            "owning_tenant": "7ac125b6-391b-4d64-8493-27305b25c5b9",
            "governed_by": "org",
            "classification": "cross_tenant",
            "enrollments": [],
        }
    ]
}


@pytest.mark.asyncio
async def test_calls_the_census_route_with_its_own_timeout() -> None:
    tenant = uuid4()
    proxy = AsyncMock(return_value=CENSUS)
    with patch_ops("_proxy_coord_get", new=proxy):
        body = await ops.get_pr_merge_cross_tenant_repos(tenant_id=tenant)
    assert body == CENSUS
    proxy.assert_awaited_once()
    args, kwargs = proxy.call_args
    assert args == ("/pr-merge/cross-tenant-repos",)
    assert kwargs["tenant_id"] == tenant
    assert kwargs["timeout"] is ops._COORD_CROSS_TENANT_CENSUS_TIMEOUT
    assert ops._COORD_CROSS_TENANT_CENSUS_TIMEOUT.read < 5.0


@pytest.mark.asyncio
async def test_a_failed_coord_read_passes_through_as_unknown() -> None:
    failed: dict[str, Any] = {
        "cross_tenant_repos": None,
        "cross_tenant_repos_error": "PG pool acquire: timed out",
    }
    with patch_ops("_proxy_coord_get", new=AsyncMock(return_value=failed)):
        body = await ops.get_pr_merge_cross_tenant_repos(tenant_id=uuid4())
    assert body == failed


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [502, 503, 504])
async def test_a_coord_outage_is_raised_not_degraded_to_empty(status: int) -> None:
    proxy = AsyncMock(side_effect=HTTPException(status_code=status, detail="x"))
    with patch_ops("_proxy_coord_get", new=proxy):
        with pytest.raises(HTTPException) as exc:
            await ops.get_pr_merge_cross_tenant_repos(tenant_id=uuid4())
    assert exc.value.status_code == status
    assert proxy.await_count == 1


@pytest.mark.asyncio
async def test_a_coord_predating_the_route_falls_back_to_health_census_fields() -> None:
    health = {**CENSUS, "leader": {"holder_id": "h"}, "ready_unmerged": {"count": 3}}
    proxy = AsyncMock(
        side_effect=[HTTPException(status_code=404, detail="Not Found"), health]
    )
    with patch_ops("_proxy_coord_get", new=proxy):
        body = await ops.get_pr_merge_cross_tenant_repos(tenant_id=uuid4())
    assert body == CENSUS
    assert proxy.call_args_list[1].args == ("/pr-merge/health",)


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [404, 504])
async def test_a_failed_fallback_health_read_is_raised(status: int) -> None:
    proxy = AsyncMock(
        side_effect=[
            HTTPException(status_code=404, detail="Not Found"),
            HTTPException(status_code=status, detail="x"),
        ]
    )
    with patch_ops("_proxy_coord_get", new=proxy):
        with pytest.raises(HTTPException) as exc:
            await ops.get_pr_merge_cross_tenant_repos(tenant_id=uuid4())
    assert exc.value.status_code == status


@pytest.mark.asyncio
async def test_a_non_object_fallback_health_body_reads_as_no_census() -> None:
    proxy = AsyncMock(side_effect=[HTTPException(status_code=404, detail="x"), []])
    with patch_ops("_proxy_coord_get", new=proxy):
        body = await ops.get_pr_merge_cross_tenant_repos(tenant_id=uuid4())
    assert body == {}
