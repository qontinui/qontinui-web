"""Behaviour test for the ``coord_improvement_01_ledger`` revision.

Pins what coord's improvement doors (plan
``2026-12-07-scheduled-improvement-scouts-with-measured-outcomes`` Phases 8-10
and 12) rely on: the upserts deduplicate on the identity keys, the CHECKs refuse
what must never be stored (a TRIAL or ADOPT ring above all), no row can point at
another tenant's row, and downgrade reverses exactly this revision.

The parent revision is deliberately not pinned as a literal: it moves when main
gains a migration. The database tests use an ephemeral database inside the test
Postgres and skip when none is reachable; a skip proves nothing.
"""

from __future__ import annotations

import hashlib
import json
import re
import uuid
from collections.abc import Iterator

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    declared_parent_revision_id,
    ephemeral_database,
    index_exists,
    run_alembic,
    table_exists,
)

_REVISION = "coord_improvement_01_ledger"
_SOURCE = (backend_root() / "alembic" / "versions" / f"{_REVISION}.py").read_text(
    encoding="utf-8"
)
_PARENT = declared_parent_revision_id(_SOURCE, _REVISION)
_UPGRADE, _DOWNGRADE = _SOURCE[_SOURCE.index("def upgrade()") :].split(
    "def downgrade()"
)

_RUNS = "improvement_runs"
_SUBJECTS = "improvement_subjects"
_VERDICTS = "improvement_verdicts"
_CANDIDATES = "improvement_candidates"
_INITIATIVES = "improvement_initiatives"
_TABLES = (_RUNS, _SUBJECTS, _VERDICTS, _CANDIDATES, _INITIATIVES)
_ID = {
    _RUNS: "run_id",
    _SUBJECTS: "subject_id",
    _VERDICTS: "verdict_id",
    _CANDIDATES: "candidate_id",
    _INITIATIVES: "initiative_id",
}
_JSONB = {
    "assignment",
    "verification_detail",
    "unknown_reads",
    "lens_proposals",
    "counts",
    "provenance",
    "fingerprint",
    "evidence",
    "cells",
    "rubric",
    "citations",
    "registration",
    "amendments",
}

_TENANT = uuid.UUID("5d1c8e27-3a90-4f6b-b2e4-7c08a1f9d362")
_OTHER_TENANT = uuid.UUID("e2a47b90-61cd-4e38-9f15-3b7d0c84a5e1")
_REGISTRATION_TEXT = 'decision_statement: "É"\ngoals: []\n'


