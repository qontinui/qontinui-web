"""Pins the ``_alembic_harness`` readers that list everything a table carries.

They run on a few small tables built here, not on the alembic chain.
"""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine

from tests._alembic_harness import (
    ConstraintState,
    admin_url_or_skip,
    column_info,
    constraint_state,
    ephemeral_database,
    index_definition,
    primary_key,
    table_columns,
    table_constraints,
    table_indexes,
)

_DDL = """
CREATE SCHEMA s;
CREATE TABLE s.parent (
    b int NOT NULL, a int NOT NULL, note text DEFAULT 'x',
    CONSTRAINT parent_pk PRIMARY KEY (b, a)
);
CREATE TABLE s.child (
    id int CONSTRAINT child_pk PRIMARY KEY,
    pb int, pa int, span int4range,
    CONSTRAINT shared CHECK (id > 0),
    CONSTRAINT child_fk FOREIGN KEY (pb, pa) REFERENCES s.parent (b, a)
        ON DELETE CASCADE,
    CONSTRAINT child_uq UNIQUE (pa, pb),
    CONSTRAINT child_ex EXCLUDE USING gist (span WITH &&)
);
ALTER TABLE s.parent ADD CONSTRAINT shared CHECK (a > 1) NOT VALID;
CREATE INDEX child_partial ON s.child (pa DESC) WHERE pb IS NULL;
CREATE SCHEMA other;
CREATE TABLE other.child (id text CONSTRAINT shared UNIQUE);
CREATE TABLE s.bare (x int);
"""


@pytest.fixture(scope="module")
def engine() -> Iterator[Engine]:
    with ephemeral_database(admin_url_or_skip(), "harness_readers") as (engine, _):
        with engine.begin() as conn:
            conn.execute(text(_DDL))
        yield engine


def test_table_constraints_reads_each_kind(engine: Engine) -> None:
    assert table_constraints(engine, "child", "s") == {
        "child_pk": ConstraintState("p", True, "PRIMARY KEY (id)", ("id",), None),
        "child_uq": ConstraintState("u", True, "UNIQUE (pa, pb)", ("pa", "pb"), None),
        "child_ex": ConstraintState(
            "x", True, "EXCLUDE USING gist (span WITH &&)", ("span",), None
        ),
        "shared": ConstraintState("c", True, "CHECK ((id > 0))", ("id",), None),
        "child_fk": ConstraintState(
            "f",
            True,
            "FOREIGN KEY (pb, pa) REFERENCES s.parent(b, a) ON DELETE CASCADE",
            ("pb", "pa"),
            "c",
        ),
    }


def test_a_name_two_tables_share_is_read_from_the_named_table(engine: Engine) -> None:
    of_parent = constraint_state(engine, "parent", "shared", "s")
    assert of_parent == table_constraints(engine, "parent", "s")["shared"]
    assert of_parent == ConstraintState(
        "c", False, "CHECK ((a > 1)) NOT VALID", ("a",), None
    )
    of_other = constraint_state(engine, "child", "shared", "other")
    assert of_other is not None and of_other.kind == "u"


def test_primary_key_is_the_whole_definition(engine: Engine) -> None:
    assert primary_key(engine, "parent", "s") == "PRIMARY KEY (b, a)"
    assert primary_key(engine, "child", "other") is None


def test_table_indexes_reads_every_index_of_the_one_table(engine: Engine) -> None:
    found = table_indexes(engine, "child", "s")
    assert set(found) == {"child_pk", "child_uq", "child_ex", "child_partial"}
    assert found["child_partial"] == (
        "CREATE INDEX child_partial ON s.child USING btree (pa DESC) WHERE (pb IS NULL)"
    )
    assert found["child_partial"] == index_definition(engine, "child_partial", "s")
    assert set(table_indexes(engine, "child", "other")) == {"shared"}


def test_table_columns_agrees_with_column_info(engine: Engine) -> None:
    found = table_columns(engine, "parent", "s")
    assert list(found) == ["b", "a", "note"]
    assert found == {c: column_info(engine, "parent", c, "s") for c in found}
    assert found["a"] == ("integer", "NO", None)
    assert found["note"] == ("text", "YES", "'x'::text")
    assert list(table_columns(engine, "child", "other")) == ["id"]


def test_a_table_with_nothing_to_list(engine: Engine) -> None:
    assert table_constraints(engine, "bare", "s") == {}
    assert primary_key(engine, "bare", "s") is None
    assert table_indexes(engine, "bare", "s") == {}
    assert table_columns(engine, "bare", "s")


def test_an_absent_table_is_an_error_for_constraints(engine: Engine) -> None:
    """Otherwise "carries no such constraint" passes on a misspelled table."""
    for read in (table_constraints, primary_key):
        with pytest.raises(LookupError, match="no table s.absent"):
            read(engine, "absent", "s")
    assert table_indexes(engine, "absent", "s") == {}
    assert table_columns(engine, "absent", "s") == {}
