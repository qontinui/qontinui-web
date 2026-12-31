"""Every SQLAlchemy model describes the table the alembic chain builds.

Tests that use conftest's ``test_engine`` run on ``Base.metadata.create_all``, so they
cannot see a model that disagrees with its migrations: ``project.phase_results`` had a UUID
``id`` in the model and a ``bigint`` one in the database, and nine tests passed
(plan ``2026-12-12-web-backend-tests-compare-every-model-with-the-migrated-schema``).

``models_match_migrations_baseline.json`` lists the drift that existed when this
test was added. It is a debt list, not a config file: fix the model or add a
migration, and delete the lines that no longer apply. A new difference passes only
if a line is added to that file, so review an added line as new debt.
"""

from __future__ import annotations

import ast
import importlib.util
import json
import os
import re
import sys
import warnings
from collections.abc import Iterator
from pathlib import Path

import pytest
from sqlalchemy import (
    ARRAY,
    Column,
    Computed,
    Enum,
    ForeignKey,
    Index,
    Integer,
    MetaData,
    Numeric,
    String,
    Table,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.types import TypeDecorator

from tests._alembic_harness import (
    admin_database_url,
    admin_url_or_skip,
    backend_root,
    ephemeral_database,
    run_alembic,
)
from tests._model_schema_diff import (
    ATLAS_OWNED_SCHEMAS,
    model_schema_diff,
    tables_to_compare,
)

_BASELINE = Path(__file__).with_name("models_match_migrations_baseline.json")
_CLOUD_CONTROL = "qontinui_cloud_control"
# These models live in qontinui-cloud-control, which CI clones at its current main.
# A change there reaches this suite without a change here, so land a cloud.* change as:
# the migration here, with the baseline lines it adds; the model there; then delete the
# lines, which only warn in the meantime.
_OTHER_REPO_SCHEMA = "cloud"
# Tables another repository writes. Web maps the columns it uses, so a column only the
# migrations have is not drift there. Review an added table: its owner must be the one
# that uses what web does not map.
_OWNED_ELSEWHERE = {
    "coord.devices": "qontinui-coord",
    "project.unified_workflows": "qontinui-runner",
}
# Differences a model has on purpose.
_ACCEPTED = {
    # Only coord sets it. Nullable, with ``FetchedValue``, makes an insert omit it.
    (
        "coord.devices",
        "column tenant_id: NOT NULL in the migrations, NULL in the model",
    ),
    # Web has no model of coord.tenants.
    (
        "coord.devices",
        "foreign key (tenant_id) -> coord.tenants.tenant_id ON DELETE RESTRICT: only "
        "in the migrations",
    ),
    # Nothing reads or writes these since semantic search was removed (#2838). The
    # model stops mapping them first, so the deployed code never selects a column
    # that is gone. The migration that drops them deletes these entries.
    *(
        (table, f"column {column} vector(384): only in the migrations")
        for table, column in (
            ("project.domain_knowledge", "content_embedding"),
            ("project.execution_issues", "description_embedding"),
            ("project.execution_issues", "resolution_embedding"),
            ("project.execution_issues", "title_embedding"),
        )
    ),
    # Nothing reads or writes it: Cognito verifies addresses. The migration that
    # drops it, Phase 10 of plan
    # 2026-12-07-residual-defects-found-while-authoring-the-in-house-follow-ups,
    # deletes this entry.
    (
        "auth.users",
        "column email_verification_token character varying: only in the migrations",
    ),
}
_DECLARES_A_TABLE = re.compile(
    r"^\s+(def )?__table(name)?__\s*[:=(]|^\w.*=\s*(\w+\.)?Table\(", re.MULTILINE
)


def _require_postgres_and_every_model() -> None:
    """Skip on a dev box that lacks a prerequisite; fail in CI.

    A skip in CI would read green while comparing nothing.
    """
    admin_url_or_skip(fail_in_ci=True)
    if importlib.util.find_spec(_CLOUD_CONTROL) is None:
        reason = "needs qontinui-cloud-control, which registers the cloud.* models"
        if os.environ.get("CI") == "true":
            pytest.fail(reason)
        pytest.skip(reason)


def _model_modules() -> Iterator[str]:
    """The dotted name of every module, here or in cloud-control, that declares a table."""
    cloud_control = importlib.util.find_spec(_CLOUD_CONTROL)
    assert cloud_control is not None and cloud_control.submodule_search_locations
    packages = {
        "app": backend_root() / "app",
        _CLOUD_CONTROL: Path(next(iter(cloud_control.submodule_search_locations))),
    }
    for package, root in packages.items():
        for path in sorted(root.rglob("*.py")):
            if not _DECLARES_A_TABLE.search(path.read_text(encoding="utf-8")):
                continue
            parts = path.relative_to(root).with_suffix("").parts
            if parts[-1] == "__init__":
                parts = parts[:-1]
            yield ".".join((package, *parts))


def _unregistered_models(metadata: MetaData) -> list[str]:
    """Models the comparison cannot see: never imported, or on another metadata."""
    missing = []
    for name in _model_modules():
        module = sys.modules.get(name)
        if module is None:
            missing.append(f"{name} (never imported)")
            continue
        missing += [
            f"{name}.{model.__name__} (on another metadata)"
            for model in vars(module).values()
            if isinstance(model, type)
            and hasattr(model, "__table__")
            and model.__table__.metadata is not metadata
        ]
    return missing


def _entries(differences: dict[str, list[str]]) -> set[tuple[str, str]]:
    return {(table, line) for table, lines in differences.items() for line in lines}


def _render(entries: set[tuple[str, str]]) -> str:
    return "\n".join(f"  {table}: {line}" for table, line in sorted(entries))


def test_every_model_matches_the_migrated_schema() -> None:
    _require_postgres_and_every_model()
    # conftest's autouse `booted_app` has imported `app.main`, so every model the
    # running app has is registered by now.
    from app.db.base import Base

    # Counting the compared tables cannot see a model that was never imported: it
    # is missing from both sides of the count. The source can.
    unregistered = _unregistered_models(Base.metadata)
    assert not unregistered, f"declared but not compared: {unregistered}"

    with ephemeral_database(admin_database_url(), "models_vs_chain") as (
        engine,
        db_url,
    ):
        run_alembic(backend_root(), db_url, "upgrade", "heads")
        with engine.connect() as connection:
            diff = model_schema_diff(connection, Base.metadata, _OWNED_ELSEWHERE)

    assert diff.compared == tables_to_compare(Base.metadata)

    actual = _entries(diff.differences)
    assert actual >= _ACCEPTED, f"no longer differ: {_ACCEPTED - actual}"
    actual -= _ACCEPTED
    baseline = _entries(json.loads(_BASELINE.read_text(encoding="utf-8")))
    new = actual - baseline
    fixed = baseline - actual
    fixed_elsewhere = {
        entry for entry in fixed if entry[0].startswith(f"{_OTHER_REPO_SCHEMA}.")
    }
    if fixed_elsewhere:
        warnings.warn(
            f"Fixed in {_CLOUD_CONTROL}. Delete from {_BASELINE.name}:\n"
            + _render(fixed_elsewhere),
            stacklevel=1,
        )
    fixed -= fixed_elsewhere
    problems = []
    if new:
        problems.append(
            "These models do not match the table the migrations build. Change the "
            "model, or add a migration; do not add them to the baseline (only a "
            f"migration that lands before its {_OTHER_REPO_SCHEMA}.* model in "
            f"{_CLOUD_CONTROL} may):\n" + _render(new)
        )
    if fixed:
        problems.append(
            f"These no longer differ. Delete them from {_BASELINE.name}:\n"
            + _render(fixed)
        )
    assert not problems, "\n\n".join(problems)


def test_atlas_owned_schemas_match_env_py() -> None:
    tree = ast.parse((backend_root() / "alembic" / "env.py").read_text("utf-8"))
    values = [
        node.value
        for node in tree.body
        if isinstance(node, ast.AnnAssign)
        and isinstance(node.target, ast.Name)
        and node.target.id == "ATLAS_OWNED_SCHEMAS"
    ]
    assert len(values) == 1 and isinstance(values[0], ast.Call)
    assert set(ast.literal_eval(values[0].args[0])) == ATLAS_OWNED_SCHEMAS


class _Kind(TypeDecorator[str]):
    impl = Enum("a", "b", name="kind")
    cache_ok = True


class _Wrapped(TypeDecorator[str]):
    impl = _Kind
    cache_ok = True


_SCHEMA_OBJECTS = text(
    """
    SELECT array_agg(d ORDER BY d) FROM (
        SELECT relname::text AS d FROM pg_class
        UNION ALL SELECT pg_get_indexdef(indexrelid) FROM pg_index
        UNION ALL SELECT attrelid::regclass || '.' || attname FROM pg_attribute
    ) AS objects
    """
)


def test_each_kind_of_drift_is_reported() -> None:
    """The baseline test proves nothing about a kind of drift the comparator misses."""
    _require_postgres_and_every_model()
    metadata = MetaData()
    Table(
        "parent",
        metadata,
        Column("id", Integer, primary_key=True, autoincrement=False),
        Column("other", Integer, nullable=False),
    )
    long_name = "a_column_whose_generated_index_name_is_longer_than_postgres_keeps"
    Table(
        "child",
        metadata,
        Column("id", Integer, primary_key=True, autoincrement=False),
        Column("parent_id", ForeignKey("parent.id")),
        Column("wanted", Text),
        Column("kind", _Wrapped),
        Column("kinds", ARRAY(Enum("a", "b", name="kind"))),
        Column("name", String),
        Column("price", Numeric),
        Column("spot", String),
        Column("unknown", Enum("a", name="no_such_type")),
        Column("a", Integer, nullable=False),
        Column("b", Text),
        Column("doubled", Integer, Computed("a * 2", persisted=True)),
        Column("tripled", Integer, Computed("a * 3", persisted=True)),
        Column("plain", Integer),
        Column("rest", Integer, Computed("a % 2", persisted=True), nullable=False),
        Column(long_name[:60], Integer, index=True),
        UniqueConstraint("a", "b", name="child_a_b"),
        Index("child_partial", "a", postgresql_where=text("a > 1")),
        Index("child_method", "a"),
        Index("child_same", text("coalesce(b, '')"), postgresql_concurrently=True),
        Index("child_only_in_model", "a", postgresql_where=text("a > 1")),
        Index("child_needs_wanted", "wanted"),
    )
    Table("absent", metadata, Column("id", Integer, primary_key=True))
    Table("a_view", metadata, Column("id", Integer, primary_key=True))

    with ephemeral_database(admin_database_url(), "model_schema_diff") as (engine, _):
        with engine.connect() as connection:
            connection.execute(
                text(
                    f"""
                    CREATE TYPE kind AS ENUM ('a', 'c');
                    CREATE VIEW a_view AS SELECT 1 AS id;
                    CREATE TABLE parent (id int, other int NOT NULL, PRIMARY KEY (id, other));
                    ALTER TABLE parent ADD CONSTRAINT parent_id UNIQUE (id);
                    CREATE TABLE child (
                        id int PRIMARY KEY,
                        parent_id int REFERENCES parent (id) ON UPDATE CASCADE,
                        extra point,
                        extra_parent int REFERENCES parent (id),
                        extra_default int NOT NULL DEFAULT 1,
                        extra_required int NOT NULL,
                        kind kind,
                        kinds kind[],
                        name varchar(10),
                        price numeric(10, 2),
                        spot point,
                        unknown text,
                        a int,
                        b text,
                        doubled int GENERATED ALWAYS AS (a * 2) STORED,
                        tripled int GENERATED ALWAYS AS (a * 4) STORED,
                        plain int GENERATED ALWAYS AS (a) STORED,
                        rest int GENERATED ALWAYS AS (a % 2) STORED,
                        {long_name[:60]} int,
                        CONSTRAINT child_a_b UNIQUE NULLS NOT DISTINCT (a, b)
                    );
                    CREATE INDEX child_partial ON child (a) WHERE a > 2;
                    CREATE INDEX child_method ON child USING hash (a);
                    CREATE INDEX child_same ON child (coalesce(b, ''));
                    CREATE INDEX child_only_in_migrations ON child USING hash (b);
                    CREATE INDEX child_needs_wanted ON child (b);
                    CREATE INDEX ix_child_a_column_whose_generated_index_name_is_longer__22ed
                        ON child USING hash ({long_name[:60]});
                    """
                )
            )
            connection.commit()
            before = connection.execute(_SCHEMA_OBJECTS).scalar()
            diff = model_schema_diff(connection, metadata)
            after = connection.execute(_SCHEMA_OBJECTS).scalar()
            owned = model_schema_diff(connection, metadata, {"child"})

    assert before == after
    assert diff.compared == {"parent", "child", "absent", "a_view"}
    assert diff.differences == {
        "a_view": ["table: no migration creates it as a table"],
        "absent": [
            "table: no migration creates it as a table",
        ],
        "child": [
            "column a: NULL in the migrations, NOT NULL in the model",
            "column extra point: only in the migrations",
            "column extra_default integer: only in the migrations",
            "column extra_parent integer: only in the migrations",
            "column extra_required integer: only in the migrations",
            "column kind: enum label 'b': only in the model",
            "column kind: enum label 'c': only in the migrations",
            "column kinds: enum label 'b': only in the model",
            "column kinds: enum label 'c': only in the migrations",
            "column name: type is character varying(10) in the migrations, character "
            "varying in the model",
            "column plain: generated as a in the migrations, not generated in the "
            "model",
            "column price: type is numeric(10,2) in the migrations, numeric in the "
            "model",
            "column rest: NULL in the migrations, NOT NULL in the model",
            "column spot: type is point in the migrations, character varying in the "
            "model",
            "column tripled: generated as (a * 4) in the migrations, generated as (a "
            "* 3) in the model",
            "column unknown: type is text in the migrations, no_such_type (a type the "
            "migrations do not create) in the model",
            "column wanted text: only in the model",
            "foreign key (extra_parent) -> parent.id: only in the migrations",
            "foreign key (parent_id) -> parent.id ON UPDATE CASCADE: only in the "
            "migrations",
            "foreign key (parent_id) -> parent.id: only in the model",
            "index child_method: hash (a) in the migrations, btree (a) in the model",
            "index child_needs_wanted (wanted): the migrated table rejects the "
            'model\'s definition (column "wanted" does not exist)',
            "index child_needs_wanted btree (b): only in the migrations",
            "index child_only_in_migrations hash (b): only in the migrations",
            "index child_only_in_model btree (a) WHERE (a > 1): only in the model",
            "index child_partial: btree (a) WHERE (a > 2) in the migrations, btree "
            "(a) WHERE (a > 1) in the model",
            "index ix_child_a_column_whose_generated_index_name_is_longer__22ed: hash "
            "(a_column_whose_generated_index_name_is_longer_than_postgres_) in the "
            "migrations, btree "
            "(a_column_whose_generated_index_name_is_longer_than_postgres_) in the "
            "model",
            "unique child_a_b (a, b) NULLS NOT DISTINCT: only in the migrations",
            "unique child_a_b (a, b): only in the model",
        ],
        "parent": [
            "primary key: (id, other) in the migrations, (id) in the model",
            "unique parent_id (id): only in the migrations",
        ],
    }
    assert _entries(diff.differences) - _entries(owned.differences) == {
        ("child", "column extra point: only in the migrations"),
        ("child", "column extra_default integer: only in the migrations"),
        ("child", "column extra_parent integer: only in the migrations"),
        ("child", "foreign key (extra_parent) -> parent.id: only in the migrations"),
    }
    assert _entries(owned.differences) < _entries(diff.differences)