# Per table: a change to a valid row, and the CHECK (without its
# ``ck_<table>_`` prefix) that must refuse it.
_REFUSALS: dict[str, list[tuple[dict[str, object], str]]] = {
    _RUNS: [
        ({"origin": "scheduled"}, "origin"),
        ({"origin": "placed"}, "placed_has_fire"),
        ({"mode": " "}, "mode_nonempty"),
        ({"rubric": "text"}, "rubric_json"),
        ({"mode": ""}, "mode_nonempty"),
        ({"state": ""}, "state_nonempty"),
        ({"lens_id": ""}, "lens_nonempty"),
        ({"verification": ""}, "verification_nonempty"),
        ({"presentation": ""}, "presentation_nonempty"),
        ({"cadence_days": 0}, "cadence_positive"),
        ({"assignment": []}, "assignment_object"),
        ({"verification_detail": []}, "verification_detail_object"),
        ({"unknown_reads": {}}, "unknown_reads_array"),
        ({"lens_proposals": {}}, "lens_proposals_array"),
        ({"counts": []}, "counts_object"),
        ({"provenance": []}, "provenance_object"),
    ],
    _SUBJECTS: [
        ({"canonical_key": "ory/kratos"}, "key_grammar"),
        ({"canonical_key": "npm:left-pad"}, "key_grammar"),
        ({"canonical_key": "url:"}, "key_grammar"),
        ({"canonical_key": "url:a b"}, "key_grammar"),
        ({"canonical_key": "url:a\n--flag"}, "key_grammar"),
        # Both key CHECKs refuse these; Postgres reports the first by name.
        ({"canonical_key": "gh:"}, "gh_key_owner_name"),
        ({"canonical_key": "gh:ory/kratos; rm"}, "gh_key_owner_name"),
        ({"canonical_key": "gh:ory/kratos\n--flag"}, "gh_key_owner_name"),
        ({"canonical_key": "gh:Ory/Kratos"}, "gh_key_lowercase"),
        ({"canonical_key": "gh:kratos"}, "gh_key_owner_name"),
        ({"canonical_key": "gh:ory/kratos/tree"}, "gh_key_owner_name"),
        ({"fingerprint": []}, "fingerprint_object"),
        ({"provenance": []}, "provenance_object"),
    ],
    _VERDICTS: [
        ({"ring": "trial"}, "ring"),
        ({"ring": "adopt"}, "ring"),
        ({"ring": "archive"}, "ring"),
        ({"ring": "ASSESS"}, "ring"),
        ({"ring": ""}, "ring"),
        ({"ring": "caution"}, "caution_has_rationale"),
        ({"ring": "caution", "rationale": " "}, "caution_has_rationale"),
        ({"fit_score": 11}, "fit_score_range"),
        ({"fit_score": -1}, "fit_score_range"),
        ({"relevance": "medium-high"}, "relevance"),
        ({"origin": "manual"}, "origin"),
        ({"legacy_claim": "claimed integrated"}, "legacy_fields_only_legacy"),
        ({"evidence": {}}, "evidence_array"),
        ({"cells": {}}, "cells_array"),
        ({"lens_id": ""}, "lens_nonempty"),
    ],
    _CANDIDATES: [
        ({"identity_key": "no-slash"}, "identity_key"),
        ({"identity_key": "aspect-authz/x"}, "identity_key"),
        ({"identity_key": "aspect-authn/a/b"}, "identity_key"),
        ({"statement": ""}, "statement_nonempty"),
        ({"citations": "text"}, "citations_json"),
        ({"score": "NaN"}, "score_finite"),
        ({"score": "Infinity"}, "score_finite"),
        ({"score": "-Infinity"}, "score_finite"),
        ({"state": "faded"}, "state"),
        ({"seen_count": 0}, "seen_count_positive"),
        (
            {
                "state": "adopted",
                "decided_by": "session:x",
                "decided_at": "2026-12-23T00:00:00Z",
            },
            "adopted_has_initiative",
        ),
        (
            {
                "state": "declined",
                "decided_by": "operator:x",
                "decided_at": "2026-12-23T00:00:00Z",
            },
            "declined_has_reason",
        ),
        ({"state": "declined", "state_reason": "no"}, "decision_attributed"),
    ],
    _INITIATIVES: [
        ({"origin": "manual"}, "origin"),
        ({"work_unit_slug": ""}, "work_unit_nonempty"),
        ({"created_by": ""}, "created_by_nonempty"),
        ({"registration_text": "t"}, "registration_whole"),
        ({"registration_sha256": "a" * 64}, "registration_whole"),
        (
            {
                "registration_text": "t",
                "registration": {},
                "registration_sha256": "sha256:" + "a" * 64,
                "registered_at": "2026-12-23T00:00:00Z",
            },
            "registration_sha256",
        ),
        (
            {
                "registration_text": "t",
                "registration": [],
                "registration_sha256": "a" * 64,
                "registered_at": "2026-12-23T00:00:00Z",
            },
            "registration_object",
        ),
        ({"amendments": {}}, "amendments_array"),
        ({"amendments": [{"text": "t"}]}, "amendments_need_registration"),
        ({"withdrawn_at": "2026-12-23T00:00:00Z"}, "withdrawn_has_reason"),
        ({"withdrawn_reason": "moot"}, "withdrawn_has_reason"),
    ],
}


# ---------------------------------------------------------------------------
# Guards - no database, so these never skip.
# ---------------------------------------------------------------------------


def test_header_names_the_declared_parent() -> None:
    assert f'revision: str = "{_REVISION}"' in _SOURCE
    assert f"\nRevises: {_PARENT}\n" in _SOURCE


def test_source_creates_and_drops_exactly_the_five_tables() -> None:
    created = re.findall(r"CREATE TABLE IF NOT EXISTS coord\.(\w+) \(", _UPGRADE)
    dropped = re.findall(r"DROP TABLE IF EXISTS coord\.(\w+)\"", _DOWNGRADE)
    assert _UPGRADE.count("CREATE TABLE") == len(created)
    assert sorted(created) == sorted(dropped) == sorted(_TABLES)


# ---------------------------------------------------------------------------
# Live database.
# ---------------------------------------------------------------------------


@pytest.fixture(scope="module")
def migrated() -> Iterator[tuple[Engine, str]]:
    admin_url = admin_database_url()
    if not can_connect(admin_url):
        pytest.skip("no test Postgres reachable")
    with ephemeral_database(admin_url, "improvement_ledger") as (engine, url):
        run_alembic(backend_root(), url, "upgrade", _REVISION)
        yield engine, url


