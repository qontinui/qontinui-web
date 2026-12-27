"""Where the SQLAlchemy models and the migrated schema disagree.

``conftest.py``'s ``test_engine`` builds the test schema from the models
(``Base.metadata.create_all``), so a model that describes a table the alembic
chain never builds passes every test written against it. [`model_schema_diff`]
compares ``Base.metadata`` with a database the chain DID build.

``compare_metadata`` is alembic's comparator without the revision writer; ``alembic
revision --autogenerate`` stays prohibited (see ``alembic/env.py``). It decides which
tables, columns, constraints and indexes exist on one side only. Column types,
nullability, generated expressions and index definitions are compared here instead:
alembic compares some as text and skips others, a generated column's nullability
among them. Types, expressions and indexes are built from the model inside a
savepoint, to read back how Postgres renders both sides. The database is left as it
was found.

Compared, for every table a model declares outside the Atlas-owned schemas: missing and
extra columns, column types with their length, precision and dimension, enum labels,
generated columns, nullability, primary-key columns, indexes, unique constraints and
foreign keys.

Not compared:

- tables the migrations build and no model declares
- server defaults, identity options, comments and collations
- CHECK and exclusion constraints
- a unique constraint's column order, ``INCLUDE`` columns and deferrability, a second
  one on the same columns, and, where the model gives no name, its name and
  ``NULLS NOT DISTINCT``
- a foreign key's name, ``MATCH`` and ``NOT VALID``, and a second one on the same columns
- a primary key's name, deferrability and ``INCLUDE`` columns
- triggers, partitioning, storage, and row-level security
- what a domain is defined as, and whether an index is valid
- the order of columns, of enum labels and of primary-key columns

The database is a FRESH build of the chain. Production can differ from it for a
revision whose effect depended on which batch it was applied in (the
``search_path`` note in ``alembic/env.py``).
"""

from __future__ import annotations

import re
from collections.abc import Collection, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any

from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import (
    ARRAY,
    Column,
    Enum,
    ForeignKeyConstraint,
    Index,
    MetaData,
    Table,
    UniqueConstraint,
    inspect,
    text,
)
from sqlalchemy.engine import Connection
from sqlalchemy.exc import DBAPIError
from sqlalchemy.schema import CreateColumn, CreateIndex
from sqlalchemy.types import TypeDecorator

# Mirrors ``ATLAS_OWNED_SCHEMAS`` in ``alembic/env.py``, which cannot be imported:
# loading that module runs migrations. ``test_models_match_migrations.py`` asserts
# the two agree.
ATLAS_OWNED_SCHEMAS = frozenset({"atlas_managed", "orchestration"})

_INDEX_DEFINITION = re.compile(r"CREATE (UNIQUE )?INDEX .+? ON .+? USING (.+)", re.S)


@dataclass(frozen=True)
class SchemaDiff:
    """``compared`` holds the table keys examined; ``differences`` maps each table
    that differs to its sorted differences."""

    compared: frozenset[str]
    differences: dict[str, list[str]]


@dataclass(frozen=True)
class _MigratedColumn:
    type: str
    enum_labels: frozenset[str] | None
    generated: str | None
    nullable: bool
    required: bool  # NOT NULL, and Postgres supplies no value


@dataclass(frozen=True)
class _MigratedIndex:
    definition: str
    backs_a_constraint: bool


def tables_to_compare(metadata: MetaData) -> frozenset[str]:
    """The keys of every table in ``metadata`` that alembic owns."""
    return frozenset(
        key
        for key, table in metadata.tables.items()
        if table.schema not in ATLAS_OWNED_SCHEMAS
    )


