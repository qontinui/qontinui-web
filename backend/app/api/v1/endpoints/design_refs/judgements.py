"""Ratings, comparisons, personality rows, and how judges and corpus measure up.

``rater_kind`` and every confirmed state come from the credential arm
(``_deps.derive_rater``): a ``rater_kind`` in the body is ignored. A non-operator
never sees an OPERATOR judgement that touches a site which is not a confirmed
reference, decided per row over every target it names, so a comparison of a
reference page against a holdout one is hidden through either side.
"""

from collections import defaultdict
from typing import Final, Literal
from uuid import UUID

from fastapi import APIRouter, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.strict_query import StrictQueryRoute
from app.api.v1.endpoints.design_refs._deps import (
    Db,
    Principal,
    _owned,
    _site_or_404,
    derive_rater,
)
from app.models.design_refs import (
    Comparison,
    JudgeBenchRun,
    Page,
    PerceptionDimension,
    PerceptionRating,
    PersonalityTrait,
    Site,
    SitePersonality,
)
from app.schemas.design_refs import (
    BalanceCell,
    ComparisonOut,
    CorpusBalance,
    CorrelationOut,
    DesignRefComparisonCreate,
    DesignRefRatingCreate,
    JudgeBenchRunCreate,
    JudgeBenchRunOut,
    PersonalityConfirm,
    PersonalityCreate,
    PersonalityOut,
    RatingDistribution,
    RatingList,
    RatingOut,
)
from app.services.design_refs.access import (
    _correction,
    _not_found,
    _refusal,
    is_operator,
    require_operator,
)
from app.services.design_refs.judgements import _judgements, correlation_report
from app.services.design_refs.sites import is_agent_reference, target_sites

router = APIRouter(route_class=StrictQueryRoute)


#: A capture run below this many holdout pairs records UNKNOWN agreement.
MIN_BENCH_PAIRS: Final = 30


async def _dimension(db: AsyncSession, key: str) -> PerceptionDimension:
    dim = await db.get(PerceptionDimension, key)
    if dim is None or not dim.active:
        raise _refusal(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "unknown_dimension",
            "dimension_key names no active perception dimension.",
            dimension_key=key,
        )
    return dim


async def _require_target(
    db: AsyncSession, tenant_id: UUID, kind: str, ids: list[UUID]
) -> dict[UUID, UUID]:
    sites = await target_sites(db, tenant_id, kind, ids)
    missing = [str(i) for i in ids if i not in sites]
    if missing:
        raise _refusal(
            status.HTTP_404_NOT_FOUND,
            "judgement_target_not_found",
            f"This tenant has no {kind} with that id.",
            ids=missing,
        )
    return sites