@pytest.fixture
def conn(migrated: tuple[Engine, str]) -> Iterator[Connection]:
    """A connection whose writes are rolled back, so tests stay independent."""
    with migrated[0].connect() as connection:
        transaction = connection.begin()
        yield connection
        transaction.rollback()


def _insert(conn: Connection, table: str, suffix: str = "", **values: object) -> object:
    """INSERT one row and return its id; ``None`` when a conflict skipped it."""
    params = {
        k: json.dumps(v) if k in _JSONB and v is not None else v
        for k, v in values.items()
    }
    slots = ", ".join(
        f"CAST(:{k} AS jsonb)" if k in _JSONB else f":{k}" for k in params
    )
    return conn.execute(
        text(
            f"INSERT INTO coord.{table} ({', '.join(params)}) VALUES ({slots}) "
            f"{suffix} RETURNING {_ID[table]}"
        ),
        params,
    ).scalar()


def _run(conn: Connection, **over: object) -> object:
    row = {
        "tenant_id": _TENANT,
        "origin": "manual",
        "mode": "aspect",
        "lens_id": "aspect-authn",
        "state": "recorded",
    }
    return _insert(conn, _RUNS, **{**row, **over})


def _subject(conn: Connection, **over: object) -> object:
    row = {"tenant_id": _TENANT, "canonical_key": "gh:ory/kratos"}
    return _insert(conn, _SUBJECTS, **{**row, **over})


def _initiative(conn: Connection, **over: object) -> object:
    row = {
        "tenant_id": _TENANT,
        "work_unit_slug": "2026-12-20-a-plan",
        "origin": "adopted",
        "created_by": "session:test",
    }
    return _insert(conn, _INITIATIVES, **{**row, **over})


def _verdict_row(run: object, subject: object) -> dict[str, object]:
    return {
        "tenant_id": _TENANT,
        "run_id": run,
        "subject_id": subject,
        "lens_id": "aspect-authn",
        "origin": "run",
        "ring": "assess",
    }


def _candidate_row(run: object) -> dict[str, object]:
    return {
        "tenant_id": _TENANT,
        "identity_key": "aspect-authn/revoke-live-tokens",
        "lens_id": "aspect-authn",
        "statement": "Revoke reaches live device tokens",
        "origin_run_id": run,
        "last_run_id": run,
    }


def _refused(conn: Connection, constraint: str, table: str, **values: object) -> None:
    savepoint = conn.begin_nested()
    with pytest.raises(IntegrityError) as caught:
        _insert(conn, table, **values)
    savepoint.rollback()
    assert caught.value.orig is not None
    assert caught.value.orig.diag.constraint_name == constraint


def test_every_table_is_tenant_scoped_and_granted(conn: Connection) -> None:
    for table in _TABLES:
        nullable = conn.execute(
            text(
                "SELECT is_nullable FROM information_schema.columns WHERE "
                "table_schema = 'coord' AND table_name = :t "
                "AND column_name = 'tenant_id'"
            ),
            {"t": table},
        ).scalar_one()
        assert nullable == "NO", table
        for role in ("coord_tenant", "coord_tenant_preflight"):
            assert conn.execute(
                text("SELECT has_table_privilege(:r, :t, 'SELECT')"),
                {"r": role, "t": f"coord.{table}"},
            ).scalar_one(), f"{role} cannot read {table}"


def test_every_index_the_revision_creates_exists(migrated: tuple[Engine, str]) -> None:
    for index in (
        "ux_improvement_runs_tenant_fire",
        "ix_improvement_runs_tenant_assigned",
        "ix_improvement_runs_tenant_lens_assigned",
        "ix_improvement_verdicts_tenant_subject_recorded",
        "ix_improvement_verdicts_tenant_review_by",
        "ix_improvement_initiatives_tenant_due",
        "ix_improvement_candidates_tenant_state_lens",
        "ux_improvement_candidates_imported_edge",
    ):
        assert index_exists(migrated[0], index), index