def model_schema_diff(
    connection: Connection,
    metadata: MetaData,
    owned_elsewhere: Collection[str] = (),
) -> SchemaDiff:
    """Compare ``metadata`` with the schema ``connection`` sees.

    ``owned_elsewhere`` holds the keys of tables another repository owns. A column there
    that no model maps is not reported unless an insert must supply it: an insert through
    the model would fail. A foreign key with no mapped column is not reported.
    """
    wanted = tables_to_compare(metadata)
    compared: set[str] = set()

    def include_object(
        obj: Any, _name: str | None, type_: str, reflected: bool, _compare_to: Any
    ) -> bool:
        if type_ == "index":
            return False  # compared by _index_differences
        key = obj.key if type_ == "table" else obj.table.key
        if key not in wanted:
            return False
        if type_ == "table" and not reflected:
            compared.add(key)
        return True

    context = MigrationContext.configure(
        connection,
        opts={
            "include_schemas": True,
            "include_object": include_object,
            "compare_type": False,  # compared by _column_differences
            "compare_server_default": False,
        },
    )
    found: dict[str, set[str]] = {}
    for operation in _flatten(compare_metadata(context, metadata)):
        described = _describe(operation)
        if described is not None:
            table_key, difference = described
            if operation[0] == "remove_fk" and table_key in owned_elsewhere:
                mapped = metadata.tables[table_key].columns
                if all(name not in mapped for name in operation[1].column_keys):
                    continue
            found.setdefault(table_key, set()).add(difference)

    inspector = inspect(connection)
    types: dict[str, str] = {}
    for key in sorted(wanted):
        table = metadata.tables[key]
        if table.name not in inspector.get_table_names(schema=table.schema):
            continue  # alembic reports the missing table
        found.setdefault(key, set()).update(
            [
                *_column_differences(connection, table, types, key in owned_elsewhere),
                *_index_differences(connection, table),
                *_primary_key_differences(
                    table,
                    inspector.get_pk_constraint(table.name, schema=table.schema),
                ),
            ]
        )
    return SchemaDiff(
        compared=frozenset(compared),
        differences={key: sorted(found[key]) for key in sorted(found) if found[key]},
    )


def _flatten(operations: list[Any]) -> Iterator[tuple[Any, ...]]:
    """alembic groups one column's ``modify_*`` operations into a nested list."""
    for operation in operations:
        if isinstance(operation, list):
            yield from operation
        else:
            yield operation


def _describe(operation: tuple[Any, ...]) -> tuple[str, str] | None:
    """``(table key, difference)``, or None for what is compared elsewhere or not at all.

    ``add_*`` is alembic's "the model has it, the database does not", and
    ``remove_*`` the reverse. An operation this does not know raises, so an alembic
    upgrade cannot quietly drop a kind of drift.
    """
    kind = operation[0]
    if kind in {
        "add_column",
        "remove_column",
        "modify_nullable",
        "modify_comment",
        "add_table_comment",
        "remove_table_comment",
    }:
        return None
    if kind == "add_table":
        return operation[1].key, "table: no migration creates it as a table"
    if kind in {"add_constraint", "remove_constraint"}:
        constraint: UniqueConstraint = operation[1]
        return constraint.table.key, f"{_unique(constraint)}: {_side(kind)}"
    if kind in {"add_fk", "remove_fk"}:
        foreign_key: ForeignKeyConstraint = operation[1]
        return foreign_key.table.key, f"{_foreign_key(foreign_key)}: {_side(kind)}"
    raise AssertionError(f"unhandled alembic operation {kind!r}: {operation!r}")


def _column_differences(
    connection: Connection,
    table: Table,
    types: dict[str, str],
    owned_elsewhere: bool,
) -> Iterator[str]:
    """Columns on one side only, and shared columns of another type or expression.

    ``types`` caches Postgres's name for each type the models declare.
    """
    migrated = _migrated_columns(connection, table)
    for name in migrated.keys() - {column.name for column in table.columns}:
        if migrated[name].required or not owned_elsewhere:
            yield f"column {name} {migrated[name].type}: only in the migrations"
    for column in table.columns:
        declared = column.type.compile(dialect=connection.dialect)
        if declared not in types:
            types[declared] = _postgres_type(connection, declared)
        in_model = types[declared]
        in_database = migrated.get(column.name)
        if in_database is None:
            yield f"column {column.name} {in_model}: only in the model"
            continue
        if in_database.type != in_model:
            yield (
                f"column {column.name}: type is {in_database.type} in the migrations, "
                f"{in_model} in the model"
            )
        if in_database.nullable != column.nullable:
            yield (
                f"column {column.name}: {_nullable(in_database.nullable)} in the "
                f"migrations, {_nullable(bool(column.nullable))} in the model"
            )
        labels = _enum_labels(connection, column)
        if labels is not None and in_database.enum_labels is not None:
            for label in in_database.enum_labels - labels:
                yield (
                    f"column {column.name}: enum label {label!r}: "
                    "only in the migrations"
                )
            for label in labels - in_database.enum_labels:
                yield f"column {column.name}: enum label {label!r}: only in the model"
        generated = _generated_by_the_model(connection, table, column)
        if in_database.generated != generated:
            yield (
                f"column {column.name}: {_generated(in_database.generated)} in the "
                f"migrations, {_generated(generated)} in the model"
            )


