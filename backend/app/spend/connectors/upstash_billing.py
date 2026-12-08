"""Upstash developer API → spend line items (plan Phase 9).

HTTP Basic with ``<account email>:<api key>`` against
``https://api.upstash.com``:

* ``GET /v2/redis/databases`` lists the databases (``database_id``,
  ``database_name``, ``creation_time``…), then ``GET /v2/redis/stats/{id}``
  per database answers ``dailybilling`` — a ``[{"x": <day>, "y": <amount in
  USD>}]`` series — and ``total_monthly_billing``.
* ``GET /v2/qstash/stats`` answers the same billing fields for QStash. An
  account with no QStash answers 404, which is read as "no QStash resource",
  not as a failure; any other error fails the pull.

**Provider-reported, not estimated**: ``dailybilling`` is Upstash's own daily
figure per resource, so nothing is derived from usage × price.
``source_ref = upstash:<resource type>:<id>:<day>``.

The series takes no period: it is Upstash's trailing window, documented as
the CURRENT month. Whether it still states the previous month's last days
once the month turns is UNKNOWN, so the server pull never stores a day it
fetched inside the lag:

* a pull asks only for SETTLED days — from the oldest day no pull has
  completed (``FetchContext.pull_start``) to the newest day whose lag has
  passed (:func:`app.spend.freshness.last_complete_day`). Today and
  yesterday are never stored, so every day a run writes is complete the
  moment it is written, and no day is ever "known" on a figure fetched while
  it was still settling. The cost: a day the series no longer states once it
  settles (the month's last days, if the window is the current month only)
  stays UNKNOWN — never $0 — and the run carries a notice naming the days.
* a pull whose series states none of those days (the 1st of the month, when
  the new month's window has nothing settled yet) stores nothing and fails
  nothing: the provider has not published them.

The statement a run stores is exactly the days the series states: the run's
period is clipped to them, and a day outside it stays UNKNOWN, never $0. A
resource whose series begins later than the others' clips the run's start to
it — unless the database list says the resource was CREATED on that day or
later (``creation_time``): the days before it are days it did not exist.
``total_monthly_billing`` is kept as a fact (context), never as an entry.

Payload (both transports): ``{"resources": [{"type": "redis"|"qstash", "id",
"name", "created": <ISO day, optional>, "stats": {<the stats answer
verbatim>}}]}``. A pushed range is the pusher's own statement; the
settled-days clip above is the server pull's.

The shape is from Upstash's documentation; until a real response is captured
it is UNKNOWN whether ``x`` is a timestamp string or epoch number, so both are
read (the fixture says so).
"""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from typing import Any

from app.spend.connectors import (
    ConnectorSpec,
    CredentialField,
    CredentialRejected,
    FetchContext,
    IngestQuery,
    NormalisedBatch,
    NormalisedEntry,
    NormaliseError,
    Pull,
    _http,
    micros,
)

API = "https://api.upstash.com"
RESOURCE_TYPES = ("redis", "qstash")
LAG_HOURS = 24


def _point_day(x: Any, where: str) -> date:
    if isinstance(x, bool):
        raise NormaliseError(f"{where}.x is not a date")
    if isinstance(x, int | float):
        seconds = x / 1000 if x > 1e11 else x
        return datetime.fromtimestamp(seconds, tz=UTC).date()
    if isinstance(x, str) and len(x) >= 10:
        try:
            return date.fromisoformat(x[:10])
        except ValueError:
            pass
    raise NormaliseError(f"{where}.x is not a date")


def _created_day(resource: Any, where: str) -> date | None:
    """The resource's creation day, when the payload states one."""
    if not isinstance(resource, dict) or resource.get("created") is None:
        return None
    try:
        return date.fromisoformat(str(resource["created"])[:10])
    except ValueError as exc:
        raise NormaliseError(f"{where}.created is not a date") from exc