def test_on_conflict_deduplicates_on_each_identity_key(conn: Connection) -> None:
    fire = uuid.uuid4()
    run = _run(conn, fire_id=fire)
    base_run = {
        "tenant_id": _TENANT,
        "origin": "placed",
        "mode": "aspect",
        "state": "assigned",
    }
    assert (
        _insert(
            conn,
            _RUNS,
            "ON CONFLICT (tenant_id, fire_id) WHERE fire_id IS NOT NULL DO NOTHING",
            **base_run,
            fire_id=fire,
        )
        is None
    )
    # Unscheduled runs carry no fire and never collide; nor do two tenants.
    assert _run(conn) != _run(conn)
    assert _run(conn, tenant_id=_OTHER_TENANT, fire_id=fire)

    subject = _subject(conn)
    assert subject == _insert(
        conn,
        _SUBJECTS,
        "ON CONFLICT (tenant_id, canonical_key) DO UPDATE SET url = EXCLUDED.url",
        tenant_id=_TENANT,
        canonical_key="gh:ory/kratos",
        url="https://github.com/ory/kratos",
    )
    assert _subject(conn, tenant_id=_OTHER_TENANT) != subject

    verdict = _verdict_row(run, subject)
    assert _insert(conn, _VERDICTS, **verdict)
    assert (
        _insert(
            conn,
            _VERDICTS,
            "ON CONFLICT (run_id, subject_id, lens_id) DO NOTHING",
            **verdict,
        )
        is None
    )

    candidate = _insert(conn, _CANDIDATES, **_candidate_row(run))
    assert candidate == _insert(
        conn,
        _CANDIDATES,
        "ON CONFLICT (tenant_id, identity_key) DO UPDATE "
        "SET seen_count = coord.improvement_candidates.seen_count + 1",
        **_candidate_row(run),
    )
    seen = conn.execute(
        text(
            "SELECT seen_count, state FROM coord.improvement_candidates "
            "WHERE candidate_id = :c"
        ),
        {"c": candidate},
    ).one()
    assert tuple(seen) == (2, "open")

    _initiative(conn)
    _refused(
        conn,
        "uq_improvement_initiatives_tenant_work_unit",
        _INITIATIVES,
        tenant_id=_TENANT,
        work_unit_slug="2026-12-20-a-plan",
        origin="legacy",
        created_by="import",
    )


def test_an_imported_edge_becomes_at_most_one_candidate(conn: Connection) -> None:
    row = {**_candidate_row(_run(conn)), "imported_edge_id": uuid.uuid4()}
    _insert(conn, _CANDIDATES, **row)
    _refused(
        conn,
        "ux_improvement_candidates_imported_edge",
        _CANDIDATES,
        **{**row, "identity_key": "aspect-authn/another"},
    )


def _valid_row(conn: Connection, table: str) -> dict[str, object]:
    if table == _VERDICTS:
        return _verdict_row(_run(conn), _subject(conn))
    if table == _CANDIDATES:
        return _candidate_row(_run(conn))
    return {
        _RUNS: {
            "tenant_id": _TENANT,
            "origin": "manual",
            "mode": "aspect",
            "state": "recorded",
        },
        _SUBJECTS: {"tenant_id": _TENANT, "canonical_key": "gh:ory/kratos"},
        _INITIATIVES: {
            "tenant_id": _TENANT,
            "work_unit_slug": "2026-12-20-a-plan",
            "origin": "adopted",
            "created_by": "session:test",
        },
    }[table]


@pytest.mark.parametrize("table", _TABLES)
def test_the_row_each_refusal_starts_from_is_accepted(
    conn: Connection, table: str
) -> None:
    assert _insert(conn, table, **_valid_row(conn, table))


@pytest.mark.parametrize(
    ("table", "over", "constraint"),
    [(table, *case) for table, cases in _REFUSALS.items() for case in cases],
)
def test_check_refuses(
    conn: Connection, table: str, over: dict[str, object], constraint: str
) -> None:
    row = _valid_row(conn, table)
    _refused(conn, f"ck_{table}_{constraint}", table, **{**row, **over})


def test_a_legacy_verdict_keeps_its_claim_and_an_unlabelled_fit(
    conn: Connection,
) -> None:
    row = _verdict_row(_run(conn, origin="legacy", mode="topic"), _subject(conn))
    assert _insert(
        conn,
        _VERDICTS,
        **{
            **row,
            "origin": "legacy",
            "ring": "caution",
            "rationale": "Skip",
            "legacy_action": "Skip",
            "legacy_claim": "claimed integrated, unverified",
            "fit_score": None,
        },
    )


def test_an_unreported_run_field_reads_unknown_not_empty(conn: Connection) -> None:
    run = _run(conn, lens_id=None, mode="maintenance")
    row = conn.execute(
        text(
            "SELECT unknown_reads, lens_proposals, counts, finished_at, verification "
            "FROM coord.improvement_runs WHERE run_id = :r"
        ),
        {"r": run},
    ).one()
    assert tuple(row) == (None, None, None, None, "unverified")