def _migrated_columns(
    connection: Connection, table: Table
) -> dict[str, _MigratedColumn]:
    rows = connection.execute(
        text(
            """
            SELECT a.attname AS name,
                   format_type(a.atttypid, a.atttypmod) AS type,
                   (SELECT array_agg(e.enumlabel::text)
                      FROM pg_enum e
                     WHERE e.enumtypid IN (t.oid, t.typelem)) AS labels,
                   CASE WHEN a.attgenerated <> ''
                        THEN pg_get_expr(d.adbin, d.adrelid) END AS generated,
                   NOT a.attnotnull AS nullable,
                   a.attnotnull AND NOT a.atthasdef AND a.attidentity = ''
                       AS required
              FROM pg_attribute a
              JOIN pg_type t ON t.oid = a.atttypid
              LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
             WHERE a.attrelid = CAST(:table AS regclass)
               AND a.attnum > 0 AND NOT a.attisdropped
            """
        ),
        {"table": _quoted(connection, table)},
    )
    return {
        row.name: _MigratedColumn(
            type=row.type,
            enum_labels=None if row.labels is None else frozenset(row.labels),
            generated=row.generated,
            nullable=row.nullable,
            required=row.required,
        )
        for row in rows
    }


def _postgres_type(connection: Connection, declared: str) -> str:
    """How Postgres names the type a model declares: ``VARCHAR(5)`` is
    ``character varying(5)``."""
    try:
        with _rolled_back(connection):
            connection.execute(text(f"CREATE TEMP TABLE model_type (c {declared})"))
            return str(
                connection.execute(
                    text(
                        "SELECT format_type(atttypid, atttypmod) FROM pg_attribute "
                        "WHERE attrelid = 'model_type'::regclass AND attnum = 1"
                    )
                ).scalar_one()
            )
    except DBAPIError:
        return f"{declared} (a type the migrations do not create)"


def _enum_labels(connection: Connection, column: Column[Any]) -> frozenset[str] | None:
    """The labels of the enum a column holds, directly or as an array's elements."""
    type_: Any = column.type.dialect_impl(connection.dialect)
    while isinstance(type_, TypeDecorator | ARRAY):
        inner = type_.item_type if isinstance(type_, ARRAY) else type_.impl_instance
        type_ = inner.dialect_impl(connection.dialect)
    return frozenset(type_.enums) if isinstance(type_, Enum) else None


def _generated_by_the_model(
    connection: Connection, table: Table, column: Column[Any]
) -> str | None:
    """Postgres's rendering of the model's ``Computed`` expression, if it has one."""
    if column.computed is None:
        return None
    name = _quoted(connection, table)
    definition = CreateColumn(column).compile(dialect=connection.dialect)
    try:
        with _rolled_back(connection):
            connection.exec_driver_sql(
                f"ALTER TABLE {name} DROP COLUMN {_quote(connection, column.name)} "
                "CASCADE"
            )
            connection.exec_driver_sql(f"ALTER TABLE {name} ADD COLUMN {definition}")
            return _migrated_columns(connection, table)[column.name].generated
    except DBAPIError as error:
        return f"an expression the migrated table rejects ({_reason(error)})"


def _index_differences(connection: Connection, table: Table) -> Iterator[str]:
    """Compare indexes by name, then by Postgres's own rendering of each."""
    migrated = _migrated_indexes(connection, table)
    in_model = {_index_name(connection, index): index for index in table.indexes}
    for name, index in migrated.items():
        if name not in in_model and not index.backs_a_constraint:
            yield f"{_index(name, index.definition)}: only in the migrations"
    for name, model_index in in_model.items():
        try:
            definition = _definition_from_the_model(
                connection, table, name, model_index, replace=name in migrated
            )
        except DBAPIError as error:
            columns = ", ".join(
                expression.name if isinstance(expression, Column) else str(expression)
                for expression in model_index.expressions
            )
            yield (
                f"index {name} ({columns}): the migrated table rejects the model's "
                f"definition ({_reason(error)})"
            )
            if name in migrated and not migrated[name].backs_a_constraint:
                yield f"{_index(name, migrated[name].definition)}: only in the migrations"
            continue
        if name not in migrated or migrated[name].backs_a_constraint:
            yield f"{_index(name, definition)}: only in the model"
        elif definition != migrated[name].definition:
            yield (
                f"index {name}: {_index_body(migrated[name].definition)} in the "
                f"migrations, {_index_body(definition)} in the model"
            )


