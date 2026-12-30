"""The in-house client-telemetry aggregate: upsert, window read, prune.

Phase 5 (W1) of plan
``2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry``.
The table, ``web.client_telemetry_minute_buckets``, is described by the
docstring of its migration (``clienttel_inhouse_01_minute_buckets``). One row
per (server receive minute, page load, dimension tuple); nothing else about an
event is stored.

Three operations:

* :func:`upsert_event` — called by ``POST /api/v1/client-telemetry/events``
  after validation. The bucket is the database's receive minute,
  ``date_trunc('minute', now())``; a conflict adds ``event_count`` and
  ``weight``.
* :func:`read_window` — called by ``GET /api/v1/client-telemetry/window``,
  coord's client-telemetry observer's read. The window is the last ``minutes``
  COMPLETE minutes, ``[date_trunc('minute', now()) - minutes, date_trunc(...))``,
  so the current minute is never read. A minute the window has read can
  still gain a row afterwards: an upsert takes its bucket from ``now()``, its
  transaction's start, and commits later. So an upsert that starts in the last
  moments of minute M and commits early in M + 1 is missed by a read of M
  made in between.
* :func:`prune_expired` — the scheduled ``client_telemetry_prune`` job
  (``app.core.scheduler``): rows older than 7 days go.

The table has no SQLAlchemy model, as ``app/jobs/journey_edge_retention.py``'s
has none, so this module speaks plain SQL through ``sqlalchemy.text``. Every
statement's text is a constant: a caller's values only ever travel as bound
parameters.
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Literal, get_args

import structlog
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

logger = structlog.get_logger(__name__)

TABLE = "web.client_telemetry_minute_buckets"

#: Rows older than this many days are pruned (plan D2: the lower bound of the
#: twin's raw-grade retention; the observer itself needs 15 minutes).
RETENTION_DAYS = 7

PAGE_VIEW = "page_view"
WEB_VITAL = "web_vital"

#: The ten incident kinds: something went wrong on a page.
IncidentKind = Literal[
    "console_error",
    "unhandled_rejection",
    "window_error",
    "fetch_failure",
    "cors_failure",
    "csp_violation",
    "auth_callback_failure",
    "resource_error",
    "hydration_error",
    "react_error",
]

#: Every kind the table stores: the incidents plus ``page_view`` and
#: ``web_vital``. The beacon's ``ClientTelemetryKind``
#: (``frontend/src/lib/telemetry/types.ts``) and the migration's CHECK
#: constraint (a revision imports no application code) spell out the same
#: twelve; a test pins all three equal.
StoredKind = Literal[IncidentKind, "page_view", "web_vital"]

INCIDENT_KINDS: tuple[str, ...] = get_args(IncidentKind)
STORED_KINDS: tuple[str, ...] = get_args(StoredKind)

#: The kinds whose ``request_host`` the window's ``hosts`` list reports.
HOST_KINDS: tuple[str, ...] = ("cors_failure", "csp_violation", "fetch_failure")

#: The ``failure_class`` of a violation of a report-only policy. Nothing was
#: blocked, so it is a measurement and not an incident, whatever its kind; the
#: host it names is still listed in the window's ``hosts``.
REPORT_ONLY = "report_only"

#: The most entries the window's ``hosts`` list holds FOR EACH of
#: :data:`HOST_KINDS`, so a flood of one kind cannot push the other's hosts out.
#: ``request_host`` is the
#: caller's own text on a public route, so without a bound the number of
#: distinct hosts, and with it the size of the answer, is the sender's to choose.
MAX_WINDOW_HOSTS_PER_KIND = 200

#: The route whose page loads ``auth_callback.page_loads`` counts.
AUTH_CALLBACK_ROUTE = "/auth/callback"


@dataclass(frozen=True)
class BucketEvent:
    """One validated event, reduced to the columns the table stores.

    A blank string means "not carried by this event", as the table's
    ``DEFAULT ''`` does.
    """

    surface: str
    origin: str
    release: str
    kind: str
    route_template: str
    request_host: str
    failure_class: str
    vital_name: str
    vital_rating: str
    session_hash: str
    count: int
    sample_rate: float

    @property
    def weight(self) -> float:
        """``count / sample_rate`` for a ``page_view`` (the page loads it
        stands for), else ``count``."""
        if self.kind == PAGE_VIEW:
            return self.count / self.sample_rate
        return float(self.count)


#: Folds one event into its receive-minute bucket; bind it with
#: :func:`upsert_parameters`.
UPSERT_SQL = text(
    f"""
    INSERT INTO {TABLE} AS b (
        bucket_start, surface, origin, release, kind, route_template,
        request_host, failure_class, vital_name, vital_rating, session_hash,
        event_count, weight
    )
    VALUES (
        date_trunc('minute', now()), :surface, :origin, :release, :kind,
        :route_template, :request_host, :failure_class, :vital_name,
        :vital_rating, :session_hash, :event_count, :weight
    )
    ON CONFLICT ON CONSTRAINT pk_client_telemetry_minute_buckets DO UPDATE
       SET event_count = b.event_count + EXCLUDED.event_count,
           weight = b.weight + EXCLUDED.weight
    """
)


def upsert_parameters(event: BucketEvent) -> dict[str, str | int | float]:
    """The bind parameters of :data:`UPSERT_SQL` for ``event``."""
    return {
        "surface": event.surface,
        "origin": event.origin,
        "release": event.release,
        "kind": event.kind,
        "route_template": event.route_template,
        "request_host": event.request_host,
        "failure_class": event.failure_class,
        "vital_name": event.vital_name,
        "vital_rating": event.vital_rating,
        "session_hash": event.session_hash,
        "event_count": event.count,
        "weight": event.weight,
    }


async def upsert_event(db: AsyncSession, event: BucketEvent) -> None:
    """Fold ``event`` into its receive-minute bucket. The caller commits."""
    await db.execute(UPSERT_SQL, upsert_parameters(event))


# ---------------------------------------------------------------------------
# The window read
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class KindCount:
    kind: str
    events: int
    sessions: int


@dataclass(frozen=True)
class HostCount:
    kind: str
    request_host: str
    events: int
    sessions: int


@dataclass(frozen=True)
class VitalCount:
    name: str
    rating: str
    events: int


@dataclass(frozen=True)
class TelemetryWindow:
    """What :func:`read_window` measured. Lists hold only what was observed:
    a kind, host or rating with no row in the window is absent, never a zero
    entry."""

    surface: str
    origin: str
    release: str | None
    window_start: datetime
    window_end: datetime
    observed_sessions: int
    estimated_sessions: int
    error_sessions: int
    kinds: list[KindCount]
    hosts: list[HostCount]
    auth_callback_page_loads: int
    auth_callback_failure_sessions: int
    vitals: list[VitalCount]
    #: The kinds that had more than :data:`MAX_WINDOW_HOSTS_PER_KIND` hosts, so
    #: ``hosts`` does not hold all of theirs.
    hosts_truncated_kinds: list[str] = field(default_factory=list)


def _sql_literals(values: tuple[str, ...]) -> str:
    """``'a', 'b'`` for an IN list of this module's own kind constants.

    Written out rather than bound because they are constants, not input; the
    check keeps it that way should a constant ever change shape.
    """
    for value in values:
        if not value.replace("_", "").isalpha() or not value.islower():
            raise ValueError(f"not a kind constant: {value!r}")
    return ", ".join(f"'{value}'" for value in values)


_NOT_INCIDENT = _sql_literals((PAGE_VIEW, WEB_VITAL))
_IS_INCIDENT = (
    f"kind NOT IN ({_NOT_INCIDENT}) "
    f"AND failure_class <> {_sql_literals((REPORT_ONLY,))}"
)

# ONE statement, so ONE snapshot. Under READ COMMITTED each statement sees what
# was committed when it began, so a window read as several statements could
# count a page load in ``kinds`` that its scalars had missed, when an ingest
# transaction committed between them. ``w`` is the window's rows; a CTE that is
# referenced more than once is materialized, so it is read once. Each list comes
# back as JSON text and is decoded by :func:`read_window`.
_WINDOW_SQL = f"""
    WITH bounds AS (
        SELECT date_trunc('minute', now()) - make_interval(mins => :minutes)
                   AS window_start,
               date_trunc('minute', now()) AS window_end
    ),
    w AS (
        SELECT t.session_hash, t.kind, t.route_template, t.request_host,
               t.failure_class, t.vital_name, t.vital_rating, t.event_count, t.weight
          FROM {TABLE} AS t
          JOIN bounds
            ON t.bucket_start >= bounds.window_start
           AND t.bucket_start < bounds.window_end
         WHERE t.surface = :surface AND t.origin = :origin{{release_filter}}
    ),
    by_host AS (
        SELECT kind, request_host, sum(event_count) AS events,
               count(DISTINCT session_hash) AS sessions
          FROM w
         WHERE kind IN ({_sql_literals(HOST_KINDS)})
           AND request_host <> ''
         GROUP BY kind, request_host
    ),
    ranked_hosts AS (
        SELECT kind, request_host, events, sessions,
               row_number() OVER (
                   PARTITION BY kind
                   ORDER BY sessions DESC, events DESC, request_host
               ) AS position
          FROM by_host
    )
    SELECT bounds.window_start,
           bounds.window_end,
           (SELECT count(DISTINCT session_hash) FROM w) AS observed_sessions,
           (SELECT coalesce(sum(weight), 0) FROM w WHERE kind = '{PAGE_VIEW}')
               AS page_view_weight,
           (SELECT count(DISTINCT session_hash) FROM w
             WHERE {_IS_INCIDENT}) AS error_sessions,
           (SELECT count(DISTINCT session_hash) FROM w
             WHERE kind = '{PAGE_VIEW}' AND route_template = :auth_callback_route)
               AS auth_callback_page_loads,
           (SELECT count(DISTINCT session_hash) FROM w
             WHERE kind = 'auth_callback_failure')
               AS auth_callback_failure_sessions,
           (SELECT coalesce(json_agg(k ORDER BY k.kind), '[]')::text
              FROM (SELECT kind, sum(event_count) AS events,
                           count(DISTINCT session_hash) AS sessions
                      FROM w
                     WHERE {_IS_INCIDENT}
                     GROUP BY kind) AS k) AS kinds,
           (SELECT coalesce(json_agg(h ORDER BY h.kind, h.request_host), '[]')::text
              FROM (SELECT kind, request_host, events, sessions
                      FROM ranked_hosts
                     WHERE position <= {MAX_WINDOW_HOSTS_PER_KIND}) AS h) AS hosts,
           (SELECT coalesce(json_agg(DISTINCT kind ORDER BY kind), '[]')::text
              FROM ranked_hosts
             WHERE position > {MAX_WINDOW_HOSTS_PER_KIND}) AS hosts_truncated_kinds,
           (SELECT coalesce(json_agg(v ORDER BY v.vital_name, v.vital_rating),
                            '[]')::text
              FROM (SELECT vital_name, vital_rating, sum(event_count) AS events
                      FROM w
                     WHERE kind = '{WEB_VITAL}' AND vital_name <> ''
                     GROUP BY vital_name, vital_rating) AS v) AS vitals
      FROM bounds
