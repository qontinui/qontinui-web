"""``GET /api/v1/operations/pr-merge/plan-of-attack`` — coord's ranked work list.

Plan 2026-12-21-coord-derives-each-prs-next-step-and-a-plan-of-attack, D2/D3.
These tests pin the proxy's contract:

* it calls coord's route with the PR listing's timeout and forwards the bearer,
* coord's body passes through verbatim,
* a coord 404 (a build predating the route) becomes the explicit
  ``plan_of_attack_unavailable`` marker — NOT ``{}``, which would read as an
  empty plan ("nothing to do"),
* any other coord failure is raised.
"""

from __future__ import annotations

from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import operations as ops
from tests._ops_patch import patch_ops

PLAN = {
    "generated_at": "2026-12-21T15:00:00Z",
    "fleet_blockers": [{"kind": "verdicts_stale", "affected_prs": 367}],
    "work_items": [{"rank": 1, "kind": "pr", "pr": "qontinui/qontinui-web#1823"}],
    "no_action": {"wait_ci": 71},
}


@pytest.mark.asyncio
async def test_calls_coord_with_the_list_timeout_and_passes_the_body_through() -> None:
    tenant = uuid4()
    proxy = AsyncMock(return_value=PLAN)
    with patch_ops("_proxy_coord_get", new=proxy):
        body = await ops.get_pr_merge_plan_of_attack(tenant_id=tenant)
    assert body == PLAN
    proxy.assert_awaited_once()
    args, kwargs = proxy.call_args
    assert args == ("/pr-merge/plan-of-attack",)
    assert kwargs["tenant_id"] == tenant
    assert kwargs["timeout"] is ops._COORD_PR_LIST_TIMEOUT


@pytest.mark.asyncio
async def test_a_coord_predating_the_route_is_unavailable_not_empty() -> None:
    proxy = AsyncMock(side_effect=HTTPException(status_code=404, detail="Not Found"))
    with patch_ops("_proxy_coord_get", new=proxy):
        body = await ops.get_pr_merge_plan_of_attack(tenant_id=uuid4())
    assert body == {"plan_of_attack_unavailable": True, "reason": "coord_route_absent"}
    assert body != {}


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [401, 500, 502, 503, 504])
async def test_any_other_coord_failure_is_raised(status: int) -> None:
    proxy = AsyncMock(side_effect=HTTPException(status_code=status, detail="x"))
    with patch_ops("_proxy_coord_get", new=proxy):
        with pytest.raises(HTTPException) as exc:
            await ops.get_pr_merge_plan_of_attack(tenant_id=uuid4())
    assert exc.value.status_code == status
