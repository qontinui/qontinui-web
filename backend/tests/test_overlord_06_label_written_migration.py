"""Schema + round-trip test for the ``overlord_06_label_written`` revision.

Phase 1 of plan ``2026-11-22-overlord-intervention-label-written-marker`` adds
``coord.overlord_interventions.label_written BOOLEAN NULL`` and the CHECK
``ck_overlord_interventions_label_written_has_source``. The contract:

1. **The column's NAME and TYPE are an interface.** coord's Phase 2 names it in
   its INSERT and its freshness read, so the live walk asserts both.
2. **Nullable with no DEFAULT and no backfill.** NULL means "unknown: written
   by a coord build that predates the marker"; a pre-migration row keeps NULL.
3. **The CHECK refuses ``label_written = true`` with ``label_source`` NULL**
   and admits ``false`` (and NULL) with ``label_source`` NULL; the live walk
   proves both. It is declared INLINE on the ``ADD COLUMN IF NOT EXISTS``, a
   form coord's migration classifier admits, so the whole upgrade re-runs as a
   no-op over the schema it built, including after an ``alembic stamp`` back
   to the parent. A separate ``ADD CONSTRAINT`` fails that re-run on the
   existing name, and ``test_plan_library_13_search_tsv_and_slug_trgm_migration``
   replays every later revision exactly that way.
4. **Every ``op.execute`` is one static literal**, and DROPs live only in
   ``downgrade()``.
5. **Up -> down -> up leaves no residue and keeps pre-existing rows.**
6. **The chain has exactly one head, and this revision is on it.**

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable. A skip proves nothing.
"""

from __future__ import annotations

import ast
import re
import uuid
from pathlib import Path
from types import ModuleType

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import text
from sqlalchemy.engine import Engine, make_url
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_database_url,
    alter_statement,
    backend_root,
    backfill_statements,
    can_connect,
    collapsed,
    column_comment,
    column_info,
    comment_body_from_source,
    declared_parent_revision_id,
    destructive_words_outside_downgrade,
    drop_statements,
    ephemeral_database,
    forbidden_add_clauses,
    load_revision_module,
    recorded_sql,
    run_alembic,
    scalar,
)

# Pinned explicitly rather than "head". `_PARENT_REVISION_ID` MUST equal the
# revision's own `down_revision` — the first test enforces it. If the alembic
# head moves before landing, re-point BOTH together.
_REVISION_ID = "overlord_06_label_written"
_PARENT_REVISION_ID = "coordtouch_03_drop_open_touch_index"
_LOCK_BOUND = "SET LOCAL lock_timeout = '3s'"
_REVISION_FILENAME = "overlord_06_label_written.py"
_PLAN_STEM = "2026-11-22-overlord-intervention-label-written-marker"

_SCHEMA = "coord"
_TABLE = "overlord_interventions"
_COLUMN = "label_written"
_CHECK = "ck_overlord_interventions_label_written_has_source"


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


def _revision_source() -> str:
    return _revision_path().read_text(encoding="utf-8")


def _revision_module() -> ModuleType:
    return load_revision_module(_revision_path(), "_rev_overlord_06")


def _expected_comment() -> str:
    return comment_body_from_source(_revision_source(), f"{_SCHEMA}.{_TABLE}.{_COLUMN}")


# ---------------------------------------------------------------------------
# Source-level guards — no database needed, so they never skip.
# ---------------------------------------------------------------------------


def test_the_pinned_parent_matches_the_revisions_down_revision() -> None:
    module = _revision_module()
    assert module.revision == _REVISION_ID
    assert module.down_revision == _PARENT_REVISION_ID, (
        "the revision was re-pointed onto a new chain head and "
        "`_PARENT_REVISION_ID` was not updated with it"
    )
    assert (
        declared_parent_revision_id(_revision_source(), _REVISION_FILENAME)
        == _PARENT_REVISION_ID
    )
    assert module.branch_labels is None
    assert module.depends_on is None
    source = _revision_source()
    assert re.search(rf"^Revision ID: {re.escape(_REVISION_ID)}$", source, re.M)
    assert re.search(rf"^Revises: {re.escape(_PARENT_REVISION_ID)}$", source, re.M)


def test_the_chain_has_one_head_and_this_revision_is_on_it() -> None:
    config = Config(str(backend_root() / "alembic.ini"))
    config.set_main_option("script_location", str(backend_root() / "alembic"))
    script = ScriptDirectory.from_config(config)
    heads = script.get_heads()
    assert len(heads) == 1, f"alembic has {len(heads)} heads: {sorted(heads)}"
    walked = [rev.revision for rev in script.walk_revisions("base", heads[0])]
    assert _REVISION_ID in walked, (
        f"{_REVISION_ID} is not an ancestor of the single head {heads[0]}"
    )
    revision = script.get_revision(_REVISION_ID)
    assert revision is not None
    assert revision.down_revision == _PARENT_REVISION_ID