def normalise(raw: Any, query: IngestQuery, config: dict[str, Any]) -> NormalisedBatch:
    if not isinstance(raw, dict) or not isinstance(raw.get("resources"), list):
        raise NormaliseError("payload has no resources list — not an Upstash read")
    if not query.is_day:
        raise NormaliseError("Upstash payloads are day or range statements")
    start, end = query.days()

    points: list[tuple[str, str, str, date, int]] = []
    monthly: dict[str, Any] = {}
    created: dict[tuple[str, str], date | None] = {}
    for index, resource in enumerate(raw["resources"]):
        where = f"resources[{index}]"
        if not isinstance(resource, dict):
            raise NormaliseError(f"{where} is not an object")
        kind = resource.get("type")
        if kind not in RESOURCE_TYPES:
            raise NormaliseError(f"{where}.type is not one of {RESOURCE_TYPES}")
        rid = str(resource.get("id") or "")
        if not rid:
            raise NormaliseError(f"{where} has no id")
        created[(str(kind), rid)] = _created_day(resource, where)
        name = str(resource.get("name") or rid)
        stats = resource.get("stats")
        if not isinstance(stats, dict) or not isinstance(
            stats.get("dailybilling"), list
        ):
            raise NormaliseError(f"{where}.stats has no dailybilling series")
        for p_index, point in enumerate(stats["dailybilling"]):
            pw = f"{where}.stats.dailybilling[{p_index}]"
            if not isinstance(point, dict):
                raise NormaliseError(f"{pw} is not an object")
            day = _point_day(point.get("x"), pw)
            amount = micros(point.get("y"), field_name=f"{pw}.y")
            points.append((str(kind), rid, name, day, amount))
        if stats.get("total_monthly_billing") is not None:
            monthly[f"{kind}:{rid}"] = stats["total_monthly_billing"]

    # Each resource's stated days inside the query range.
    per_resource: dict[tuple[str, str], set[date]] = {}
    for kind, rid, _name, day, _amount in points:
        if start <= day <= end:
            per_resource.setdefault((kind, rid), set()).add(day)
    # Every resource the payload names must state a day in the range: one that
    # is silent (an empty series, or only days outside it) is UNKNOWN, and
    # leaving it out would read as $0 for it — unless it was created after
    # the range, when it has no day there to state.
    for index, resource in enumerate(raw["resources"]):
        key = (str(resource.get("type")), str(resource.get("id")))
        if key in per_resource:
            continue
        born = created[key]
        if born is not None and born > end:
            continue
        raise NormaliseError(
            f"resources[{index}] ({key[0]} {key[1]}) states no day "
            f"within {start}..{end} — UNKNOWN, not $0"
        )
    notices: list[str] = []
    if per_resource:
        # The statement is the days EVERY resource states — a day one
        # resource is silent on is UNKNOWN for it, never $0 — so the run is
        # the intersection of the resources' spans, and inside it every
        # resource must state every day. A series that begins on or after
        # its resource's creation day does not clip the start: before it,
        # the resource did not exist.
        lo = start
        for key, days in per_resource.items():
            born = created[key]
            if born is None or min(days) > born:
                lo = max(lo, min(days))
        hi = min(max(days) for days in per_resource.values())
        if lo > hi:
            raise NormaliseError(
                "the resources' dailybilling series share no day — UNKNOWN"
            )
        for (kind, rid), days in sorted(per_resource.items()):
            first = max(lo, created[(kind, rid)] or lo)
            missing = [d.isoformat() for d in _days(first, hi) if d not in days]
            if missing:
                raise NormaliseError(
                    f"{kind} {rid} states no figure for {', '.join(missing)}"
                )
        if lo > start:
            notices.append(
                "Upstash's dailybilling series does not state "
                f"{start.isoformat()}..{(lo - timedelta(days=1)).isoformat()}; "
                "those days stay UNKNOWN."
            )
    else:
        # No resource existed in the range: the provider has stated the
        # whole range, and there is nothing to bill.
        lo, hi = start, end

    merged: dict[str, NormalisedEntry] = {}
    for kind, rid, name, day, amount in points:
        if not lo <= day <= hi:
            continue
        ref = f"upstash:{kind}:{rid}:{day.isoformat()}"
        prior = merged.get(ref)
        merged[ref] = NormalisedEntry(
            source_ref=ref,
            period_start=day,
            period_end=day,
            amount_micros=amount + (prior.amount_micros if prior else 0),
            currency="USD",
            scope_label=name,
            sku=kind,
            product=kind,
            description=f"Upstash {kind} {name}",
            category="cloud",
        )
    # The ref puts the day LAST, so a day's statement is addressed per
    # resource: one "prefix" (the whole ref) per resource and stated day. A
    # resource the payload no longer names keeps its history (it was real).
    prefixes = sorted(
        f"upstash:{kind}:{rid}:{day.isoformat()}"
        for (kind, rid) in per_resource
        for day in _days(max(lo, created[(kind, rid)] or lo), hi)
    )
    return NormalisedBatch(
        granularity="range" if hi > lo else "day",
        period_start=lo,
        period_end=hi,
        items_seen=len(points),
        provider_endpoint=f"GET {API}/v2/redis/stats/{{id}} dailybilling {lo}..{hi}",
        entries=list(merged.values()),
        ref_prefix=prefixes[0] if prefixes else None,
        extra_ref_prefixes=prefixes[1:],
        facts={"total_monthly_billing": monthly},
        notices=notices,
    )


def _days(lo: date, hi: date) -> list[date]:
    out: list[date] = []
    day = lo
    while day <= hi:
        out.append(day)
        day += timedelta(days=1)
    return out


