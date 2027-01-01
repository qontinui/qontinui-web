"""``costs/effort-entries`` — logged time, on the authoring contract (plan
``2026-09-20-overview-authoring-layer`` Phase 5).

* **Anyone on the team logs their own time** (the ``member_self`` rule,
  :mod:`app.overview.permissions`): an entry whose ``person_user_id`` is the
  caller's. Whoever ``editing_roles`` admits may write anybody's. Anything
  else is ``403 not_your_entry``, and every read serves ``editable`` per entry
  from the same rule.
* **A rate edit never rewrites history.** When labour is billed by day rate,
  the baseline estimate's rate for the entry's role (at its primary price
  tier), its currency and the project's hours per day are copied onto the
  entry. A role the baseline does
  not price is ``422 role_not_priced``. Changing the role re-prices the entry;
  one logged before day rates applied is priced on its next edit that leaves
  it naming a role the baseline prices. Under any other billing an entry
  carries no price.
* **A person's day holds at most 24 hours** across their entries (``422
  day_over_24h``), checked under a lock per person and day.
* **Time outlives a re-planned phase.** :func:`detach_from_phases` unties the
  entries of phases an estimate write removes, each as a logged write, before
  the foreign key's SET NULL could do it silently.

Lock order, the same in every writer: the phase, then the entry. Every query
filters on ``ctx.access.tenant_id``; another project's id reads as 404.
"""

from __future__ import annotations

from collections.abc import Collection
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Any
from uuid import UUID

import structlog
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.crud import overview_settings
from app.db.driver_errors import FOREIGN_KEY_VIOLATIONS, sqlstate
from app.models.overview import (
    MAX_HOURS_PER_DAY,
    EffortEntry,
    Estimate,
    EstimateRole,
    OverviewSettings,
    Phase,
    PriceTier,
)
from app.models.user import User
from app.overview import change_log
from app.overview.permissions import OverviewAccess
from app.overview.resource import (
    ListResult,
    RecordNotFound,
    StaleVersion,
    StoreContext,
    StoreRefused,
)
from app.schemas.overview import MAX_MICROS
from app.schemas.overview_costs import (
    EffortEntryCreate,
    EffortEntryRead,
    EffortEntryUpdate,
)
from app.services.overview_labour import effort_cost
from app.services.overview_rollup import primary_multiplier

logger = structlog.get_logger(__name__)

RESOURCE = "effort_entries"

DEFAULT_LIST_LIMIT = 200
MAX_LIST_LIMIT = 1_000


def _now() -> datetime:
    return datetime.now(UTC)


def _parse_id(record_id: str) -> UUID:
    try:
        return UUID(record_id)
    except ValueError as exc:
        raise RecordNotFound(record_id) from exc


def editable_by(row: EffortEntry, access: OverviewAccess) -> bool:
    """Whether the caller may change ``row``: the rule every write enforces
    and every read serves."""
    if access.can_edit_others("member_self"):
        return True
    return (
        access.can_edit("member_self")
        and access.user_id is not None
        and row.person_user_id == access.user_id
    )


def effort_read(row: EffortEntry, access: OverviewAccess) -> EffortEntryRead:
    cost = effort_cost(row)
    return EffortEntryRead(
        id=str(row.id),
        version=row.version,
        created_at=row.created_at,
        updated_at=row.updated_at,
        created_by=row.created_by,
        updated_by=row.updated_by,
        work_date=row.work_date,
        person=row.person,
        person_user_id=row.person_user_id,
        hours=Decimal(row.hours),
        role_code=row.role_code,
        phase_id=row.phase_id,
        task_number=row.task_number,
        note=row.note,
        rate_micros_used=row.rate_micros_used,
        rate_currency=row.rate_currency,
        hours_per_day_used=row.hours_per_day_used,
        cost_micros=cost[0] if cost is not None else None,
        editable=editable_by(row, access),
    )


def _not_yours() -> StoreRefused:
    return StoreRefused(
        403,
        "not_your_entry",
        "You can log and change your own time only; this is someone else's.",
    )


@dataclass(frozen=True)
class _Price:
    rate_micros_used: int | None = None
    rate_currency: str | None = None
    hours_per_day_used: Decimal | None = None


