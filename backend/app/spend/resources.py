"""The editable spend resources: vendors and spend rules.

Each is a :class:`~app.overview.resource.ResourceSpec` in
``app.overview.registry``, so it gets the authoring layer's generic CRUD, the
``If-Match`` concurrency contract, ``overview.change_log`` audit and the
``spend_admin`` write rule from one place (an admin, or an admin's paired
device; ``app.overview.permissions``). This module supplies the read and
write shapes and one small ORM-backed store per resource.

Recurring costs and manually entered money are NOT spend resources: they are
authored on the Costs page (``app.overview.costs``), and the spend read reads
them from there (``app.spend.ledger``).
"""

from __future__ import annotations

import re
from datetime import datetime
from decimal import Decimal
from types import SimpleNamespace
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import and_, func, or_, select
from sqlalchemy import inspect as sa_inspect
from sqlalchemy.exc import IntegrityError

from app.db.driver_errors import UNIQUE_VIOLATION, sqlstate
from app.models.overview import (
    SPEND_CONNECTORS,
    VENDOR_CATEGORIES,
    CostImportRun,
    SpendAlert,
    SpendLineItem,
    SpendRule,
    Vendor,
)
from app.overview.precision import numeric
from app.overview.resource import (
    ListResult,
    RecordNotFound,
    StaleVersion,
    StoreContext,
    StoreRefused,
)
from app.spend.connectors import connector_spec
from app.spend.deliver import RETRY_WINDOW
from app.spend.vendors import vendor_for_reference

VendorCategory = Literal["ai", "cloud", "source_hosting", "saas", "labour", "other"]
ConnectorKey = Literal[
    "github_billing",
    "aws_cost_explorer",
    "vercel_billing",
    "cloudflare_billing",
    "anthropic_cost_report",
    "google_play_earnings",
    "google_workspace_seats",
    "upstash_billing",
    "namecheap_domains",
]
Currency = Annotated[str, Field(pattern=r"^[A-Z]{3}$")]
#: Stored without outer whitespace; unique per tenant ignoring case
#: (``uq_overview_vendors_name``), as ledger attribution matches it.
VendorName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
]

assert set(VendorCategory.__args__) == set(VENDOR_CATEGORIES)  # type: ignore[attr-defined]
assert set(ConnectorKey.__args__) == set(SPEND_CONNECTORS)  # type: ignore[attr-defined]

#: A connector_config VALUE with a known credential prefix: GitHub tokens
#: (classic, fine-grained, OAuth, user-to-server, refresh), OpenAI- and
#: Anthropic-style ``sk-`` keys, Stripe live keys, Slack tokens, AWS access
#: key ids. Credentials live in Secrets Manager (plan decision 7), never in a
#: database row.
_SECRET_PREFIX = re.compile(
    r"^(gh[pousr]_|github_pat_|sk-|sk_live_|rk_live_|xox[abpors]-)"
    r"|^(AKIA|ASIA)[A-Z0-9]{16}$"
)


def _parse_id(value: str) -> UUID:
    try:
        return UUID(value)
    except ValueError as exc:
        raise RecordNotFound(value) from exc