@pytest.mark.parametrize(
    "key",
    [
        "gh:ory/kratos",
        "url:example.com/Path",
        "std:owasp-asvs@5.0.0",
        "product:Vendor/Name",
        "paper:10.1000/xyz",
        "self:qontinui",
    ],
)
def test_subject_key_grammar_accepts(conn: Connection, key: str) -> None:
    assert _subject(conn, canonical_key=key)


def test_adoption_names_its_initiative(conn: Connection) -> None:
    assert _insert(
        conn,
        _CANDIDATES,
        **_candidate_row(_run(conn)),
        state="adopted",
        initiative_id=_initiative(conn),
        decided_by="session:x",
        decided_at="2026-12-23T00:00:00Z",
    )


def test_registration_text_round_trips_to_its_digest(conn: Connection) -> None:
    digest = hashlib.sha256(_REGISTRATION_TEXT.encode()).hexdigest()
    initiative = _initiative(
        conn,
        registration_text=_REGISTRATION_TEXT,
        registration={"goals": []},
        registration_sha256=digest,
        registered_at="2026-12-23T00:00:00Z",
    )
    stored = conn.execute(
        text(
            "SELECT registration_text, encode(sha256(convert_to("
            "registration_text, 'UTF8')), 'hex') "
            "FROM coord.improvement_initiatives WHERE initiative_id = :i"
        ),
        {"i": initiative},
    ).one()
    assert tuple(stored) == (_REGISTRATION_TEXT, digest)


def test_no_row_can_reference_another_tenants_row(conn: Connection) -> None:
    run, subject = _run(conn), _subject(conn)
    other_run = _run(conn, tenant_id=_OTHER_TENANT)
    other_subject = _subject(conn, tenant_id=_OTHER_TENANT)
    other_initiative = _initiative(conn, tenant_id=_OTHER_TENANT)

    verdict = _verdict_row(run, subject)
    _refused(
        conn,
        "fk_improvement_verdicts_run",
        _VERDICTS,
        **{**verdict, "run_id": other_run},
    )
    _refused(
        conn,
        "fk_improvement_verdicts_subject",
        _VERDICTS,
        **{**verdict, "subject_id": other_subject},
    )
    candidate = _candidate_row(run)
    for column, constraint, value in (
        ("origin_run_id", "origin_run", other_run),
        ("last_run_id", "last_run", other_run),
        ("initiative_id", "initiative", other_initiative),
    ):
        _refused(
            conn,
            f"fk_improvement_candidates_{constraint}",
            _CANDIDATES,
            **{**candidate, column: value},
        )


def test_every_check_has_a_refusing_case(conn: Connection) -> None:
    """A CHECK no test refuses is a CHECK nobody has seen work."""
    declared = {
        str(name)
        for name in conn.execute(
            text(
                "SELECT c.conname FROM pg_constraint c "
                "JOIN pg_class t ON t.oid = c.conrelid "
                "JOIN pg_namespace n ON n.oid = t.relnamespace "
                "WHERE n.nspname = 'coord' AND c.contype = 'c' "
                "AND t.relname = ANY(:tables)"
            ),
            {"tables": list(_TABLES)},
        ).scalars()
    }
    exercised = {
        f"ck_{table}_{constraint}"
        for table, cases in _REFUSALS.items()
        for _, constraint in cases
    }
    assert declared == exercised


def test_downgrade_reverses_exactly_this_revision_and_reapplies(
    migrated: tuple[Engine, str],
) -> None:
    engine, url = migrated

    def coord_tables() -> set[str]:
        with engine.connect() as connection:
            return set(
                connection.execute(
                    text(
                        "SELECT table_name FROM information_schema.tables "
                        "WHERE table_schema = 'coord'"
                    )
                ).scalars()
            )

    before = coord_tables()
    with engine.begin() as connection:
        # Rows in every referencing table, so the drop order is exercised.
        run, subject = _run(connection), _subject(connection)
        _insert(connection, _VERDICTS, **_verdict_row(run, subject))
        _insert(
            connection,
            _CANDIDATES,
            **_candidate_row(run),
            initiative_id=_initiative(connection),
        )
    run_alembic(backend_root(), url, "downgrade", _PARENT)
    assert coord_tables() == before - set(_TABLES)
    run_alembic(backend_root(), url, "upgrade", _REVISION)
    assert coord_tables() == before
    assert all(table_exists(engine, "coord", table) for table in _TABLES)