async def project_member_by_subject(tenant_id: UUID, subject: str) -> bool | None:
    """Whether the coord operator with Cognito subject ``subject`` holds a
    role in the ACTIVE project, or ``None`` when coord does not answer.

    Matched on the subject, which the identity provider issues, never the
    e-mail, which is neither unique nor stable. Coord also lists people homed
    in the project who hold no role in it; they are not members. Coord serves
    this list to a project ADMIN only, so it is read with the caller's own
    bearer; a refusal or an unreachable coord is ``None`` — unknown, never
    assumed either way."""
    from app.api.v1.endpoints.operations import ACTIVE_TENANT_HEADER, _proxy_coord_get

    try:
        body = await _proxy_coord_get(
            "/admin/coord/operators",
            params={"sso_subject": subject},
            tenant_id=tenant_id,
            headers={ACTIVE_TENANT_HEADER: str(tenant_id)},
        )
    except Exception:  # noqa: BLE001 — any refusal is "cannot tell"
        logger.info("effort_member_lookup_unavailable", tenant_id=str(tenant_id))
        return None
    operators = body.get("operators") if isinstance(body, dict) else None
    if not isinstance(operators, list):
        return None
    return any(
        isinstance(op, dict)
        and str(op.get("sso_subject") or "").strip() == subject
        and isinstance(op.get("roles"), list)
        and bool(op["roles"])
        for op in operators
    )


