"""Schema + CHECK + round-trip test for ``coord_agent_questions_multi_pick_01``.

Phase 1 of plan
``2026-12-09-an-operator-question-takes-one-answer-so-a-list-cannot-be-marked``
adds ``multi_pick`` and ``response_picks`` to ``coord.agent_questions``, each
with a CHECK. Asserted, mirroring
``test_coord_agent_questions_policy_void_migration``:

1. The pinned parent equals the revision's own ``down_revision``.
2. The upgrade path is the shape coord's migration classifier admits: only
   ``op.execute`` of the pinned static literals, no ``RESET``; ``downgrade()``
   calls ``op.*`` only.
3. Column types, nullability and defaults, and exactly one of each CHECK — also
   after the revision is applied a second time. The downgrade leaves neither.
4. The CHECKs refuse every write that would leave a list without a set, or put a
   set on an ordinary question, and accept the three legitimate answers. A row
   that predates the upgrade reads as an ordinary question.

The database-backed test skips when no test Postgres is reachable. A skip
proves nothing.
"""

from __future__ import annotations

import ast
import re
import uuid
from pathlib import Path
from types import ModuleType

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    column_info,
    ephemeral_database,
    load_revision_module,
    run_alembic,
)

_REVISION_ID = "coord_agent_questions_multi_pick_01"
_PARENT_REVISION_ID = "coordinput_02_transcript_backfill_columns"
_REVISION_FILENAME = "coord_agent_questions_multi_pick_01.py"

_TABLE = "agent_questions"
_OPTIONS_CHECK = "ck_agent_questions_multi_pick_options"
_PICKS_CHECK = "ck_agent_questions_response_picks"

_LIST_OPTIONS = '[{"label": "a"}, {"label": "b"}, {"label": "c"}]'


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


def _revision_module() -> ModuleType:
    return load_revision_module(
        _revision_path(), "_rev_coord_agent_questions_multi_pick_01"
    )


def test_pinned_parent_is_the_revisions_down_revision() -> None:
    """A stale pin would rewind too far and replay unrelated revisions."""
    module = _revision_module()
    assert module.revision == _REVISION_ID
    assert module.down_revision == _PARENT_REVISION_ID


def _upgrade_path_and_downgrade_calls(
    path: Path,
) -> tuple[list[ast.Call], list[ast.Call]]:
    """Every call in a revision file, split the way coord's classifier splits it.

    Returns ``(upgrade_path, downgrade_body)``, each in source order. The
    upgrade path is the file minus the body of its top-level ``downgrade()``:
    the classifier cannot prove which helpers ``upgrade()`` reaches, so it reads
    module-level helpers and statements as if ``upgrade()`` ran them.
    """
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    in_downgrade = {
        id(node)
        for top in tree.body
        if isinstance(top, ast.FunctionDef) and top.name == "downgrade"
        for statement in top.body
        for node in ast.walk(statement)
    }
    calls = sorted(
        (node for node in ast.walk(tree) if isinstance(node, ast.Call)),
        key=lambda call: (call.lineno, call.col_offset),
    )
    return (
        [call for call in calls if id(call) not in in_downgrade],
        [call for call in calls if id(call) in in_downgrade],
    )


def _op_method(call: ast.Call) -> str | None:
    """``name`` for ``op.name(...)`` called on the bare name ``op``, else None."""
    func = call.func
    if (
        isinstance(func, ast.Attribute)
        and isinstance(func.value, ast.Name)
        and func.value.id == "op"
    ):
        return func.attr
    return None


def _static_sql(call: ast.Call) -> str | None:
    """The call's argument when it is ONE static ``str`` literal, else None."""
    if len(call.args) != 1 or call.keywords:
        return None
    arg = call.args[0]
    if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
        return arg.value
    return None


