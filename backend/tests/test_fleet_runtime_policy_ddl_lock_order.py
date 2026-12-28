"""New revisions lock coord.fleet_runtime_policy before its versions table.

coord's write path locks the two policy tables parent first: ``FOR UPDATE`` on
``coord.fleet_runtime_policy``, then the snapshot INSERT into
``coord.fleet_runtime_policy_versions`` (``fleet_policy.rs``
``select_policy_for_update`` then ``insert_version_snapshot_tx``). An
``ALTER TABLE`` or ``DROP TABLE`` takes ACCESS EXCLUSIVE, held until the alembic
transaction commits. A revision that takes that lock on the versions table
first, and then on the parent, takes the two in the opposite order to a
concurrent coord write, and the two can deadlock. capmodel_02
(qontinui-web#2228) set the parent-first order in both directions, and this
test keeps every later revision that names either table on it.

Five revisions that landed before that order was set have a versions-first
``downgrade()``. They are listed in ``_LANDED_VERSIONS_FIRST`` and left as they
shipped: ``Migration Reversal Tested`` (``scripts/ci/mrt_qualify.py``) refuses
an executable edit to a landed revision, a new revision cannot change an old
one's ``downgrade()``, and production never runs ``downgrade()``. Rolling one
back by hand against a live coord can deadlock with a policy write; Postgres
then aborts one side, so stop coord's policy writes first. The list must match
exactly, so it cannot hide a new offender or keep a stale entry.

How it reads a revision: it RUNS each ``upgrade()`` and ``downgrade()``
against a recording ``op``, so SQL that a module-level helper builds (the
``for table in _TABLES: op.execute(_add_columns(table))`` shape in
sess_guard_01 and fleet_res_tel_03) is seen too. An
``op`` method other than ``execute`` that names one of the two tables (e.g.
``op.add_column("fleet_runtime_policy", ...)``) is recorded as a lock on that
table. A revision that cannot be run this way fails the test rather than
being skipped.

Scope: table-lock statements only (``ALTER TABLE``, ``DROP TABLE``,
``LOCK TABLE``, ``TRUNCATE``, and ``CREATE INDEX ... ON``, whose SHARE lock
blocks coord's snapshot INSERT), with or without quoted identifiers. A DELETE
pair that removes the versions rows before the parent rows (cihost_01,
ciorch_01, fleet_policy_egress_01) is deliberate and takes row locks, not table
locks.

Not seen: row locks (an ``UPDATE`` of the parent after an ``ALTER`` of the
versions table), ``CREATE TRIGGER``, a ``REFERENCES`` clause, a name without its
``coord.`` schema, SQL behind a branch on a query result (the recorder returns
None), the order within one ``op`` call that names both tables (read as
parent-first), and an order formed across two revisions that one ``alembic upgrade``
runs in a single transaction.

No database: it never connects, so it cannot be skipped.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest

from tests._alembic_harness import load_revision_module

_VERSIONS_DIR = Path(__file__).resolve().parents[1] / "alembic" / "versions"
_PARENT = "fleet_runtime_policy"
_VERSIONS = "fleet_runtime_policy_versions"

# Landed before the parent-first order was set; see the module docstring. Do not
# add to this list: a new revision can still be written parent-first.
_LANDED_VERSIONS_FIRST = frozenset(
    {
        ("capmodel_01_capacity_model_dial_and_operator_bounds.py", "downgrade"),
        ("fcap_01_fleet_capacity_schema.py", "downgrade"),
        ("fleet_res_tel_02_fleet_runtime_policy_versions.py", "downgrade"),
        ("kernel_gauges_01_kernel_gauges_on_resource_sample.py", "downgrade"),
        ("secrets_broker_01_coord_tables.py", "downgrade"),
    }
)

# A policy table's name. Group 1 is "_versions" for the snapshot table; the
# trailing (?![\w]) stops the parent matching a longer table name. Identifiers
# may be quoted.
_TABLE = r"\"?coord\"?\.\"?fleet_runtime_policy(_versions)?\"?(?![\w])"
# These name a comma-separated list, so the whole statement is scanned.
_LIST_LOCK = re.compile(r"\b(DROP\s+TABLE|TRUNCATE|LOCK)\s+([^;]*)", re.IGNORECASE)
_TABLE_LOCK = re.compile(
    r"\b(?:ALTER\s+TABLE|CREATE\s+(?:UNIQUE\s+)?INDEX\b[^;]*?\bON)\s+"
    r"(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?" + _TABLE,
    re.IGNORECASE,
)


class _RecordingOp:
    """An alembic ``op`` stand-in that records, in call order, every SQL text
    passed to ``execute`` (on ``op`` itself or on ``op.get_bind()``) and every
    other ``op`` call that names a policy table, as the table-lock statement
    that call would issue."""

    def __init__(self) -> None:
        self.statements: list[str] = []

    def execute(self, sql: object, *args: Any, **kwargs: Any) -> None:
        self.statements.append(str(sql))

    def get_bind(self) -> _RecordingOp:
        # A bind's ``execute`` lands in the same ordered record.
        return self

    def __getattr__(self, name: str) -> Any:
        def record(*args: Any, **kwargs: Any) -> None:
            values = [*args, *kwargs.values()]
            verb = "DROP" if name == "drop_table" else "ALTER"
            for table in (_PARENT, _VERSIONS):
                if table in values:
                    self.statements.append(f"{verb} TABLE coord.{table} -- op.{name}")

        return record


def _lock_order(statements: list[str]) -> str:
    """``P`` per table lock on the parent, ``V`` per lock on the versions
    table, in execution order. Dropping the versions table reads ``VP``: it
    drops the foreign key too, which locks the referenced parent second."""
    order = ""
    for sql in statements:
        locks = [
            (match.start(), "V" if match.group(1) else "P")
            for match in _TABLE_LOCK.finditer(sql)
        ]
        for statement in _LIST_LOCK.finditer(sql):
            versions = "VP" if statement.group(1).upper().startswith("DROP") else "V"
            locks += [
                (
                    statement.start(2) + table.start(),
                    versions if table.group(1) else "P",
                )
                for table in re.finditer(_TABLE, statement.group(2), re.IGNORECASE)
            ]
        order += "".join(lock for _, lock in sorted(locks))
    return order


def _policy_revisions() -> list[Path]:
    return sorted(
        path
        for path in _VERSIONS_DIR.glob("*.py")
        if _PARENT in path.read_text(encoding="utf-8")
    )


def _orders(monkeypatch: pytest.MonkeyPatch) -> dict[tuple[str, str], str]:
    """``(revision file, direction) -> lock order`` for every revision naming
    a policy table. A revision that raises under the recording op is reported
    as a failure, never dropped from the result."""
    # tenant_policies_03 refuses an unknown value of this one.
    monkeypatch.delenv("COORD_DEPLOYMENT_PROFILE", raising=False)
    orders: dict[tuple[str, str], str] = {}
    failures: list[str] = []
    for path in _policy_revisions():
        module = load_revision_module(path, f"_lock_order_{path.stem}")
        for direction in ("upgrade", "downgrade"):
            recorder = _RecordingOp()
            monkeypatch.setattr(module, "op", recorder)
            try:
                getattr(module, direction)()
            except Exception as exc:  # noqa: BLE001 - every failure is reported
                failures.append(f"{path.name}:{direction}(): {exc!r}")
                continue
            orders[(path.name, direction)] = _lock_order(recorder.statements)
    assert not failures, (
        "these revisions could not be run against a recording op, so their "
        "lock order is UNKNOWN:\n" + "\n".join(failures)
    )
    return orders


def test_the_scan_reaches_every_revision_that_locks_both_tables(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The detector's reach: the revisions known to lock both tables must read
    as locking both, or a pass below proves nothing. sess_guard_01 and
    fleet_res_tel_03 build their SQL in a helper, which a source scan misses."""
    orders = _orders(monkeypatch)
    both = {key for key, order in orders.items() if {"P", "V"} <= set(order)}
    for revision, directions in (
        (
            "capmodel_01_capacity_model_dial_and_operator_bounds.py",
            ("upgrade", "downgrade"),
        ),
        ("capmodel_02_consumer_list_has_one_dimension.py", ("upgrade", "downgrade")),
        ("fcap_01_fleet_capacity_schema.py", ("upgrade", "downgrade")),
        (
            "kernel_gauges_01_kernel_gauges_on_resource_sample.py",
            ("upgrade", "downgrade"),
        ),
        ("secrets_broker_01_coord_tables.py", ("upgrade", "downgrade")),
        ("sess_guard_01_session_protection_floor_columns.py", ("upgrade", "downgrade")),
        ("fleet_res_tel_03_fleet_policy_control_columns.py", ("upgrade", "downgrade")),
        ("fleet_res_tel_02_fleet_runtime_policy_versions.py", ("downgrade",)),
        (
            "wthr_01_worktree_headroom_mode_cpu_busy_permille.py",
            ("upgrade", "downgrade"),
        ),
    ):
        for direction in directions:
            assert (revision, direction) in both, (
                revision,
                direction,
                orders.get((revision, direction)),
            )