class EffortEntryStore:
    async def _load(
        self, ctx: StoreContext, record_id: str, *, lock: bool = False
    ) -> EffortEntry:
        stmt = select(EffortEntry).where(
            EffortEntry.id == _parse_id(record_id),
            EffortEntry.tenant_id == ctx.access.tenant_id,
        )
        if lock:
            stmt = stmt.with_for_update().execution_options(populate_existing=True)
        row = (await ctx.db.execute(stmt)).scalars().first()
        if row is None:
            raise RecordNotFound(record_id)
        return row

    async def _settings(self, ctx: StoreContext) -> OverviewSettings:
        tenant_id = ctx.access.tenant_id
        row = await overview_settings.get_settings(ctx.db, tenant_id=tenant_id)
        return row or overview_settings.default_settings_row(tenant_id)

    async def _hold_phase(self, ctx: StoreContext, phase_id: UUID | None) -> None:
        """The phase is one of this project's, and stays until this write
        commits (an estimate write removing it waits, then unties the entry)."""
        if phase_id is None:
            return
        found = (
            await ctx.db.execute(
                select(Phase.id)
                .where(Phase.id == phase_id, Phase.tenant_id == ctx.access.tenant_id)
                .with_for_update(read=True, key_share=True)
            )
        ).first()
        if found is None:
            raise StoreRefused(
                422,
                "unknown_phase",
                "That phase is no longer in this project's estimates.",
            )

    async def _price(
        self, ctx: StoreContext, role_code: str | None, settings: OverviewSettings
    ) -> _Price:
        """What an entry worked as ``role_code`` is priced at today."""
        if settings.labour_billing != "day_rates":
            return _Price()
        if role_code is None:
            raise StoreRefused(
                422,
                "role_required",
                "Labour is billed by day rate on this project, so logged time "
                "must say which role it was worked as.",
            )
        role = (
            (
                await ctx.db.execute(
                    select(EstimateRole)
                    .join(Estimate, Estimate.id == EstimateRole.estimate_id)
                    .where(
                        Estimate.tenant_id == ctx.access.tenant_id,
                        Estimate.is_baseline.is_(True),
                        EstimateRole.code == role_code,
                    )
                )
            )
            .scalars()
            .first()
        )
        if role is None:
            raise StoreRefused(
                422,
                "role_not_priced",
                f"The baseline estimate has no role “{role_code}”, so this time "
                "has no day rate.",
            )
        if role.client_side:
            # The client's own people are in the plan and are not billed.
            return _Price()
        if role.day_rate_micros is None or role.currency is None:
            raise StoreRefused(
                422,
                "role_not_priced",
                f"The baseline estimate gives role “{role_code}” no day rate. "
                "Add one there before logging time as it.",
            )
        tiers = (
            await ctx.db.execute(
                select(PriceTier).where(PriceTier.estimate_id == role.estimate_id)
            )
        ).scalars()
        rate = int(
            (Decimal(role.day_rate_micros) * primary_multiplier(list(tiers))).quantize(
                Decimal(1), rounding=ROUND_HALF_UP
            )
        )
        if rate > MAX_MICROS:
            raise StoreRefused(
                422,
                "role_not_priced",
                f"Role “{role_code}” at the baseline's primary price is too "
                "large an amount to record.",
            )
        return _Price(
            rate_micros_used=rate,
            rate_currency=role.currency,
            hours_per_day_used=Decimal(settings.hours_per_day),
        )

    async def _check_member(self, ctx: StoreContext, user_id: UUID) -> User:
        """Time logged FOR another user names a member of this project. May
        call coord, so it runs before any row lock is taken."""
        instead = "Give their name instead."
        user = await ctx.db.get(User, user_id)
        if user is None:
            raise StoreRefused(
                422, "unknown_person", f"There is no such user. {instead}"
            )
        subject = (user.cognito_sub or "").strip()
        member = (
            await project_member_by_subject(ctx.access.tenant_id, subject)
            if subject and ctx.access.can_edit("project_admin")
            else None
        )
        if member is None:
            raise StoreRefused(
                422,
                "membership_unverified",
                "Whether that user is a member of this project could not be "
                f"checked (only a project administrator can ask). {instead}",
            )
        if not member:
            raise StoreRefused(
                422,
                "not_a_member",
                f"That user is not a member of this project. {instead}",
            )
        return user

    async def _own_name(self, ctx: StoreContext) -> str | None:
        """The caller as people know them: their name, else their e-mail."""
        if ctx.access.user_id is None:
            return None
        user = await ctx.db.get(User, ctx.access.user_id)
        return (_full_name(user) if user is not None else None) or ctx.access.actor

    async def _check_day(
        self,
        ctx: StoreContext,
        *,
        person: str,
        person_user_id: UUID | None,
        day: date,
        hours: Decimal,
        ignore: UUID | None,
    ) -> None:
        who = str(person_user_id) if person_user_id else f"name:{person.lower()}"
        await ctx.db.execute(
            select(
                func.pg_advisory_xact_lock(
                    func.hashtextextended(
                        f"overview.effort_entries:{ctx.access.tenant_id}:{who}:{day}", 0
                    )
                )
            )
        )
        stmt = select(func.coalesce(func.sum(EffortEntry.hours), 0)).where(
            EffortEntry.tenant_id == ctx.access.tenant_id,
            EffortEntry.work_date == day,
        )
        if person_user_id is not None:
            stmt = stmt.where(EffortEntry.person_user_id == person_user_id)
        else:
            stmt = stmt.where(
                EffortEntry.person_user_id.is_(None),
                func.lower(EffortEntry.person) == func.lower(person),
            )
        if ignore is not None:
            stmt = stmt.where(EffortEntry.id != ignore)
        others = Decimal((await ctx.db.execute(stmt)).scalar_one())
        if others + hours > MAX_HOURS_PER_DAY:
            raise StoreRefused(
                422,
                "day_over_24h",
                f"{person} already has {others.normalize():f} hours on "
                f"{day.isoformat()}; a day holds at most {MAX_HOURS_PER_DAY}.",
            )

    async def _write(
        self,
        ctx: StoreContext,
        row: EffortEntry,
        values: dict[str, Any] | None = None,
        *,
        delete: bool = False,
    ) -> None:
        """Make the change inside a savepoint and flush it there, so a
        constraint hit past the checks answers as a 409, never a 500."""
        try:
            async with ctx.db.begin_nested():
                for key, value in (values or {}).items():
                    setattr(row, key, value)
                if delete:
                    await ctx.db.delete(row)
                else:
                    ctx.db.add(row)
                await ctx.db.flush()
        except IntegrityError as exc:
            if sqlstate(exc) in FOREIGN_KEY_VIOLATIONS:
                raise StoreRefused(
                    409,
                    "reference_changed",
                    "The phase was removed at the same time. Reload and try again.",
                ) from exc
            raise

    async def list(
        self, ctx: StoreContext, filters: dict[str, list[str]]
    ) -> ListResult:
        """Newest first. Filters: ``from`` / ``to`` (dates), ``phase_id``
        (``none`` for time naming no phase), ``person_user_id``, ``mine``
        (``true``), ``limit``."""
        stmt = select(EffortEntry).where(EffortEntry.tenant_id == ctx.access.tenant_id)
        limit = DEFAULT_LIST_LIMIT
        try:
            for raw in filters.get("from", []):
                stmt = stmt.where(EffortEntry.work_date >= date.fromisoformat(raw))
            for raw in filters.get("to", []):
                stmt = stmt.where(EffortEntry.work_date <= date.fromisoformat(raw))
            for raw in filters.get("phase_id", []):
                stmt = stmt.where(
                    EffortEntry.phase_id.is_(None)
                    if raw == "none"
                    else EffortEntry.phase_id == UUID(raw)
                )
            for raw in filters.get("person_user_id", []):
                stmt = stmt.where(EffortEntry.person_user_id == UUID(raw))
            for raw in filters.get("limit", []):
                limit = min(max(int(raw), 1), MAX_LIST_LIMIT)
        except ValueError as exc:
            raise StoreRefused(
                422,
                "bad_filter",
                "from and to are dates (YYYY-MM-DD); phase_id and "
                "person_user_id are ids (phase_id may be 'none'); limit is a "
                "whole number.",
            ) from exc
        if "true" in filters.get("mine", []):
            stmt = stmt.where(EffortEntry.person_user_id == ctx.access.user_id)
        stmt = stmt.order_by(
            EffortEntry.work_date.desc(), EffortEntry.created_at.desc(), EffortEntry.id
        ).limit(limit + 1)
        rows = (await ctx.db.execute(stmt)).scalars().all()
        return ListResult(
            items=[effort_read(r, ctx.access) for r in rows[:limit]],
            degraded=(
                f"Only the newest {limit} entries are listed; the ledger has them all."
                if len(rows) > limit
                else None
            ),
        )

    async def get(self, ctx: StoreContext, record_id: str) -> EffortEntryRead:
        return effort_read(await self._load(ctx, record_id), ctx.access)

    async def create(
        self, ctx: StoreContext, payload: EffortEntryCreate
    ) -> EffortEntryRead:
        access = ctx.access
        own = await self._own_name(ctx)
        user_id, person = payload.person_user_id, payload.person
        if access.can_edit_others("member_self"):
            if user_id is None and (person is None or _same_name(person, own)):
                # Their own name typed out is still them: kept as a name with
                # no account, their day would be counted twice over.
                user_id, person = access.user_id, own
            elif user_id is not None and user_id != access.user_id:
                member = await self._check_member(ctx, user_id)
                person = person or _full_name(member)
            elif user_id is not None:
                person = person or own
        else:
            if access.user_id is None or user_id not in (None, access.user_id):
                raise _not_yours()
            if person is not None and not _same_name(person, own):
                raise _not_yours()
            user_id, person = access.user_id, own
        if person is None:
            raise StoreRefused(
                422, "person_required", "Say whose time this is (person)."
            )
        await self._hold_phase(ctx, payload.phase_id)
        price = await self._price(ctx, payload.role_code, await self._settings(ctx))
        await self._check_day(
            ctx,
            person=person,
            person_user_id=user_id,
            day=payload.work_date,
            hours=payload.hours,
            ignore=None,
        )
        now = _now()
        row = EffortEntry(
            tenant_id=access.tenant_id,
            work_date=payload.work_date,
            person=person,
            person_user_id=user_id,
            hours=payload.hours,
            role_code=payload.role_code,
            phase_id=payload.phase_id,
            task_number=payload.task_number,
            note=payload.note,
            **vars(price),
            version=1,
            created_by=access.actor,
            updated_by=access.actor,
            created_at=now,
            updated_at=now,
        )
        await self._write(ctx, row)
        return effort_read(row, access)

    async def update(
        self,
        ctx: StoreContext,
        record_id: str,
        payload: EffortEntryUpdate,
        expected_version: int,
    ) -> tuple[EffortEntryRead, EffortEntryRead]:
        access = ctx.access
        sent = payload.model_dump(exclude_unset=True)
        # Everything that may call coord or lock a phase comes before the
        # entry's own row lock.
        seen = await self._load(ctx, record_id)
        if not editable_by(seen, access):
            raise _not_yours()
        # The name as it was, or the linked account's own: a correction, which
        # never moves the entry.
        corrected = (
            sent.get("person") is not None
            and seen.person_user_id is not None
            and (
                _same_name(sent["person"], seen.person)
                or _same_name(
                    sent["person"],
                    _name_of(await ctx.db.get(User, seen.person_user_id)),
                )
            )
        )
        if (
            sent.get("person") is not None
            and (not corrected or seen.person_user_id == access.user_id)
            and sent.get("person_user_id") is None
            and access.can_edit_others("member_self")
            and _same_name(sent["person"], await self._own_name(ctx))
        ):
            sent["person_user_id"] = access.user_id
        elif (
            sent.get("person") is not None
            and "person_user_id" not in sent
            and seen.person_user_id is not None
            and not corrected
        ):
            # Another name hands the entry to somebody else. Left linked, the
            # time would still count as the first person's.
            sent["person_user_id"] = None
        new_user = sent.get("person_user_id")
        if new_user is not None and new_user != seen.person_user_id:
            if new_user == access.user_id:
                name = await self._own_name(ctx)
            elif access.can_edit_others("member_self"):
                name = _full_name(await self._check_member(ctx, new_user))
            else:
                raise _not_yours()
            # The entry changes hands, and so does the name on it.
            sent.setdefault("person", name or seen.person)
        if sent.get("phase_id") is not None and sent["phase_id"] != seen.phase_id:
            await self._hold_phase(ctx, sent["phase_id"])

        seen_as = (seen.person_user_id, seen.phase_id)
        row = await self._load(ctx, record_id, lock=True)
        before = effort_read(row, access)
        if not editable_by(row, access):
            raise _not_yours()
        # The second test backs the first: what was checked above was checked
        # against the copy read before the lock.
        if (
            row.version != expected_version
            or (row.person_user_id, row.phase_id) != seen_as
        ):
            raise StaleVersion(before)

        changes = {k: v for k, v in sent.items() if getattr(row, k) != v}
        if not access.can_edit_others("member_self"):
            if "person_user_id" in changes:
                raise _not_yours()
            if "person" in changes:
                own = await self._own_name(ctx)
                if not _same_name(changes["person"], own):
                    raise _not_yours()
        after = {
            **{k: getattr(row, k) for k in EffortEntryUpdate.model_fields},
            **changes,
        }
        settings = await self._settings(ctx)
        if "role_code" in changes or (
            settings.labour_billing == "day_rates"
            and row.rate_micros_used is None
            and after["role_code"] is not None
        ):
            try:
                price = vars(await self._price(ctx, after["role_code"], settings))
            except StoreRefused:
                # An entry that never had a price can still have its hours or
                # its day put right; it stays unpriced, and is counted so.
                if "role_code" in changes:
                    raise
                price = {}
            changes |= {k: v for k, v in price.items() if getattr(row, k) != v}
        if not changes:
            return before, before
        if changes.keys() & {"hours", "work_date", "person", "person_user_id"}:
            await self._check_day(
                ctx,
                person=after["person"],
                person_user_id=after["person_user_id"],
                day=after["work_date"],
                hours=after["hours"],
                ignore=row.id,
            )
        await self._write(
            ctx,
            row,
            {
                **changes,
                "version": row.version + 1,
                "updated_by": access.actor,
                "updated_at": _now(),
            },
        )
        return before, effort_read(row, access)

    async def delete(
        self, ctx: StoreContext, record_id: str, expected_version: int
    ) -> EffortEntryRead:
        row = await self._load(ctx, record_id, lock=True)
        before = effort_read(row, ctx.access)
        if not editable_by(row, ctx.access):
            raise _not_yours()
        if row.version != expected_version:
            raise StaleVersion(before)
        await self._write(ctx, row, delete=True)
        return before


