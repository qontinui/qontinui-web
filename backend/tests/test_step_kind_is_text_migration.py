"""The kind of a step is stored as text, and the way back keeps what it can.

``action_execution_type`` had 15 names, three of which the API does not know, and
lacked most of the names that it does. The rows here are written past the API, one
for each name, at the revision before the change.
"""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine

from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    column_info,
    ephemeral_database,
    run_alembic,
    scalar,
)

BEFORE = "project_proposals_01"
REVISION = "step_kind_text_01"

#: The stored names that the API has no kind for.
NO_API_KIND = {"hover", "assert_state", "assert_element"}


@pytest.fixture(scope="module")
def migrated() -> Iterator[tuple[Engine, str]]:
    """A throwaway database at the revision before the change."""
    admin_url = admin_url_or_skip(fail_in_ci=True)
    with ephemeral_database(admin_url, "step_kind") as (engine, url):
        run_alembic(backend_root(), url, "upgrade", BEFORE)
        yield engine, url


def store(engine: Engine, kinds: list[str], cast: str) -> None:
    """Store one step for each kind. Its name is the kind it was stored as."""
    with engine.begin() as conn:
        # The run and the project of the steps play no part here.
        conn.execute(text("SET LOCAL session_replication_role = replica"))
        for number, kind in enumerate(kinds):
            conn.execute(
                text(
                    "INSERT INTO project.action_executions"
                    " (id, run_id, sequence_number, action_type, action_name,"
                    "  status, started_at)"
                    " VALUES (gen_random_uuid(), gen_random_uuid(), :number,"
                    f" CAST(:kind AS {cast}), :kind, 'success', now())"
                ),
                {"number": number, "kind": kind},
            )


def stored(engine: Engine) -> dict[str, str]:
    """What each step is stored as, by the kind it was stored as at first."""
    with engine.connect() as conn:
        rows = conn.execute(
            text("SELECT action_name, action_type::text FROM project.action_executions")
        )
        return dict(rows.tuples().all())


def test_the_change_keeps_every_kind_that_the_other_side_knows(
    migrated: tuple[Engine, str],
) -> None:
    engine, url = migrated
    with engine.connect() as conn:
        old = list(
            conn.execute(
                text(
                    "SELECT unnest(enum_range(NULL::public.action_execution_type))::text"
                )
            ).scalars()
        )
    assert set(old) > NO_API_KIND
    store(engine, old, "public.action_execution_type")

    run_alembic(backend_root(), url, "upgrade", REVISION)

    up = {kind: "custom" if kind in NO_API_KIND else kind for kind in old}
    assert stored(engine) == up
    column = column_info(engine, "action_executions", "action_type", schema="project")
    assert column == ("character varying", "NO", None)
    assert (
        scalar(engine, "SELECT to_regtype('public.action_execution_type') IS NOT NULL")
        is True
    )

    store(engine, ["shell", "transition"], "varchar")
    run_alembic(backend_root(), url, "downgrade", BEFORE)

    assert stored(engine) == {**up, "shell": "custom", "transition": "custom"}
    assert (
        scalar(
            engine,
            "SELECT DISTINCT pg_typeof(action_type)::text"
            " FROM project.action_executions",
        )
        == "action_execution_type"
    )

    run_alembic(backend_root(), url, "upgrade", REVISION)
    assert stored(engine) == {**up, "shell": "custom", "transition": "custom"}
