"""The agent-facing reads: search, one example, and the two rankings.

They never return a holdout site. A CONFIRMED REFERENCE site is served in full;
a page of a reference site whose context is not yet confirmed is served as
measured facts only. Only an operator principal may pass ``include_holdout=true``
(the review UI); any other caller sending it gets 403
(``_deps.gate_include_holdout``). The queries are in
``services.design_refs.search`` and ``services.design_refs.examples``.
"""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter
from pydantic import Field

from app.api.strict_query import StrictQueryRoute
from app.api.v1.endpoints.design_refs._deps import Db, Principal, gate_include_holdout
from app.schemas.design_refs import (
    CompareRequest,
    CompareResponse,
    DesignRefSearchRequest,
    ExampleOut,
    MeasuredExampleOut,
    SearchResponse,
    SimilarByStyleRequest,
    SimilarByStyleResponse,
)
from app.services.design_refs.examples import (
    nearest_references,
    rank_by_style,
    read_example,
)
from app.services.design_refs.search import answer_search

router = APIRouter(route_class=StrictQueryRoute)


@router.post("/search", response_model=SearchResponse, summary="search_examples")
async def search_examples(
    body: DesignRefSearchRequest, principal: Principal, db: Db
) -> SearchResponse:
    include_holdout = gate_include_holdout(principal, body.include_holdout)
    return await answer_search(db, principal, body, include_holdout=include_holdout)


@router.get(
    "/examples/{level}/{target_id}",
    response_model=Annotated[
        ExampleOut | MeasuredExampleOut, Field(discriminator="content")
    ],
    summary="get_example",
)
async def get_example(
    level: Literal["site", "page", "flow", "component"],
    target_id: UUID,
    principal: Principal,
    db: Db,
    include_holdout: bool = False,
) -> ExampleOut | MeasuredExampleOut:
    include = gate_include_holdout(principal, include_holdout)
    return await read_example(db, principal, level, target_id, include_holdout=include)


@router.post(
    "/similar-by-style",
    response_model=SimilarByStyleResponse,
    summary="similar_by_style",
)
async def similar_by_style(
    body: SimilarByStyleRequest, principal: Principal, db: Db
) -> SimilarByStyleResponse:
    """Rank pages or components by token distance to a supplied token set.
    The UI Bridge ``/design/style-fingerprint`` primitive does not exist yet,
    so the arm is ``tokens_only`` and the response says so."""
    include = gate_include_holdout(principal, body.include_holdout)
    return await rank_by_style(db, principal, body, include_holdout=include)


@router.post(
    "/compare-to-references",
    response_model=CompareResponse,
    summary="compare_to_references",
)
async def compare_to_references(
    body: CompareRequest, principal: Principal, db: Db
) -> CompareResponse:
    """Nearest references to a project's snapshot by role + tokens, with the
    per-token differences. ``/design/compare`` does not exist yet, so the
    fidelity arm is ``tokens_only`` and the response says so."""
    include = gate_include_holdout(principal, body.include_holdout)
    return await nearest_references(db, principal, body, include_holdout=include)
