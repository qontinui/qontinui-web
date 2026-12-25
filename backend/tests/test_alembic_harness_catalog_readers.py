"""``constraint_state`` reports what the catalog holds, on a live Postgres."""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine

from tests._alembic_harness import (
    ConstraintState,
    admin_url_or_skip,
    constraint_state,
    ephemeral_database,
)

_DDL = """
CREATE SCHEMA coord;
CREATE SCHEMA agent;
CREATE TABLE coord.parent (id int CONSTRAINT parent_pkey PRIMARY KEY);
CREATE TABLE coord.child (
    a int,
    b int,
    parent_id int CONSTRAINT child_parent_fk
        REFERENCES coord.parent (id) ON DELETE CASCADE,
    CONSTRAINT child_b_a_key UNIQUE (b, a)
);
ALTER TABLE coord.child
    ADD CONSTRAINT child_a_positive CHECK (a > 0) NOT VALID;
CREATE TABLE agent.child (a int, CONSTRAINT child_a_positive CHECK (a > 1));
"""


@pytest.fixture(scope="module")
def engine() -> Iterator[Engine]:
    with ephemeral_database(admin_url_or_skip(), "catalog_readers") as (engine, _):
        with engine.begin() as conn:
            conn.execute(text(_DDL))
        yield engine


def test_a_check_added_not_valid(engine: Engine) -> None:
    assert constraint_state(engine, "child", "child_a_positive") == ConstraintState(
        kind="c",
        validated=False,
        definition="CHECK ((a > 0)) NOT VALID",
        columns=("a",),
        on_delete=None,
    )


def test_a_foreign_key_is_schema_qualified(engine: Engine) -> None:
    # A role whose path includes coord would otherwise see a bare `parent(id)`.
    with engine.begin() as conn:
        conn.execute(
            text(
                "ALTER ROLE CURRENT_USER IN DATABASE "
                f'"{engine.url.database}" SET search_path = coord, public'
            )
        )
    engine.dispose()
    assert constraint_state(engine, "child", "child_parent_fk") == ConstraintState(
        kind="f",
        validated=True,
        definition="FOREIGN KEY (parent_id) REFERENCES coord.parent(id) "
        "ON DELETE CASCADE",
        columns=("parent_id",),
        on_delete="c",
    )


def test_columns_come_in_key_order(engine: Engine) -> None:
    state = constraint_state(engine, "child", "child_b_a_key")
    assert state is not None
    assert (state.kind, state.columns) == ("u", ("b", "a"))


def test_the_lookup_is_scoped_to_the_table(engine: Engine) -> None:
    other = constraint_state(engine, "child", "child_a_positive", schema="agent")
    assert other is not None
    assert other.definition == "CHECK ((a > 1))"
    assert constraint_state(engine, "parent", "child_a_positive") is None


def test_an_absent_table_or_constraint_is_none(engine: Engine) -> None:
    assert constraint_state(engine, "no_such_table", "child_a_positive") is None
    assert constraint_state(engine, "child", "no_such_constraint") is None