def _check_config(config: dict[str, Any] | None, connector: str | None) -> None:
    """Admit only the connector's declared non-secret settings.

    Every key must be on the connector's allow-list
    (:attr:`app.spend.connectors.ConnectorSpec.config_keys`; a vendor without
    a connector admits none), each value a string, number, boolean or a list
    of those, and no string may carry a known credential prefix. Raised by
    the STORE rather than as a pydantic error, because a validation error
    echoes the input — and the input here may be the very secret being
    refused: a refusal names KEYS, never a value."""
    if not config:
        return
    spec = connector_spec(connector)
    allowed = spec.config_keys if spec is not None else frozenset()
    # A key NAME can be the secret too (a token pasted as a key): one with a
    # credential prefix is redacted before it is named in the refusal.
    unknown = sorted(
        "<redacted: shaped like a credential>"
        if _SECRET_PREFIX.search(str(k).strip())
        else str(k)
        for k in config
        if k not in allowed
    )
    if unknown:
        raise StoreRefused(
            422,
            "config_key_not_allowed",
            f"connector_config admits only {sorted(allowed) or 'no keys'} for "
            f"connector {connector!r}; {unknown} are not among them. Credentials "
            "are linked through the credential vault, never stored here.",
        )
    shaped: list[str] = []
    secret: list[str] = []
    for key, value in config.items():
        items = value if isinstance(value, list) else [value]
        for item in items:
            if not isinstance(item, str | int | float | bool) and item is not None:
                shaped.append(str(key))
            elif isinstance(item, str) and _SECRET_PREFIX.search(item.strip()):
                secret.append(str(key))
    if secret:
        raise StoreRefused(
            422,
            "credential_in_config",
            f"connector_config holds non-secret settings only; the value of "
            f"{sorted(set(secret))} is shaped like a credential — link it "
            "through the credential vault instead.",
        )
    if shaped:
        raise StoreRefused(
            422,
            "config_value_not_allowed",
            f"connector_config values are strings, numbers, booleans or lists "
            f"of those; {sorted(set(shaped))} are not.",
        )


# ---------------------------------------------------------------------------
# Vendors
# ---------------------------------------------------------------------------


class VendorRead(BaseModel):
    id: str
    name: str
    category: VendorCategory
    preset_key: str | None
    connector: ConnectorKey | None
    connector_config: dict[str, Any]
    version: int
    created_at: datetime
    updated_at: datetime


class VendorCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: VendorName
    category: VendorCategory
    preset_key: str | None = Field(default=None, max_length=100)
    connector: ConnectorKey | None = None
    connector_config: dict[str, Any] = Field(default_factory=dict)


class VendorUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: VendorName | None = None
    category: VendorCategory | None = None
    preset_key: str | None = Field(default=None, max_length=100)
    connector: ConnectorKey | None = None
    connector_config: dict[str, Any] | None = None


