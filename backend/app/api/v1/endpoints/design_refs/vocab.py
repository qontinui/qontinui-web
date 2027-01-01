"""The vocabularies: style families, dimensions and traits.

They are global, not a tenant's, and written only by a qontinui superuser.
"""

from fastapi import APIRouter, Depends
from sqlalchemy import select

from app.api.strict_query import StrictQueryRoute
from app.api.v1.endpoints.design_refs._deps import Db, Principal
from app.auth.config import current_superuser
from app.models.design_refs import PerceptionDimension, PersonalityTrait, StyleFamily
from app.models.user import User
from app.schemas.design_refs import (
    DimensionOut,
    DimensionWrite,
    StyleFamilyOut,
    StyleFamilyWrite,
    TraitOut,
    TraitWrite,
    VocabOut,
)

router = APIRouter(route_class=StrictQueryRoute)


@router.get("/vocab", response_model=VocabOut)
async def get_vocab(_principal: Principal, db: Db) -> VocabOut:
    families = (
        await db.execute(select(StyleFamily).order_by(StyleFamily.key))
    ).scalars()
    dims = (
        await db.execute(select(PerceptionDimension).order_by(PerceptionDimension.key))
    ).scalars()
    traits = (
        await db.execute(select(PersonalityTrait).order_by(PersonalityTrait.key))
    ).scalars()
    return VocabOut(
        style_families=[StyleFamilyOut.model_validate(r) for r in families],
        dimensions=[DimensionOut.model_validate(r) for r in dims],
        traits=[TraitOut.model_validate(r) for r in traits],
    )


@router.put("/vocab/style-families", response_model=StyleFamilyOut)
async def put_style_family(
    body: StyleFamilyWrite, db: Db, _admin: User = Depends(current_superuser)
) -> StyleFamilyOut:
    row = await db.get(StyleFamily, body.key)
    if row is None:
        row = StyleFamily(**body.model_dump())
        db.add(row)
    else:
        row.label, row.description, row.active = (
            body.label,
            body.description,
            body.active,
        )
    await db.commit()
    await db.refresh(row)
    return StyleFamilyOut.model_validate(row)


@router.put("/vocab/dimensions", response_model=DimensionOut)
async def put_dimension(
    body: DimensionWrite, db: Db, _admin: User = Depends(current_superuser)
) -> DimensionOut:
    """A changed pole or anchor bumps ``version``: a rating records the
    version it was made against, so old ratings stay interpretable."""
    row = await db.get(PerceptionDimension, body.key)
    anchors: dict[str, str] = {str(k): v for k, v in body.anchors.items()}
    if row is None:
        row = PerceptionDimension(
            key=body.key,
            pole_high=body.pole_high,
            pole_low=body.pole_low,
            anchors=anchors,
            active=body.active,
        )
        db.add(row)
    else:
        if (row.pole_high, row.pole_low, row.anchors) != (
            body.pole_high,
            body.pole_low,
            anchors,
        ):
            row.version += 1
        row.pole_high, row.pole_low, row.anchors = (
            body.pole_high,
            body.pole_low,
            anchors,
        )
        row.active = body.active
    await db.commit()
    await db.refresh(row)
    return DimensionOut.model_validate(row)


@router.put("/vocab/traits", response_model=TraitOut)
async def put_trait(
    body: TraitWrite, db: Db, _admin: User = Depends(current_superuser)
) -> TraitOut:
    row = await db.get(PersonalityTrait, body.key)
    if row is None:
        row = PersonalityTrait(
            key=body.key, description=body.description, active=body.active
        )
        db.add(row)
    else:
        if row.description != body.description:
            row.version += 1
        row.description, row.active = body.description, body.active
    await db.commit()
    await db.refresh(row)
    return TraitOut.model_validate(row)