def test_no_new_revision_locks_the_versions_table_before_its_parent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    offenders = {
        key: order
        for key, order in _orders(monkeypatch).items()
        if "P" in order and "V" in order and order.index("V") < order.index("P")
    }
    new = [
        f"{name}:{direction}() locks in order {order}"
        for (name, direction), order in offenders.items()
        if (name, direction) not in _LANDED_VERSIONS_FIRST
    ]
    assert not new, (
        "lock coord.fleet_runtime_policy before coord.fleet_runtime_policy_versions "
        "(coord's write lock order), or a run against a live coord can deadlock:\n"
        + "\n".join(new)
    )
    stale = sorted(_LANDED_VERSIONS_FIRST - offenders.keys())
    assert not stale, f"no longer versions-first, remove from the list: {stale}"


def test_the_order_check_fires_on_a_versions_first_sequence() -> None:
    """The check can fail: each versions-first shape reads V before P."""
    recorder = _RecordingOp()
    recorder.execute("DROP TABLE IF EXISTS coord.fleet_runtime_policy_versions")
    recorder.add_column(_VERSIONS, object())
    recorder.execute(
        "CREATE INDEX IF NOT EXISTS ix ON coord.fleet_runtime_policy_versions (policy_id)"
    )
    recorder.execute('ALTER TABLE "coord"."fleet_runtime_policy" DROP COLUMN x')
    recorder.execute(
        "ALTER TABLE coord.fleet_runtime_policy_versions_old DROP COLUMN x"
    )
    assert _lock_order(recorder.statements) == "VPVVP"
    # A list is read whole; a longer table name in it is not a policy table.
    assert (
        _lock_order(
            [
                "DROP TABLE coord.fleet_runtime_policy_versions_old, "
                "coord.fleet_runtime_policy, coord.fleet_runtime_policy_versions"
            ]
        )
        == "PVP"
    )
    dropper = _RecordingOp()
    dropper.drop_table(_VERSIONS, schema="coord")
    assert _lock_order(dropper.statements) == "VP"
    for verb in ("TRUNCATE", "LOCK TABLE", "LOCK"):
        both = f"{verb} coord.fleet_runtime_policy_versions, coord.fleet_runtime_policy"
        assert _lock_order([both]) == "VP", verb