def _migrated_indexes(
    connection: Connection, table: Table
) -> dict[str, _MigratedIndex]:
    rows = connection.execute(
        text(
            """
            SELECT c.relname AS name, pg_get_indexdef(i.indexrelid) AS definition,
                   EXISTS (SELECT FROM pg_constraint k
                            WHERE k.conindid = i.indexrelid
                              AND k.contype IN ('p', 'u', 'x')) AS backs_a_constraint
              FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
             WHERE i.indrelid = CAST(:table AS regclass)
            """
        ),
        {"table": _quoted(connection, table)},
    )
    return {
        row.name: _MigratedIndex(row.definition, row.backs_a_constraint) for row in rows
    }


def _definition_from_the_model(
    connection: Connection, table: Table, name: str, index: Index, *, replace: bool
) -> str:
    """Build the model's index beside the migrated one and read it back.

    Postgres raises when the migrated table cannot carry it (a column is missing, say).
    """
    schema = table.schema or connection.dialect.default_schema_name
    # CONCURRENTLY says how to build an index, not what it is, and cannot run here.
    create = str(CreateIndex(index).compile(dialect=connection.dialect)).replace(
        "INDEX CONCURRENTLY ", "INDEX ", 1
    )
    with _rolled_back(connection):
        if replace:
            connection.exec_driver_sql(
                f"ALTER INDEX {_quote(connection, schema)}.{_quote(connection, name)} "
                "RENAME TO migrated_index"
            )
        connection.exec_driver_sql(create)
        return _migrated_indexes(connection, table)[name].definition


def _index_name(connection: Connection, index: Index) -> str:
    """The name Postgres stores: SQLAlchemy shortens a generated one to 63 characters."""
    return connection.dialect.identifier_preparer.format_index(index).strip('"')


def _index(name: str, definition: str) -> str:
    return f"index {name} {_index_body(definition)}"


def _index_body(definition: str) -> str:
    """``unique btree (a) WHERE (a > 1)``: a ``CREATE INDEX`` without its names."""
    match = _INDEX_DEFINITION.fullmatch(definition)
    assert match is not None, definition
    return f"{'unique ' if match[1] else ''}{match[2]}"


def _primary_key_differences(table: Table, migrated: Any) -> Iterator[str]:
    """``compare_metadata`` does not look at primary keys."""
    in_database = sorted(migrated["constrained_columns"])
    in_model = sorted(column.name for column in table.primary_key.columns)
    if in_database != in_model:
        yield (
            f"primary key: ({', '.join(in_database)}) in the migrations, "
            f"({', '.join(in_model)}) in the model"
        )


@contextmanager
def _rolled_back(connection: Connection) -> Iterator[None]:
    savepoint = connection.begin_nested()
    try:
        yield
    finally:
        savepoint.rollback()


def _quoted(connection: Connection, table: Table) -> str:
    return connection.dialect.identifier_preparer.format_table(table)


def _quote(connection: Connection, name: str | None) -> str:
    assert name is not None
    return connection.dialect.identifier_preparer.quote(name)


def _reason(error: DBAPIError) -> str:
    return str(error.orig).splitlines()[0]


def _side(kind: str) -> str:
    return "only in the model" if kind.startswith("add_") else "only in the migrations"


def _generated(expression: str | None) -> str:
    return "not generated" if expression is None else f"generated as {expression}"


def _nullable(nullable: bool) -> str:
    return "NULL" if nullable else "NOT NULL"


def _unique(constraint: UniqueConstraint) -> str:
    columns = ", ".join(column.name for column in constraint.columns)
    name = f"{constraint.name} " if constraint.name else ""
    nulls_not_distinct = constraint.dialect_options["postgresql"]["nulls_not_distinct"]
    nulls = " NULLS NOT DISTINCT" if nulls_not_distinct else ""
    return f"unique {name}({columns}){nulls}"


def _foreign_key(constraint: ForeignKeyConstraint) -> str:
    columns = ", ".join(constraint.column_keys)
    targets = ", ".join(element.target_fullname for element in constraint.elements)
    on_delete = f" ON DELETE {constraint.ondelete}" if constraint.ondelete else ""
    on_update = f" ON UPDATE {constraint.onupdate}" if constraint.onupdate else ""
    deferrable = " DEFERRABLE" if constraint.deferrable else ""
    initially = f" INITIALLY {constraint.initially}" if constraint.initially else ""
    return (
        f"foreign key ({columns}) -> {targets}"
        f"{on_delete}{on_update}{deferrable}{initially}"
    )