def test_no_file_of_this_change_is_named_after_a_security_glob() -> None:
    """No file of this change is named after one of the four word globs in the
    security-surface list coord applies: ``DEFAULT_SECURITY_GLOBS`` in
    qontinui-coord ``crates/coord/src/pr_merge/expedite/predicate/security.rs``,
    which coord's consumers pass as of ``ee172cc05`` (its fifth glob names one
    Rust file). Each is read as a substring, which is stricter than the glob.
    A glob added only to the served ``security-and-autonomy``
    ``security-surface-globs`` clause is outside what this pins."""
    for name in (_REVISION_FILENAME, Path(__file__).name):
        lowered = name.lower()
        for glob_word in ("token", "jwt", "auth", "credential"):
            assert glob_word not in lowered, name


def test_the_revision_names_what_coord_reads_from_its_constants() -> None:
    module = _revision_module()
    assert tuple(module._ADDED_COLUMN) == (_TABLE, _COLUMN, "BOOLEAN")
    assert module._CHECK_NAME == _CHECK


def _recorded_sql(monkeypatch: pytest.MonkeyPatch, step: str) -> list[str]:
    return recorded_sql(_revision_module(), step, monkeypatch)


def test_upgrade_emits_the_column_comment_and_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    module = _revision_module()
    table, column, sql_type = module._ADDED_COLUMN
    statements = [collapsed(s) for s in _recorded_sql(monkeypatch, "upgrade")]
    assert statements[0] == _LOCK_BOUND, statements
    # Names-as-data: the constants and the static SQL agree. The guard is
    # pinned too: coord's migration classifier refuses an ADD COLUMN without
    # IF NOT EXISTS and holds the PR. The CHECK rides the guarded ADD, so a
    # re-run skips both; a separate ADD CONSTRAINT would fail that re-run.
    assert (
        f"ALTER TABLE {_SCHEMA}.{table} ADD COLUMN IF NOT EXISTS {column} {sql_type}"
        f" CONSTRAINT {module._CHECK_NAME}"
        f" CHECK ({column} IS NOT TRUE OR label_source IS NOT NULL)"
    ) in statements
    assert any(
        s.startswith(f"COMMENT ON COLUMN {_SCHEMA}.{table}.{column} IS")
        for s in statements
    ), statements
    assert not any("ADD CONSTRAINT" in s for s in statements), statements
    assert sum("ADD COLUMN" in s for s in statements) == 1
    assert len(statements) == 3, statements  # lock, add with its check, comment