"""

_WINDOW_ALL_RELEASES_SQL = text(_WINDOW_SQL.format(release_filter=""))
_WINDOW_ONE_RELEASE_SQL = text(
    _WINDOW_SQL.format(release_filter=" AND t.release = :release")
)


def _round_half_up(value: float) -> int:
    """The nearest integer, a half rounding up: Python's ``round`` (and
    Postgres's on ``double precision``) round a half to even, which would make
    2.5 page loads read 2."""
    return int(math.floor(value + 0.5))


async def read_window(
    db: AsyncSession,
    *,
    surface: str,
    origin: str,
    minutes: int,
    release: str | None = None,
) -> TelemetryWindow:
    """Aggregate the last ``minutes`` complete minutes for one surface and
    origin, optionally one release. An empty window reads all zeros."""
    params: dict[str, Any] = {
        "surface": surface,
        "origin": origin,
        "minutes": minutes,
        "auth_callback_route": AUTH_CALLBACK_ROUTE,
    }
    statement = _WINDOW_ALL_RELEASES_SQL
    if release is not None:
        statement = _WINDOW_ONE_RELEASE_SQL
        params["release"] = release
    row = (await db.execute(statement, params)).one()
    return TelemetryWindow(
        surface=surface,
        origin=origin,
        release=release,
        window_start=row.window_start,
        window_end=row.window_end,
        observed_sessions=int(row.observed_sessions),
        estimated_sessions=_round_half_up(float(row.page_view_weight)),
        error_sessions=int(row.error_sessions),
        kinds=[
            KindCount(
                kind=item["kind"],
                events=int(item["events"]),
                sessions=int(item["sessions"]),
            )
            for item in json.loads(row.kinds)
        ],
        hosts=[
            HostCount(
                kind=item["kind"],
                request_host=item["request_host"],
                events=int(item["events"]),
                sessions=int(item["sessions"]),
            )
            for item in json.loads(row.hosts)
        ],
        hosts_truncated_kinds=json.loads(row.hosts_truncated_kinds),
        auth_callback_page_loads=int(row.auth_callback_page_loads),
        auth_callback_failure_sessions=int(row.auth_callback_failure_sessions),
        vitals=[
            VitalCount(
                name=item["vital_name"],
                rating=item["vital_rating"],
                events=int(item["events"]),
            )
            for item in json.loads(row.vitals)
        ],
    )


# ---------------------------------------------------------------------------
# Retention
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class PruneOutcome:
    """What one prune pass did. ``table_present`` False means it did not run
    (the migration is not applied); the counts are then 0 because nothing was
    measured, not because nothing had expired."""

    table_present: bool
    deleted: int
    kept: int


_TABLE_PRESENT_SQL = text("SELECT to_regclass(:table) IS NOT NULL")

_PRUNE_SQL = text(
    f"DELETE FROM {TABLE} WHERE bucket_start < now() - make_interval(days => :days)"
)

_COUNT_SQL = text(f"SELECT count(*) FROM {TABLE}")


async def prune_expired(db: AsyncSession) -> PruneOutcome:
    """Delete rows whose ``bucket_start`` is older than :data:`RETENTION_DAYS`
    days; count what is kept. The caller commits."""
    present = (await db.execute(_TABLE_PRESENT_SQL, {"table": TABLE})).scalar_one()
    if not present:
        return PruneOutcome(table_present=False, deleted=0, kept=0)
    deleted = (await db.execute(_PRUNE_SQL, {"days": RETENTION_DAYS})).rowcount  # type: ignore[attr-defined]
    kept = (await db.execute(_COUNT_SQL)).scalar_one()
    return PruneOutcome(table_present=True, deleted=int(deleted), kept=int(kept))


async def run_client_telemetry_prune(db: AsyncSession) -> dict[str, Any]:
    """Scheduler core for ``client_telemetry_prune``: one pass, one log line.

    The line is ``client_telemetry_prune`` with ``deleted`` and ``kept`` counts
    and nothing else, or, on a database the migration has not reached, a
    warning that says so (never "deleted 0").
    """
    outcome = await prune_expired(db)
    if not outcome.table_present:
        logger.warning(
            "client_telemetry_minute_buckets absent — migration not applied",
            table=TABLE,
        )
    else:
        logger.info(
            "client_telemetry_prune", deleted=outcome.deleted, kept=outcome.kept
        )
    return {
        "table_present": outcome.table_present,
        "deleted": outcome.deleted,
        "kept": outcome.kept,
    }
