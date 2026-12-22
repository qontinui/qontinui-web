"""Structural test for ``coord_webhook_intake_tables_01`` (R14 intake Phase 1).

No database needed: pins the three tables, the ``coord.`` qualification of every
DDL object, that each table has a PK, and that ``downgrade()`` drops everything
``upgrade()`` creates.

The parent revision is deliberately NOT pinned as a literal. It moves every time
main gains a migration, and a quoted copy here stops coord re-pointing the
revision mechanically (its re-point refuses on a parent reference it does not
recognise).
"""

from __future__ import annotations

import re
from pathlib import Path

from tests._alembic_harness import declared_parent_revision_id

_VERSIONS = Path(__file__).resolve().parents[1] / "alembic" / "versions"
_REVISION = "coord_webhook_intake_tables_01"
_SOURCE = (_VERSIONS / "coord_webhook_intake_tables_01_create.py").read_text(
    encoding="utf-8"
)
_CODE = _SOURCE[_SOURCE.index("def upgrade()") :]
_UPGRADE, _DOWNGRADE = _CODE.split("def downgrade()")

_TABLES = {
    "coord.webhook_deliveries",
    "coord.ci_job_queue_waits",
    "coord.stream_consumer_dedup",
}


def test_parent_exists_and_header_agrees() -> None:
    parent = declared_parent_revision_id(_SOURCE, _REVISION)
    assert f'revision: str = "{_REVISION}"' in _SOURCE
    assert f"\nRevises: {parent}\n" in _SOURCE
    assert any(
        re.search(
            rf"""^revision\b[^=\n]*=\s*["']{re.escape(parent)}["']""",
            path.read_text(encoding="utf-8"),
            re.MULTILINE,
        )
        for path in _VERSIONS.glob("*.py")
    ), f"parent {parent} is not a revision in {_VERSIONS}"


def test_upgrade_creates_exactly_the_three_tables_each_with_a_pk() -> None:
    creates = re.findall(
        r"CREATE TABLE IF NOT EXISTS (\S+) \((.*?)\n        \)\n", _UPGRADE, re.DOTALL
    )
    assert {name for name, _ in creates} == _TABLES
    assert _UPGRADE.count("CREATE TABLE") == len(_TABLES)
    for name, body in creates:
        assert "PRIMARY KEY (" in body, name


def test_every_index_is_on_a_coord_table_and_is_dropped() -> None:
    created = re.findall(
        r"CREATE (?:UNIQUE )?INDEX IF NOT EXISTS (\w+)\s+ON (\S+) \(", _UPGRADE
    )
    assert len(created) == len(re.findall(r"CREATE (?:UNIQUE )?INDEX", _UPGRADE))
    assert {table for _, table in created} == _TABLES
    dropped = re.findall(r"DROP INDEX IF EXISTS (\S+)\"", _DOWNGRADE)
    assert sorted(dropped) == sorted(f"coord.{index}" for index, _ in created)


def test_downgrade_drops_every_table() -> None:
    dropped = re.findall(r"DROP TABLE IF EXISTS (\S+)\"", _DOWNGRADE)
    assert sorted(dropped) == sorted(_TABLES)


def test_every_comment_targets_a_created_coord_table() -> None:
    tables = re.findall(r"COMMENT ON TABLE (\S+) IS", _UPGRADE)
    columns = re.findall(r"COMMENT ON COLUMN (\S+)\.\w+ IS", _UPGRADE)
    assert len(tables) + len(columns) == _UPGRADE.count("COMMENT ON")
    assert sorted(tables) == sorted(_TABLES)
    assert set(columns) <= _TABLES