def test_downgrade_drops_check_then_column(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    statements = [collapsed(s) for s in _recorded_sql(monkeypatch, "downgrade")]
    assert statements == [
        _LOCK_BOUND,
        f"ALTER TABLE {_SCHEMA}.{_TABLE} DROP CONSTRAINT IF EXISTS {_CHECK}",
        f"ALTER TABLE {_SCHEMA}.{_TABLE} DROP COLUMN IF EXISTS {_COLUMN}",
    ]


def test_upgrade_never_drops_backfills_or_defaults(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    statements = _recorded_sql(monkeypatch, "upgrade")
    # The shared harness scans skip COMMENT bodies, so the column's prose can
    # never trip them; the statement count pinned above keeps any other DML out.
    assert not drop_statements(statements), drop_statements(statements)
    assert not backfill_statements(statements), (
        "the revision backfills; the Design decision rejected a backfill (D)"
    )
    add = alter_statement(statements, _SCHEMA, _TABLE, "ADD")
    # The inline CHECK is the one clause the ADD carries by design (pinned
    # exactly by test_upgrade_emits_the_column_comment_and_check). Its
    # expression says IS NOT NULL, so the expression is cut out before the
    # scan instead of being read as a NOT NULL column clause.
    assert collapsed(add).upper().count("CHECK") == 1, add
    column_clauses = re.sub(r"\bCHECK\s*\([^()]*\)", "", add)
    found = forbidden_add_clauses(
        column_clauses, ("NOT NULL", "DEFAULT", "REFERENCES", "UNIQUE")
    )
    assert not found, (
        f"the ADD carries {found}; NULL means 'unknown: written by a coord build "
        "that predates the marker' and pre-migration rows must stay NULL"
    )


def test_the_column_comment_states_its_contract() -> None:
    comment = _expected_comment()
    assert "true = this row wrote its label" in comment
    assert "false = it inherited" in comment
    assert "NULL = unknown" in comment
    assert "predates the marker" in comment, (
        "NULL also covers rows written before coord stores the marker"
    )
    assert "counts it as a decision" in comment


def test_every_op_execute_takes_a_static_string_literal() -> None:
    """coord's migration classifier cannot read a dynamic ``op.execute`` argument."""
    tree = ast.parse(_revision_source())
    calls = [
        node
        for node in ast.walk(tree)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == "execute"
        and isinstance(node.func.value, ast.Name)
        and node.func.value.id == "op"
    ]
    assert calls, "the revision makes no op.execute calls at all"
    for call in calls:
        assert len(call.args) == 1 and not call.keywords
        arg = call.args[0]
        assert isinstance(arg, ast.Constant) and isinstance(arg.value, str), (
            f"op.execute at line {call.lineno} is not a static string literal"
        )


def test_no_destructive_words_outside_downgrade() -> None:
    """If main's alembic head moves before this revision lands, coord re-points
    it, and its E6 clause refuses destructive SQL forms outside ``downgrade()``.
    The harness scan is stricter than E6: any word beginning drop, delete or
    truncate, in names and in every literal except a docstring E6 also blanks,
    COMMENT bodies included. E6 reads prose the scan skips only when the module
    holds an f- or t-string; the revision carries none, so none can."""
    tree = ast.parse(_revision_source(), filename=str(_revision_path()))
    template_kinds = tuple(
        kind
        for kind in (ast.JoinedStr, getattr(ast, "TemplateStr", None))
        if kind is not None
    )
    assert not any(isinstance(node, template_kinds) for node in ast.walk(tree)), (
        "an f-string or t-string can make E6 read prose this scan skips; "
        "see the harness"
    )
    assert destructive_words_outside_downgrade(_revision_source()) == []


def test_the_docstring_is_the_columns_authority() -> None:
    doc = _revision_module().__doc__ or ""
    assert _PLAN_STEM in doc
    assert "Phase 1" in doc
    assert _CHECK in doc
    assert "IS NOT FALSE" in doc, "the fail-closed reading of NULL"
    assert "never inherited" in doc, "successors must not inherit the marker"
    # Why no DEFAULT and no backfill: options B-D and the production reading.
    assert "NOT NULL DEFAULT false" in doc
    assert "NOT NULL DEFAULT true" in doc
    assert "backfill" in doc
    assert "8d4f3678" in doc
    assert "schema.manifest" in doc, "the deploy-ordering note names coord's pin"
    assert "schema_object_exists" in doc, (
        "the deploy-ordering note names the gate that holds Phase 2 until "
        "production has the column"
    )


# ---------------------------------------------------------------------------
# Live-schema walks. These skip without a reachable Postgres; a skip proves
# nothing.
# ---------------------------------------------------------------------------

_INSERT = text(
    """
    INSERT INTO coord.overlord_interventions
        (id, intervention_id, tenant_id, stop_class, verb, mode,
         operator_label, label_kind, label_source, label_written)
    VALUES (:id, :id, :tid, 'A', 'nudge', 'live',
            :label, :kind, :source, :written)
    """
)

_INSERT_PRE = text(
    """
    INSERT INTO coord.overlord_interventions
        (id, intervention_id, tenant_id, stop_class, verb, mode,
         operator_label, label_kind, label_source)
    VALUES (:id, :id, :tid, 'A', 'nudge', 'live', 'A', 'class',
            'operator_page')
    """
)


def _row(tid: uuid.UUID, *, labelled: bool, written: bool | None) -> dict[str, object]:
    return {
        "id": uuid.uuid4(),
        "tid": tid,
        "label": "A" if labelled else None,
        "kind": "class" if labelled else None,
        "source": "operator_page" if labelled else None,
        "written": written,
    }


def _admin_url_or_skip() -> str:
    url = admin_database_url()
    if not can_connect(url):
        shown = make_url(url).render_as_string(hide_password=True)
        pytest.skip(f"no reachable Postgres at {shown}; set QONTINUI_TEST_PG")
    return url


def _constraint_count(engine: Engine) -> int:
    count = scalar(
        engine,
        """
            SELECT count(*) FROM pg_constraint
             WHERE conname = :name
               AND conrelid = 'coord.overlord_interventions'::regclass
            """,
        name=_CHECK,
    )
    assert isinstance(count, int), f"pg_constraint count was {count!r}, not an int"
    return count


def _constraint_validated(engine: Engine) -> bool:
    validated = scalar(
        engine,
        """
            SELECT convalidated FROM pg_constraint
             WHERE conname = :name
               AND conrelid = 'coord.overlord_interventions'::regclass
            """,
        name=_CHECK,
    )
    assert isinstance(validated, bool), f"convalidated was {validated!r}, not a bool"
    return validated


def _assert_present(engine: Engine) -> None:
    info = column_info(engine, _TABLE, _COLUMN)
    assert info is not None, "label_written missing after upgrade"
    data_type, is_nullable, default = info
    assert data_type == "boolean", data_type
    assert is_nullable == "YES"
    assert default is None, default
    assert column_comment(engine, _TABLE, _COLUMN) == _expected_comment()
    assert _constraint_count(engine) == 1
    assert _constraint_validated(engine) is True, (
        "the CHECK is declared inline on the ADD COLUMN, which validates it "
        "when the column is added; a NOT VALID CHECK means a separate "
        "ADD CONSTRAINT, which an unguarded re-run over this schema cannot "
        "replay"
    )


def _assert_absent(engine: Engine) -> None:
    assert column_info(engine, _TABLE, _COLUMN) is None
    assert _constraint_count(engine) == 0


def test_up_down_up_constraint_and_existing_rows() -> None:
    admin_url = _admin_url_or_skip()
    with ephemeral_database(admin_url, "overlord06w") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        _assert_absent(engine)
        tenant = uuid.uuid4()
        pre_id = uuid.uuid4()
        with engine.begin() as conn:
            conn.execute(_INSERT_PRE, {"id": pre_id, "tid": tenant})

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        _assert_present(engine)
        assert (
            scalar(
                engine,
                "SELECT label_written FROM coord.overlord_interventions WHERE id = :id",
                id=pre_id,
            )
            is None
        ), "a pre-migration row must read NULL (unknown), not a default"

        # The CHECK refuses "wrote a label" with no stored source.
        with pytest.raises(IntegrityError) as caught, engine.begin() as conn:
            conn.execute(_INSERT, _row(tenant, labelled=False, written=True))
        assert _CHECK in str(caught.value), str(caught.value)

        # ...and admits false / NULL with no source, and true with a source.
        accepted = [
            _row(tenant, labelled=False, written=False),
            _row(tenant, labelled=False, written=None),
            _row(tenant, labelled=True, written=True),
            _row(tenant, labelled=True, written=False),
        ]
        with engine.begin() as conn:
            for params in accepted:
                conn.execute(_INSERT, params)
        for params in accepted:
            assert (
                scalar(
                    engine,
                    "SELECT label_written FROM coord.overlord_interventions "
                    "WHERE id = :id",
                    id=params["id"],
                )
                is params["written"]
            )

        rows_before = scalar(
            engine, "SELECT count(*) FROM coord.overlord_interventions"
        )
        run_alembic(backend_root(), db_url, "downgrade", _PARENT_REVISION_ID)
        _assert_absent(engine)
        assert (
            scalar(engine, "SELECT count(*) FROM coord.overlord_interventions")
            == rows_before
        ), "downgrade destroyed rows"

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        _assert_present(engine)
        assert (
            scalar(
                engine,
                "SELECT count(*) FROM coord.overlord_interventions "
                "WHERE label_written IS NOT NULL",
            )
            == 0
        ), "re-upgrade must not backfill"


def test_a_rerun_after_a_stamp_back_to_the_parent_is_a_no_op() -> None:
    """Upgrade, stamp back to the parent, upgrade again: the replay a later
    revision's test performs (``test_plan_library_13_search_tsv_and_slug_trgm_
    migration`` stamps back and upgrades to head) must succeed over the schema
    this revision already built, and leave the column, its comment, its CHECK
    and the rows exactly as they were."""
    admin_url = _admin_url_or_skip()
    with ephemeral_database(admin_url, "overlord06r") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        _assert_present(engine)
        tenant = uuid.uuid4()
        rows = [
            _row(tenant, labelled=True, written=True),
            _row(tenant, labelled=False, written=False),
            _row(tenant, labelled=False, written=None),
        ]
        with engine.begin() as conn:
            for params in rows:
                conn.execute(_INSERT, params)

        run_alembic(backend_root(), db_url, "stamp", _PARENT_REVISION_ID)
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)

        _assert_present(engine)
        assert scalar(engine, "SELECT version_num FROM alembic_version") == _REVISION_ID
        for params in rows:
            assert (
                scalar(
                    engine,
                    "SELECT label_written FROM coord.overlord_interventions "
                    "WHERE id = :id",
                    id=params["id"],
                )
                is params["written"]
            ), "the replay changed a row"
        with pytest.raises(IntegrityError) as caught, engine.begin() as conn:
            conn.execute(_INSERT, _row(tenant, labelled=False, written=True))
        assert _CHECK in str(caught.value), str(caught.value)