def test_upgrade_path_is_a_shape_coords_migration_classifier_admits() -> None:
    """The calls coord's migration classifier reads: pinned on the upgrade path,
    ``op`` methods only in ``downgrade()``.

    coord lands a migration PR without an escalate-path hold only when that
    classifier (qontinui-coord ``crates/coord/src/pr_merge/migration_classifier.rs``)
    proves the upgrade path additive. This pins call shapes and statements; it
    is not a port of the classifier.
    """
    upgrade_path, downgrade_body = _upgrade_path_and_downgrade_calls(_revision_path())

    statements: list[str] = []
    for call in upgrade_path:
        where = f"line {call.lineno}: {ast.unparse(call.func)}(...)"
        assert _op_method(call) == "execute", (
            f"{where} is on the upgrade path coord's migration classifier reads "
            "(the file minus downgrade()'s body); nothing but the pinned "
            "op.execute calls may be"
        )
        sql = _static_sql(call)
        assert sql is not None, (
            f"{where} must take ONE static string literal: coord's migration "
            "classifier rejects anything dynamic"
        )
        statements.append(" ".join(sql.split()).upper())
    resets = [s for s in statements if re.match(r"RESET\b", s)]
    assert not resets, (
        f"the upgrade path must not run {resets}: coord's migration classifier fails "
        "every RESET closed, and env.py's on_version_apply hook already restores "
        "lock_timeout after each step"
    )
    assert statements == [
        "SET LOCAL LOCK_TIMEOUT = '3S'",
        "ALTER TABLE COORD.AGENT_QUESTIONS"
        " ADD COLUMN IF NOT EXISTS MULTI_PICK BOOLEAN NOT NULL DEFAULT FALSE"
        " CONSTRAINT CK_AGENT_QUESTIONS_MULTI_PICK_OPTIONS"
        " CHECK (NOT MULTI_PICK OR JSONB_TYPEOF(OPTIONS) = 'ARRAY'),"
        " ADD COLUMN IF NOT EXISTS RESPONSE_PICKS JSONB"
        " CONSTRAINT CK_AGENT_QUESTIONS_RESPONSE_PICKS"
        " CHECK (CASE WHEN MULTI_PICK"
        " THEN ((RESPONSE IS NULL) = (RESPONSE_PICKS IS NULL))"
        " AND (RESPONSE_PICKS IS NULL OR JSONB_TYPEOF(RESPONSE_PICKS) = 'ARRAY')"
        " ELSE RESPONSE_PICKS IS NULL END)",
    ], statements

    foreign = [
        f"line {call.lineno}: {ast.unparse(call.func)}(...)"
        for call in downgrade_body
        if _op_method(call) is None
    ]
    assert not foreign, (
        f"downgrade() makes {foreign}: coord's migration classifier refuses SQL "
        "run through any receiver but op anywhere in the file"
    )