def _creation_day(db: dict[str, Any]) -> str | None:
    """``creation_time`` (epoch seconds) from the database list as an ISO
    day, or ``None`` when Upstash did not state a usable one."""
    value = db.get("creation_time")
    if isinstance(value, bool) or not isinstance(value, int | float) or value <= 0:
        return None
    seconds = value / 1000 if value > 1e11 else value
    return datetime.fromtimestamp(seconds, tz=UTC).date().isoformat()


def _states_a_day(resources: list[dict[str, Any]], start: date, end: date) -> bool:
    """Does any resource's series state a day in ``start..end``? A point that
    cannot be read counts as stated, so the normaliser refuses it by name."""
    for resource in resources:
        stats = resource.get("stats")
        series = stats.get("dailybilling") if isinstance(stats, dict) else None
        for point in series if isinstance(series, list) else []:
            if not isinstance(point, dict):
                return True
            try:
                day = _point_day(point.get("x"), "dailybilling")
            except NormaliseError:
                return True
            if start <= day <= end:
                return True
    return False


def _pull_window(ctx: FetchContext) -> tuple[date, date]:
    """The SETTLED days a pull asks for: from the oldest day no pull has
    completed to the newest day whose lag has passed."""
    from app.spend.freshness import last_complete_day  # cycle: it reads CONNECTORS

    settled = last_complete_day(ctx.now, LAG_HOURS)
    month = settled.replace(day=1)
    # A first pull backfills the settled day's month. A later one may reach
    # back into the previous month: the days it could not complete before
    # the month turned are asked for again, in case the series still states
    # them (UNKNOWN until a capture says whether it does).
    first = (
        month
        if ctx.last_pulled_day is None
        else (month - timedelta(days=1)).replace(day=1)
    )
    return ctx.pull_start(first, LAG_HOURS), settled


async def _get(credential: dict[str, Any], path: str) -> Any:
    email, api_key = _http.require_fields(credential, "email", "api_key")
    return await _http.get_json(
        f"{API}{path}", provider="Upstash", auth=(email, api_key)
    )


async def validate(credential: dict[str, Any], config: dict[str, Any]) -> None:
    body = await _get(credential, "/v2/redis/databases")
    if not isinstance(body, list):
        raise CredentialRejected(
            "invalid_response", "Upstash did not answer with a database list"
        )


async def fetch(ctx: FetchContext) -> list[Pull]:
    start, end = _pull_window(ctx)
    if start > end:
        return []  # every settled day is already complete
    databases = await _get(ctx.credential, "/v2/redis/databases")
    if not isinstance(databases, list):
        raise CredentialRejected(
            "invalid_response", "Upstash did not answer with a database list"
        )
    resources: list[dict[str, Any]] = []
    for db in databases:
        if not isinstance(db, dict) or not db.get("database_id"):
            raise CredentialRejected(
                "invalid_response", "a database has no database_id"
            )
        rid = str(db["database_id"])
        stats = await _get(ctx.credential, f"/v2/redis/stats/{rid}")
        resource: dict[str, Any] = {
            "type": "redis",
            "id": rid,
            "name": db.get("database_name") or rid,
            "stats": stats,
        }
        if (born := _creation_day(db)) is not None:
            resource["created"] = born
        resources.append(resource)
    try:
        qstash = await _get(ctx.credential, "/v2/qstash/stats")
    except CredentialRejected as exc:
        if exc.reason != "not_found":
            raise
    else:
        if isinstance(qstash, dict) and isinstance(qstash.get("dailybilling"), list):
            resources.append(
                {"type": "qstash", "id": "qstash", "name": "QStash", "stats": qstash}
            )
    if resources and not _states_a_day(resources, start, end):
        # The series states none of the settled days (the 1st of the month,
        # when the new month's window has nothing settled yet): the provider
        # has not published them — not a failure, and nothing is stored.
        return []
    return [Pull(IngestQuery.for_range(start, end), {"resources": resources})]


SPEC = ConnectorSpec(
    key="upstash_billing",
    provider="Upstash",
    expected_lag_hours=LAG_HOURS,
    provenance="as reported by the Upstash developer API (dailybilling)",
    normalise=normalise,
    # Nothing in connector_config is read: the linked email+key name the
    # account.
    config_keys=frozenset(),
    credential_fields=(
        CredentialField("email", "Account email", secret=False),
        CredentialField("api_key", "Developer API key"),
    ),
    credential_help=(
        "console.upstash.com -> Account -> Developer API (Management API) -> "
        "Create API Key: name qontinui-spend, permission Read Only, expiry 1 "
        "year. Link it with the account email it belongs to. A fixed-price "
        "plan is a recurring cost — add it on the Costs page."
    ),
    validate=validate,
    fetch=fetch,
    min_pull_interval_hours=1,
)