@router.post("/ratings", response_model=RatingOut, status_code=status.HTTP_201_CREATED)
async def create_rating(
    body: DesignRefRatingCreate, principal: Principal, db: Db
) -> RatingOut:
    """Append one rating. A re-rating is a new row; nothing is overwritten."""
    rater_kind, rater_id = derive_rater(principal, body.model_id, body.prompt_version)
    if rater_kind == "ai" and not (body.positive_evidence or body.negative_evidence):
        raise _refusal(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "ai_rating_needs_evidence",
            "An AI rating carries at least one evidence pointer; it is stored "
            "as evidence, never as a verdict.",
        )
    dim = await _dimension(db, body.dimension_key)
    await _require_target(db, principal.tenant_id, body.target_kind, [body.target_id])
    if body.context_page_id is not None and (
        await _owned(db, Page, principal.tenant_id, body.context_page_id) is None
    ):
        raise _not_found("page")
    row = PerceptionRating(
        tenant_id=principal.tenant_id,
        target_kind=body.target_kind,
        target_id=body.target_id,
        dimension_key=dim.key,
        dimension_version=dim.version,
        score=body.score,
        rater_kind=rater_kind,
        rater_id=rater_id,
        context_page_id=body.context_page_id,
        context_viewport=body.context_viewport,
        confidence=body.confidence,
        positive_evidence=[e.model_dump(mode="json") for e in body.positive_evidence],
        negative_evidence=[e.model_dump(mode="json") for e in body.negative_evidence],
        explanation=body.explanation,
        answer_ms=body.answer_ms if rater_kind == "operator" else None,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return RatingOut.model_validate(row)


def _distributions(ratings: list[PerceptionRating]) -> list[RatingDistribution]:
    """Read-time medians over each rater's LATEST row, per dimension and
    rater kind (plus all kinds). Never stored."""
    import statistics

    latest: dict[tuple[str, str, str], PerceptionRating] = {}
    for row in ratings:
        key = (row.dimension_key, row.rater_kind, row.rater_id)
        if key not in latest or row.created_at >= latest[key].created_at:
            latest[key] = row
    groups: dict[tuple[str, str], list[int]] = defaultdict(list)
    for (dim, kind, _rid), row in latest.items():
        groups[(dim, kind)].append(row.score)
        groups[(dim, "all")].append(row.score)
    return [
        RatingDistribution(
            dimension_key=dim,
            rater_kind=kind,  # type: ignore[arg-type]
            n=len(scores),
            score_median=float(statistics.median(scores)) if scores else None,
            score_spread=(max(scores) - min(scores)) if scores else None,
        )
        for (dim, kind), scores in sorted(groups.items())
    ]


@router.get("/ratings", response_model=RatingList)
async def list_ratings(
    target_kind: Literal["site", "page", "component"],
    target_id: UUID,
    principal: Principal,
    db: Db,
    dimension_key: str | None = None,
) -> RatingList:
    await _require_target(db, principal.tenant_id, target_kind, [target_id])
    ratings, _comparisons = await _judgements(db, principal, target_kind, [target_id])
    if dimension_key is not None:
        ratings = [r for r in ratings if r.dimension_key == dimension_key]
    return RatingList(
        ratings=[RatingOut.model_validate(r) for r in ratings],
        distributions=_distributions(ratings),
    )


@router.post(
    "/comparisons", response_model=ComparisonOut, status_code=status.HTTP_201_CREATED
)
async def create_comparison(
    body: DesignRefComparisonCreate, principal: Principal, db: Db
) -> ComparisonOut:
    rater_kind, rater_id = derive_rater(principal, body.model_id, body.prompt_version)
    dim = await _dimension(db, body.dimension_key)
    await _require_target(
        db, principal.tenant_id, body.target_kind, [body.a_id, body.b_id]
    )
    row = Comparison(
        tenant_id=principal.tenant_id,
        target_kind=body.target_kind,
        a_id=body.a_id,
        b_id=body.b_id,
        dimension_key=dim.key,
        dimension_version=dim.version,
        winner=body.winner,
        explanation=body.explanation,
        rater_kind=rater_kind,
        rater_id=rater_id,
        shown_order=body.shown_order,
        context_viewport=body.context_viewport,
        trial_id=body.trial_id,
        answer_ms=body.answer_ms if rater_kind == "operator" else None,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return ComparisonOut.model_validate(row)


@router.get("/comparisons", response_model=list[ComparisonOut])
async def list_comparisons(
    target_kind: Literal["site", "page", "component"],
    target_id: UUID,
    principal: Principal,
    db: Db,
) -> list[ComparisonOut]:
    await _require_target(db, principal.tenant_id, target_kind, [target_id])
    _ratings, comparisons = await _judgements(db, principal, target_kind, [target_id])
    return [ComparisonOut.model_validate(c) for c in comparisons]


async def _trait(db: AsyncSession, key: str) -> PersonalityTrait:
    trait = await db.get(PersonalityTrait, key)
    if trait is None or not trait.active:
        raise _refusal(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "unknown_trait",
            "trait_key names no active personality trait.",
        )
    return trait


@router.post(
    "/sites/{site_id}/personality",
    response_model=PersonalityOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_personality(
    site_id: UUID, body: PersonalityCreate, principal: Principal, db: Db
) -> PersonalityOut:
    """Append a personality value. A device's row is ``proposed``; an
    operator's own value is ``confirmed``."""
    site = await _site_or_404(db, principal, site_id)
    await _trait(db, body.trait_key)
    rater_kind, rater_id = derive_rater(principal, body.model_id, body.prompt_version)
    row = SitePersonality(
        tenant_id=principal.tenant_id,
        site_id=site.id,
        trait_key=body.trait_key,
        value=body.value,
        rater_kind=rater_kind,
        rater_id=rater_id,
        state="confirmed" if rater_kind == "operator" else "proposed",
        evidence=[e.model_dump(mode="json") for e in body.evidence],
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return PersonalityOut.model_validate(row)


@router.post(
    "/sites/{site_id}/personality/{row_id}/confirm",
    response_model=PersonalityOut,
    status_code=status.HTTP_201_CREATED,
)
async def confirm_personality(
    site_id: UUID,
    row_id: UUID,
    body: PersonalityConfirm,
    principal: Principal,
    db: Db,
) -> PersonalityOut:
    """The operator confirms a proposed value (optionally edited) by
    appending a confirmed row; an edit is written to the correction log."""
    require_operator(principal, "confirm a personality value")
    site = await _site_or_404(db, principal, site_id)
    proposed = await _owned(db, SitePersonality, principal.tenant_id, row_id)
    if proposed is None or proposed.site_id != site.id:
        raise _not_found("personality_row")
    value = body.value if body.value is not None else proposed.value
    if value != proposed.value:
        db.add(
            _correction(
                principal.tenant_id,
                principal,
                "site_personality",
                proposed.id,
                "value",
                proposed.value,
                value,
            )
        )
    rater_kind, rater_id = derive_rater(principal, None, None)
    row = SitePersonality(
        tenant_id=principal.tenant_id,
        site_id=site.id,
        trait_key=proposed.trait_key,
        value=value,
        rater_kind=rater_kind,
        rater_id=rater_id,
        state="confirmed",
        evidence=proposed.evidence,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return PersonalityOut.model_validate(row)


@router.get("/sites/{site_id}/personality", response_model=list[PersonalityOut])
async def list_personality(
    site_id: UUID, principal: Principal, db: Db
) -> list[PersonalityOut]:
    site = await _site_or_404(db, principal, site_id)
    stmt = select(SitePersonality).where(
        SitePersonality.tenant_id == principal.tenant_id,
        SitePersonality.site_id == site.id,
    )
    if not is_operator(principal) and not is_agent_reference(site):
        stmt = stmt.where(SitePersonality.rater_kind == "ai")
    rows = await db.execute(stmt.order_by(SitePersonality.created_at))
    return [PersonalityOut.model_validate(r) for r in rows.scalars()]


@router.get("/corpus-balance", response_model=CorpusBalance, summary="corpus_balance")
async def corpus_balance(principal: Principal, db: Db) -> CorpusBalance:
    from sqlalchemy import func

    rows = await db.execute(
        select(
            Site.style_family,
            Site.industry,
            Site.price_tier,
            Site.split,
            Site.context_state,
            func.count(),
        )
        .where(Site.tenant_id == principal.tenant_id)
        .group_by(
            Site.style_family,
            Site.industry,
            Site.price_tier,
            Site.split,
            Site.context_state,
        )
        .order_by(
            Site.style_family,
            Site.industry,
            Site.price_tier,
            Site.split,
            Site.context_state,
        )
    )
    report = await correlation_report(db, principal.tenant_id)
    return CorpusBalance(
        cells=[
            BalanceCell(
                style_family=r[0],
                industry=r[1],
                price_tier=r[2],
                split=r[3],
                context_state=r[4],
                n=r[5],
            )
            for r in rows.all()
        ],
        correlations=[
            CorrelationOut(
                variable_kind=c.variable_kind,  # type: ignore[arg-type]
                key=c.key,
                facet=c.facet,
                n=c.n,
                r=c.r,
                flagged=c.flagged,
            )
            for c in report
        ],
    )


@router.post(
    "/judge-bench-runs",
    response_model=JudgeBenchRunOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_judge_bench_run(
    body: JudgeBenchRunCreate, principal: Principal, db: Db
) -> JudgeBenchRunOut:
    """Record a judge bench run. Fewer than ``MIN_BENCH_PAIRS`` holdout pairs
    (or no agreement figure) is recorded ``unknown``, never a score."""
    measured = body.n_pairs >= MIN_BENCH_PAIRS and body.pair_agreement is not None
    row = JudgeBenchRun(
        tenant_id=principal.tenant_id,
        model=body.model,
        prompt_version=body.prompt_version,
        n_pairs=body.n_pairs,
        verdict="measured" if measured else "unknown",
        pair_agreement=body.pair_agreement if measured else None,
        pair_agreement_ci_low=body.pair_agreement_ci_low if measured else None,
        pair_agreement_ci_high=body.pair_agreement_ci_high if measured else None,
        unknown_rate=body.unknown_rate,
        rating_spearman=body.rating_spearman,
        krippendorff_alpha=body.krippendorff_alpha,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return JudgeBenchRunOut.model_validate(row)


@router.get("/judge-bench-runs", response_model=list[JudgeBenchRunOut])
async def list_judge_bench_runs(principal: Principal, db: Db) -> list[JudgeBenchRunOut]:
    rows = await db.execute(
        select(JudgeBenchRun)
        .where(JudgeBenchRun.tenant_id == principal.tenant_id)
        .order_by(JudgeBenchRun.created_at.desc())
    )
    return [JudgeBenchRunOut.model_validate(r) for r in rows.scalars()]