def _same_name(a: str, b: str | None) -> bool:
    return " ".join(a.split()).lower() == " ".join((b or "").split()).lower()


def _name_of(user: User | None) -> str | None:
    """What the account goes by: its full name, or its e-mail without one."""
    return None if user is None else _full_name(user) or user.email


def _full_name(user: User) -> str | None:
    return " ".join((user.full_name or "").split()) or None


async def detach_from_phases(ctx: StoreContext, phase_ids: Collection[UUID]) -> None:
    """Untie every entry naming one of ``phase_ids`` — phases the caller is
    about to delete — as a write of its own: the entry's version moves and the
    change log gets a row. The phases are locked first, so an entry being
    logged against one either commits before this reads or finds it gone."""
    if not phase_ids:
        return
    db: AsyncSession = ctx.db
    await db.execute(
        select(Phase.id)
        .where(Phase.id.in_(phase_ids))
        .order_by(Phase.id)
        .with_for_update()
    )
    rows = (
        await db.execute(
            select(EffortEntry)
            .where(
                EffortEntry.tenant_id == ctx.access.tenant_id,
                EffortEntry.phase_id.in_(phase_ids),
            )
            .order_by(EffortEntry.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalars()
    for row in rows.all():
        before = effort_read(row, ctx.access)
        row.phase_id = None
        row.version += 1
        row.updated_by = ctx.access.actor
        row.updated_at = _now()
        await db.flush()
        after = effort_read(row, ctx.access)
        await change_log.record(
            db,
            tenant_id=ctx.access.tenant_id,
            resource=RESOURCE,
            record_id=after.id,
            action="update",
            source=change_log.change_source(ctx.request),
            **change_log.attribution(ctx.access, ctx.request),
            before=before.model_dump(mode="json", exclude={"editable"}),
            after=after.model_dump(mode="json", exclude={"editable"}),
            version_before=before.version,
            version_after=after.version,
        )


def effort_entry_store() -> EffortEntryStore:
    """FastAPI dependency (a class instance so tests can override it)."""
    return EffortEntryStore()


__all__ = [
    "EffortEntryStore",
    "detach_from_phases",
    "editable_by",
    "effort_entry_store",
    "effort_read",
]
