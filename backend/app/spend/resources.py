"""The editable spend resources: vendors and spend rules.

Each is a :class:`~app.overview.resource.ResourceSpec` in
``app.overview.registry``, so it gets the authoring layer's generic CRUD, the
``If-Match`` concurrency contract, ``overview.change_log`` audit and the
``project_admin`` write rule from one place. This module supplies the read and
write shapes and one small ORM-backed store per resource.

Recurring costs and manually entered money are NOT spend resources: they are
authored on the Costs page (``app.overview.costs``), and the spend read reads
them from there (``app.spend.ledger``).
"""

from __future__ import annotations

import collections
import math
import re
from datetime import datetime
from decimal import Decimal
from types import SimpleNamespace
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import inspect as sa_inspect
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.models.overview import (
    SPEND_CONNECTORS,
    VENDOR_CATEGORIES,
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
]
Currency = Annotated[str, Field(pattern=r"^[A-Z]{3}$")]
#: Stored without outer whitespace; unique per tenant ignoring case
#: (``uq_overview_vendors_name``), as ledger attribution matches it.
VendorName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
]

assert set(VendorCategory.__args__) == set(VENDOR_CATEGORIES)  # type: ignore[attr-defined]
assert set(ConnectorKey.__args__) == set(SPEND_CONNECTORS)  # type: ignore[attr-defined]

#: A connector_config key that looks like a credential. Credentials live in
#: Secrets Manager (plan decision 7) and never in a database row.
_SECRETISH = re.compile(
    r"(token|secret|password|passwd|api_?key|private|credential)", re.I
)


#: A connector_config VALUE with a known credential prefix: GitHub tokens
#: (classic, fine-grained, OAuth, app), OpenAI/Anthropic-style ``sk-`` keys,
#: AWS access key ids, Slack tokens.
_SECRET_PREFIX = re.compile(
    r"^(gh[pousr]_|github_pat_|sk-|sk_live_|rk_live_|xox[abpors]-)"
    r"|^(AKIA|ASIA)[A-Z0-9]{16}$"
)
#: The shape of a bare generated token: one long run of token characters.
_TOKEN_SHAPE = re.compile(r"^[A-Za-z0-9+/=_\-]{32,}$")
_UUID_SHAPE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)
#: Shannon entropy, bits per character, above which a token-shaped value is
#: taken for random (a generated secret) rather than a name or a slug.
_TOKEN_ENTROPY_BITS = 3.5


def _entropy(value: str) -> float:
    n = len(value)
    return -sum((c / n) * math.log2(c / n) for c in collections.Counter(value).values())


def _looks_like_secret(value: str) -> bool:
    """A string value that looks like a credential: a known token prefix, or
    a long high-entropy token (32+ token characters mixing letters and
    digits). A UUID — an org or account id — is not one."""
    value = value.strip()
    if _SECRET_PREFIX.search(value):
        return True
    if not _TOKEN_SHAPE.match(value) or _UUID_SHAPE.match(value):
        return False
    has_letter = any(c.isalpha() for c in value)
    has_digit = any(c.isdigit() for c in value)
    return has_letter and has_digit and _entropy(value) >= _TOKEN_ENTROPY_BITS


def _parse_id(value: str) -> UUID:
    try:
        return UUID(value)
    except ValueError as exc:
        raise RecordNotFound(value) from exc


def _check_config(config: dict[str, Any] | None) -> None:
    """Refuse a key named like a credential, or a string value shaped like
    one (:func:`_looks_like_secret`). Raised by the STORE rather than as a
    pydantic error, because a validation error echoes the input — and the
    input here may be the very secret being refused; the refusal names the
    PATH only, never the value."""
    if not config:
        return
    bad: list[str] = []

    def walk(value: Any, path: str) -> None:
        if isinstance(value, dict):
            for key, inner in value.items():
                where = f"{path}.{key}" if path else str(key)
                if _SECRETISH.search(str(key)):
                    bad.append(where)
                walk(inner, where)
        elif isinstance(value, list):
            for index, inner in enumerate(value):
                walk(inner, f"{path}[{index}]")
        elif isinstance(value, str) and _looks_like_secret(value):
            bad.append(path)

    walk(config, "")
    bad = sorted(set(bad))
    if bad:
        raise StoreRefused(
            422,
            "credential_in_config",
            f"connector_config holds non-secret settings only; {bad} look like "
            "credentials — link those through the credential vault instead.",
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
    monthly_ceiling_micros: int | None = Field(default=None, gt=0)
    daily_abs_micros: int | None = Field(default=None, gt=0)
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
    monthly_ceiling_micros: int | None = Field(default=None, gt=0)
    daily_abs_micros: int | None = Field(default=None, gt=0)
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

    async def _load(self, ctx: StoreContext, record_id: str) -> Any:
        row = (
            (
                await ctx.db.execute(
                    select(self.model).where(
                        self.model.id == _parse_id(record_id),
                        self.model.tenant_id == ctx.access.tenant_id,
                    )
                )
            )
            .scalars()
            .first()
        )
        if row is None:
            raise RecordNotFound(record_id)
        return row

    async def _check_vendor(self, ctx: StoreContext, vendor_id: UUID | None) -> None:
        if vendor_id is None:
            return
        found = await ctx.db.scalar(
            select(Vendor.id).where(
                Vendor.id == vendor_id, Vendor.tenant_id == ctx.access.tenant_id
            )
        )
        if found is None:
            # 422, never "exists elsewhere": another tenant's id is not news.
            raise StoreRefused(
                422, "unknown_vendor", "There is no such vendor in this project."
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
        poison the whole transaction. On refusal the row is taken out of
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
            raise self._duplicate() from exc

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
        row = await self._load(ctx, record_id)
        before = self._read(row)
        if row.version != expected_version:
            raise StaleVersion(before)
        changes = {
            k: v
            for k, v in payload.model_dump(exclude_unset=True).items()
            if k not in _FIXED
        }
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
        row = await self._load(ctx, record_id)
        before = self._read(row)
        if row.version != expected_version:
            raise StaleVersion(before)
        await ctx.db.delete(row)
        await ctx.db.flush()
        return before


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
        _check_config(row.connector_config)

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