def _vendor_read(row: Vendor) -> VendorRead:
    return VendorRead(
        id=str(row.id),
        name=row.name,
        category=row.category,  # type: ignore[arg-type]
        preset_key=row.preset_key,
        connector=row.connector,  # type: ignore[arg-type]
        connector_config=dict(row.connector_config or {}),
        version=row.version,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


# ---------------------------------------------------------------------------
# Spend rules
# ---------------------------------------------------------------------------

Threshold = Annotated[int, Field(ge=1, le=1000)]


class SpendRuleRead(BaseModel):
    id: str
    vendor_id: str | None
    currency: str
    monthly_ceiling_micros: int | None
    daily_abs_micros: int | None
    spike_multiplier: Decimal | None
    median_window_days: int | None
    mtd_thresholds_pct: list[int] | None
    product_filter: list[str] | None
    note: str | None
    version: int
    created_at: datetime
    updated_at: datetime


class SpendRuleCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    #: NULL = an org-wide rule over every vendor.
    vendor_id: UUID | None = None
    currency: Currency = "USD"
    monthly_ceiling_micros: int | None = Field(default=None, ge=0)
    daily_abs_micros: int | None = Field(default=None, ge=0)
    spike_multiplier: Annotated[Decimal, numeric(6, 2, gt=1)] | None = None
    median_window_days: int | None = Field(default=None, ge=7, le=90)
    mtd_thresholds_pct: list[Threshold] | None = Field(default=None, max_length=20)
    product_filter: list[Annotated[str, Field(min_length=1, max_length=100)]] | None = (
        Field(default=None, max_length=50)
    )
    note: str | None = Field(default=None, max_length=2000)


class SpendRuleUpdate(BaseModel):
    """Partial: a field left out is unchanged; a field sent as ``null`` is
    cleared. The vendor a rule belongs to is fixed at creation."""

    model_config = ConfigDict(extra="forbid")

    currency: Currency | None = None
    monthly_ceiling_micros: int | None = Field(default=None, ge=0)
    daily_abs_micros: int | None = Field(default=None, ge=0)
    spike_multiplier: Annotated[Decimal, numeric(6, 2, gt=1)] | None = None
    median_window_days: int | None = Field(default=None, ge=7, le=90)
    mtd_thresholds_pct: list[Threshold] | None = Field(default=None, max_length=20)
    product_filter: list[Annotated[str, Field(min_length=1, max_length=100)]] | None = (
        Field(default=None, max_length=50)
    )
    note: str | None = Field(default=None, max_length=2000)


def _rule_read(row: SpendRule) -> SpendRuleRead:
    return SpendRuleRead(
        id=str(row.id),
        vendor_id=str(row.vendor_id) if row.vendor_id else None,
        currency=row.currency,
        monthly_ceiling_micros=row.monthly_ceiling_micros,
        daily_abs_micros=row.daily_abs_micros,
        spike_multiplier=row.spike_multiplier,
        median_window_days=row.median_window_days,
        mtd_thresholds_pct=(
            sorted(row.mtd_thresholds_pct) if row.mtd_thresholds_pct else None
        ),
        product_filter=list(row.product_filter) if row.product_filter else None,
        note=row.note,
        version=row.version,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


# ---------------------------------------------------------------------------
# One ORM-backed store, two configurations
# ---------------------------------------------------------------------------

#: Fields an update may never touch through the generic route.
_FIXED = frozenset({"id", "tenant_id", "version", "created_at", "created_by"})


class _OrmStore:
    model: Any
    resource_label: str
    #: Columns whose UUID must name a vendor in the SAME tenant.
    vendor_fields: tuple[str, ...] = ()

    def _read(self, row: Any) -> BaseModel:
        raise NotImplementedError

    def _check(self, row: Any) -> None:
        """Cross-field rules the column CHECKs also enforce, raised as a 422
        naming the problem rather than a database error."""

    def _duplicate(self) -> StoreRefused:
        return StoreRefused(409, "name_taken", f"That {self.resource_label} exists.")

    async def _load(
        self, ctx: StoreContext, record_id: str, *, lock: bool = False
    ) -> Any:
        """``lock`` for a write: the row is held until the request commits and
        re-read even when the session already has it, so of two writes naming
        one version the second sees the first's and is refused as stale."""
        stmt = select(self.model).where(
            self.model.id == _parse_id(record_id),
            self.model.tenant_id == ctx.access.tenant_id,
        )
        if lock:
            stmt = stmt.with_for_update().execution_options(populate_existing=True)
        row = (await ctx.db.execute(stmt)).scalars().first()
        if row is None:
            raise RecordNotFound(record_id)
        return row

    async def _check_vendor(self, ctx: StoreContext, vendor_id: UUID | None) -> None:
        if vendor_id is None:
            return
        vendor = await vendor_for_reference(
            ctx.db, tenant_id=ctx.access.tenant_id, vendor_id=vendor_id
        )
        if vendor is None:
            # 422, never "exists elsewhere": another tenant's id is not news.
            raise StoreRefused(
                422, "unknown_vendor", "There is no such vendor in this project."
            )

    def _check_required(self, changes: dict[str, Any]) -> None:
        """Refuse an explicit ``null`` for a column that cannot hold one: every
        field of a partial update is optional, so its schema accepts the null."""
        columns = self.model.__table__.c
        missing = [
            k for k, v in changes.items() if v is None and not columns[k].nullable
        ]
        if missing:
            raise StoreRefused(
                422,
                "field_required",
                f"{' and '.join(missing)} cannot be null; leave a field out to "
                "keep its value.",
                extra={"fields": missing},
            )

    async def _flush(
        self,
        ctx: StoreContext,
        add: Any = None,
        changed: Any = None,
        changes: dict[str, Any] | None = None,
    ) -> None:
        """Write inside a savepoint, so a duplicate refused by a unique
        constraint leaves the request's transaction usable for the 409.

        An update's ``changes`` are applied to ``changed`` INSIDE the
        savepoint: ``begin_nested`` flushes pending state first, so edits
        made before it would hit the constraint outside the savepoint and
        poison the whole transaction. Only a unique violation is a
        duplicate; any other is re-raised. Either way the row is taken out of
        the session (an added row expunged, a changed row's edits expired),
        or the next autoflush would replay the same violation."""
        try:
            async with ctx.db.begin_nested():
                if add is not None:
                    ctx.db.add(add)
                if changed is not None:
                    for key, value in (changes or {}).items():
                        setattr(changed, key, value)
                await ctx.db.flush()
        except IntegrityError as exc:
            if add is not None and add in ctx.db:
                ctx.db.expunge(add)
            if changed is not None:
                ctx.db.expire(changed)
            if sqlstate(exc) == UNIQUE_VIOLATION:
                raise self._duplicate() from exc
            raise

    async def list(
        self, ctx: StoreContext, filters: dict[str, list[str]]
    ) -> ListResult:
        stmt = select(self.model).where(self.model.tenant_id == ctx.access.tenant_id)
        for raw in filters.get("vendor_id", []):
            try:
                stmt = stmt.where(self.model.vendor_id == UUID(raw))
            except ValueError:
                return ListResult(items=[])
        rows = (await ctx.db.execute(stmt.order_by(self.model.created_at))).scalars()
        return ListResult(items=[self._read(r) for r in rows.all()])

    async def get(self, ctx: StoreContext, record_id: str) -> BaseModel:
        return self._read(await self._load(ctx, record_id))

    async def create(self, ctx: StoreContext, payload: BaseModel) -> BaseModel:
        values = payload.model_dump()
        for name in self.vendor_fields:
            await self._check_vendor(ctx, values.get(name))
        row = self.model(
            tenant_id=ctx.access.tenant_id,
            version=1,
            created_by=ctx.access.actor,
            updated_by=ctx.access.actor,
            **values,
        )
        self._check(row)
        await self._flush(ctx, add=row)
        await ctx.db.refresh(row)
        return self._read(row)

    async def update(
        self,
        ctx: StoreContext,
        record_id: str,
        payload: BaseModel,
        expected_version: int,
    ) -> tuple[BaseModel, BaseModel]:
        row = await self._load(ctx, record_id, lock=True)
        before = self._read(row)
        if row.version != expected_version:
            raise StaleVersion(before)
        changes = {
            k: v
            for k, v in payload.model_dump(exclude_unset=True).items()
            if k not in _FIXED
        }
        self._check_required(changes)
        for name in self.vendor_fields:
            if name in changes:
                await self._check_vendor(ctx, changes[name])
        diff = {k: v for k, v in changes.items() if getattr(row, k) != v}
        if not diff:
            return before, before
        # Checked on a detached copy, so a refused edit never touches the
        # session's row (an autoflush would otherwise write it anyway).
        columns = [a.key for a in sa_inspect(row).mapper.column_attrs]
        probe = SimpleNamespace(**{k: getattr(row, k) for k in columns})
        for key, value in diff.items():
            setattr(probe, key, value)
        self._check(probe)
        final = {
            k: getattr(probe, k)
            for k in columns
            if getattr(probe, k) != getattr(row, k)
        }
        final["version"] = row.version + 1
        final["updated_by"] = ctx.access.actor
        await self._flush(ctx, changed=row, changes=final)
        await ctx.db.refresh(row)
        return before, self._read(row)

    async def delete(
        self, ctx: StoreContext, record_id: str, expected_version: int
    ) -> BaseModel:
        row = await self._load(ctx, record_id, lock=True)
        before = self._read(row)
        if row.version != expected_version:
            raise StaleVersion(before)
        await ctx.db.delete(row)
        await ctx.db.flush()
        return before


#: What makes a vendor "in use": its imports, the money they reported, any
#: alert rule set on it, and any alert coord may still hold open: coord's copy
#: closes only when the alert's own resolution reaches it. Past the retry window
#: that is no longer sent, so it no longer holds the vendor.
_VENDOR_USES: tuple[tuple[str, Any, tuple[Any, ...]], ...] = (
    ("import runs", CostImportRun, ()),
    ("reported charges", SpendLineItem, ()),
    ("a spend rule", SpendRule, ()),
    (
        "an open alert",
        SpendAlert,
        (
            or_(
                SpendAlert.resolved_at.is_(None),
                and_(
                    SpendAlert.coord_status != "sent",
                    SpendAlert.resolved_at >= func.now() - RETRY_WINDOW,
                ),
            ),
        ),
    ),
)


class VendorStore(_OrmStore):
    model = Vendor
    resource_label = "vendor"

    def _read(self, row: Any) -> BaseModel:
        return _vendor_read(row)

    def _duplicate(self) -> StoreRefused:
        return StoreRefused(
            409, "name_taken", "There is already a vendor with that name here."
        )

    def _check(self, row: Any) -> None:
        _check_config(row.connector_config, row.connector)

    async def update(  # type: ignore[override]
        self,
        ctx: StoreContext,
        record_id: str,
        payload: BaseModel,
        expected_version: int,
    ) -> tuple[BaseModel, BaseModel]:
        # connector_config is NOT NULL: a null in a partial update means "no
        # settings", i.e. {}.
        if "connector_config" in payload.model_fields_set and (
            getattr(payload, "connector_config", None) is None
        ):
            payload = payload.model_copy(update={"connector_config": {}})
        return await super().update(ctx, record_id, payload, expected_version)

    async def delete(
        self, ctx: StoreContext, record_id: str, expected_version: int
    ) -> BaseModel:
        """Refused while the vendor is in use: the foreign keys CASCADE, so a
        delete would take the provider's reported history with it."""
        # Locked before the check: an ingest inserting a run or line takes a KEY
        # SHARE lock on this row, so none can land in between, and the version
        # compared here is the one the delete below compares.
        row = await self._load(ctx, record_id, lock=True)
        if row.version == expected_version:
            used_by = [
                label
                for label, model, which in _VENDOR_USES
                if await ctx.db.scalar(
                    select(model.id).where(model.vendor_id == row.id, *which).limit(1)
                )
            ]
            if used_by:
                raise StoreRefused(
                    409,
                    "vendor_in_use",
                    f"This vendor has {' and '.join(used_by)}, which deleting it "
                    "would delete too. It can only be deleted while it has none.",
                    extra={"used_by": used_by},
                )
        return await super().delete(ctx, record_id, expected_version)


class SpendRuleStore(_OrmStore):
    model = SpendRule
    resource_label = "spend rule"
    vendor_fields = ("vendor_id",)

    def _read(self, row: Any) -> BaseModel:
        return _rule_read(row)

    def _duplicate(self) -> StoreRefused:
        return StoreRefused(
            409,
            "name_taken",
            "That vendor (or the org-wide scope) already has a rule; edit it instead.",
        )

    def _check(self, row: Any) -> None:
        from app.spend.summary import SUMMARY_CURRENCY

        if row.currency != SUMMARY_CURRENCY:
            raise StoreRefused(
                422,
                "unsupported_currency",
                f"Spend rules are in {SUMMARY_CURRENCY}, the currency every spend "
                f"total is in; {row.currency} is not supported yet.",
            )
        if row.mtd_thresholds_pct and row.monthly_ceiling_micros is None:
            raise StoreRefused(
                422,
                "thresholds_without_ceiling",
                "Month-to-date thresholds are percentages of monthly_ceiling_micros; "
                "set a ceiling too.",
            )
        if row.mtd_thresholds_pct:
            row.mtd_thresholds_pct = sorted(set(row.mtd_thresholds_pct))


def vendor_store() -> VendorStore:
    return VendorStore()


def spend_rule_store() -> SpendRuleStore:
    return SpendRuleStore()