def _check_names(engine: Engine) -> list[str]:
    """Every CHECK on the table that reads either new column, duplicates kept.

    Matched on the definition, not the name: a second run that added an
    auto-named twin would otherwise go unseen.
    """
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT conname
                  FROM pg_constraint
                 WHERE conrelid = 'coord.agent_questions'::regclass
                   AND contype = 'c'
                   AND (pg_get_constraintdef(oid) LIKE '%multi_pick%'
                        OR pg_get_constraintdef(oid) LIKE '%response_picks%')
                 ORDER BY conname
                """
            )
        )
        return [row[0] for row in rows]


def _assert_schema(engine: Engine, *, present: bool) -> None:
    multi_pick = column_info(engine, _TABLE, "multi_pick")
    response_picks = column_info(engine, _TABLE, "response_picks")
    if present:
        assert multi_pick == ("boolean", "NO", "false")
        assert response_picks == ("jsonb", "YES", None)
        assert _check_names(engine) == [_OPTIONS_CHECK, _PICKS_CHECK]
    else:
        assert multi_pick is None
        assert response_picks is None
        assert _check_names(engine) == []


def _insert_ordinary(engine: Engine) -> uuid.UUID:
    """A pending question written without naming either new column."""
    with engine.begin() as conn:
        question_id = conn.execute(
            text(
                """
                INSERT INTO coord.agent_questions
                    (agent_id, tenant_id, question, options)
                VALUES (gen_random_uuid(),
                        (SELECT tenant_id FROM coord.tenants ORDER BY slug LIMIT 1),
                        'q', '["yes", "no"]')
                RETURNING question_id
                """
            )
        ).scalar_one()
    assert isinstance(question_id, uuid.UUID)
    return question_id


def _insert_list(engine: Engine, options: str = _LIST_OPTIONS) -> uuid.UUID:
    with engine.begin() as conn:
        question_id = conn.execute(
            text(
                """
                INSERT INTO coord.agent_questions
                    (agent_id, tenant_id, question, options, multi_pick)
                VALUES (gen_random_uuid(),
                        (SELECT tenant_id FROM coord.tenants ORDER BY slug LIMIT 1),
                        'q', CAST(:options AS jsonb), TRUE)
                RETURNING question_id
                """
            ),
            {"options": options},
        ).scalar_one()
    assert isinstance(question_id, uuid.UUID)
    return question_id


def _answer(
    engine: Engine, question_id: uuid.UUID, response: str | None, picks: str | None
) -> None:
    with engine.begin() as conn:
        updated = conn.execute(
            text(
                """
                UPDATE coord.agent_questions
                   SET response = :response,
                       response_picks = CAST(:picks AS jsonb),
                       responded_at = now()
                 WHERE question_id = :question_id
                """
            ),
            {"response": response, "picks": picks, "question_id": question_id},
        )
        assert updated.rowcount == 1


def _read(engine: Engine, question_id: uuid.UUID) -> tuple[object, object, object]:
    with engine.connect() as conn:
        row = conn.execute(
            text(
                "SELECT multi_pick, response, response_picks"
                " FROM coord.agent_questions WHERE question_id = :question_id"
            ),
            {"question_id": question_id},
        ).one()
    return (row[0], row[1], row[2])


def _assert_refused(error: pytest.ExceptionInfo[IntegrityError], check: str) -> None:
    orig = error.value.orig
    assert getattr(orig, "pgcode", None) == "23514", orig
    assert getattr(getattr(orig, "diag", None), "constraint_name", None) == check, orig


def _assert_checks_decide_each_write(engine: Engine) -> None:
    with pytest.raises(IntegrityError) as error:
        _insert_list(engine, options='{"a": "b"}')
    _assert_refused(error, _OPTIONS_CHECK)

    pending_list = _insert_list(engine)
    ordinary = _insert_ordinary(engine)
    refused: list[tuple[uuid.UUID, str | None, str | None]] = [
        (pending_list, "Selected 1 of 3", None),
        (pending_list, "Selected 1 of 3", '{"a": true}'),
        (pending_list, None, '["a"]'),
        (ordinary, "yes", '["yes"]'),
        # JSON null is a value, not SQL NULL: it must not pass for a set.
        (pending_list, "Selected 1 of 3", "null"),
    ]
    for question_id, response, picks in refused:
        with pytest.raises(IntegrityError) as error:
            _answer(engine, question_id, response, picks)
        _assert_refused(error, _PICKS_CHECK)
    assert _read(engine, pending_list) == (True, None, None)
    assert _read(engine, ordinary) == (False, None, None)

    _answer(engine, pending_list, "Selected 2 of 3", '["a", "c"]')
    assert _read(engine, pending_list) == (True, "Selected 2 of 3", ["a", "c"])

    none_of_these = _insert_list(engine)
    _answer(engine, none_of_these, "None of these (3 options).", "[]")
    assert _read(engine, none_of_these) == (True, "None of these (3 options).", [])

    _answer(engine, ordinary, "yes", None)
    assert _read(engine, ordinary) == (False, "yes", None)


@pytest.mark.skipif(
    not can_connect(admin_database_url()), reason="test Postgres not reachable"
)
def test_upgrade_adds_guarded_pick_columns_and_round_trips() -> None:
    root = backend_root()
    with ephemeral_database(admin_database_url(), "aq_mpick") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", _PARENT_REVISION_ID)
        _assert_schema(engine, present=False)
        with engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO coord.tenants (slug, display_name)"
                    " VALUES ('aq-mpick', 'aq-mpick') ON CONFLICT DO NOTHING"
                )
            )
        predating = _insert_ordinary(engine)

        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        _assert_schema(engine, present=True)
        assert _read(engine, predating) == (False, None, None)

        # Idempotency: alembic will not re-run a revision it has recorded, so
        # the stamp is rewound and the revision applied again over the columns.
        run_alembic(root, db_url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        _assert_schema(engine, present=True)
        _assert_checks_decide_each_write(engine)

        run_alembic(root, db_url, "downgrade", _PARENT_REVISION_ID)
        _assert_schema(engine, present=False)

        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        _assert_schema(engine, present=True)
