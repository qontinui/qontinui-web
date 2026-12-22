"""Regression tests for the coord column-drop guard.

Plan ``2026-09-03-coord-column-drop-guard-on-web-migrations``, Phase 2. The
gate is ``scripts/ci/check_coord_column_drops.py``; these tests pin the eight
cases the plan names plus the parser edges the design rests on:

1. ``pdtier_01`` VERBATIM (the 2026-08-27 incident, ``b888f351``) is a
   violation — and with no ``COORD_SCHEMA_DROPS`` the unresolved-placeholder
   violation fires BEFORE the manifest is consulted (no fetch is attempted).
2. The same fixture with the declaration appended is a violation naming both
   surfaces and the coord sha(s) that still read them.
3. A plain ``op.drop_column(..., schema="coord")`` on a read surface fails;
   on a surface nothing reads it passes.
4. A ``downgrade()``-only drop passes with no network call.
5. A ``project.*`` drop (web#805's shape) passes with no network call.
6. A fetch failure, ``main: null``, ``deployed: null`` or empty
   ``deployed.surfaces`` is exit 2 naming the half — UNKNOWN, never a pass —
   and a null half quotes its own ``<half>_unavailable_reason`` verbatim, or
   says "no reason served" when coord sent none (Phase 2b; peer plan
   ``2026-09-06-devops-coord-column-drop-guard-has-no-served-manifest`` §5a).
7. A ``*`` wildcard row on the dropped table is exit 2 naming the waiver —
   the file AND the reason its ``<file>: <reason>`` source carries.
8. web#1180's ``pdtier_03`` (the queued customer) against a manifest WITHOUT
   ``agent_writable`` passes — the guard is precise, not blanket. Its SQL is
   composed (``_RECONCILE_AND_DROP.format(table=table, ...)``), so the test
   appends the ``COORD_SCHEMA_DROPS`` declaration the gate demands; web#1180
   must carry the same line before this check becomes required.

Fixtures live under ``tests/fixtures/coord_column_drop_guard/`` as ``.py.txt``
so that nothing treats them as real revisions: the single-head gate scans only
``backend/alembic/versions/``, the schema-arg hook is scoped there too, and
ruff never sees a ``.txt``. Every test writes its fixture into ``tmp_path``.

No test touches the network. In-process tests inject a fetcher that FAILS the
test if called, or stub ``urlopen`` when the fetch itself is under test;
subprocess tests always pass ``--manifest-json``.
"""

from __future__ import annotations

import ast
import http.client
import io
import json
import re
import subprocess
import sys
import urllib.error
import urllib.request
from email.message import Message
from pathlib import Path

import pytest
import yaml

from tests.gate_lane_roster import (
    assert_docstring_names_every_lane,
    assert_lane_roster,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_CI = REPO_ROOT / "scripts" / "ci"
sys.path.insert(0, str(SCRIPTS_CI))

import check_coord_column_drops as guard  # noqa: E402

GUARD = SCRIPTS_CI / "check_coord_column_drops.py"
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "coord_column_drop_guard"
PDTIER_01 = FIXTURES / "pdtier_01_b888f351.py.txt"
PDTIER_03 = FIXTURES / "pdtier_03_web1180_e3dfb672.py.txt"

DEPLOYED_SHA = "a19f0586943ea1bed1558825765aa13b55be1b83"
MAIN_SHA = "4fe1a7c2d9b04e6f8a1c3e5d7b9f0a2c4e6d8b0f"

DECLARATION = (
    "\nCOORD_SCHEMA_DROPS: list[tuple[str, str]] = ["
    '("prompt_documents", "agent_writable"), '
    '("prompt_document_versions", "agent_writable")]\n'
)

HEADER = (
    '"""a revision"""\n'
    "from collections.abc import Sequence\n"
    "from alembic import op\n"
    'revision: str = "t01"\n'
    "down_revision: str | Sequence[str] | None = None\n"
    "branch_labels: str | Sequence[str] | None = None\n"
    "depends_on: str | Sequence[str] | None = None\n"
)


MAIN_NULL_REASON = "no snapshot ingested since boot"
DEPLOYED_NULL_REASON = (
    "BUILD_SHA is the build.rs fallback `unknown`, not a 40-hex sha; "
    "refusing to fabricate one"
)


def _manifest(
    *surfaces: tuple[str, str, str],
    main: list | None | str = "same",
    deployed_surfaces: list | None = None,
    deployed: str | None = "present",
    main_reason: str | None = MAIN_NULL_REASON,
    deployed_reason: str | None = DEPLOYED_NULL_REASON,
) -> dict:
    """The served shape of ``GET /coord/schema/read-surfaces`` (coord PR #2010).

    Both halves carry a sibling ``<half>_unavailable_reason`` key, null while
    the half is present. ``main=None`` / ``deployed=None`` serve that half null
    with the given reason; pass ``main_reason=None`` / ``deployed_reason=None``
    to serve the null half with NO reason beside it.
    """
    rows = [list(s) for s in surfaces]
    payload: dict = {
        "deployed_unavailable_reason": None,
        "main_unavailable_reason": None,
    }
    if deployed is None:
        payload["deployed"] = None
        payload["deployed_unavailable_reason"] = deployed_reason
    else:
        payload["deployed"] = {
            "build_sha": DEPLOYED_SHA,
            "built_at": "2026-09-03T10:38:12Z",
            "surfaces": rows if deployed_surfaces is None else deployed_surfaces,
        }
    if main == "same":
        payload["main"] = {
            "sha": MAIN_SHA,
            "pushed_at": "2026-09-03T11:00:00Z",
            "surfaces": rows,
        }
    elif main is None:
        payload["main"] = None
        payload["main_unavailable_reason"] = main_reason
    else:
        payload["main"] = {
            "sha": MAIN_SHA,
            "pushed_at": "2026-09-03T11:00:00Z",
            "surfaces": main,
        }
    return payload


READS_AGENT_WRITABLE = _manifest(
    ("prompt_documents", "agent_writable", "sql"),
    ("prompt_documents", "agent_write_tier", "sql"),
    ("prompt_document_versions", "agent_writable", "sql"),
    ("tasks", "id", "readiness_required"),
)
# Today's world after the coord read-removal deployed: the tier, not the bool.
READS_TIER_ONLY = _manifest(
    ("prompt_documents", "agent_write_tier", "sql"),
    ("prompt_document_versions", "agent_write_tier", "sql"),
    ("tasks", "id", "readiness_required"),
)


def _write(tmp_path: Path, name: str, source: str) -> Path:
    path = tmp_path / name
    path.write_text(source, encoding="utf-8")
    return path


def _write_manifest(tmp_path: Path, payload: dict) -> Path:
    path = tmp_path / "manifest.json"
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def _forbid_fetch(url: str) -> bytes:
    raise AssertionError(f"the gate fetched {url}; this case must stay offline")


def _fetch_of(payload: dict):
    def fetch(url: str) -> bytes:
        assert url == guard.DEFAULT_COORD_URL + guard.MANIFEST_ROUTE
        return json.dumps(payload).encode()

    return fetch


def _run(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(GUARD), *args],
        capture_output=True,
        text=True,
        check=False,
        cwd=REPO_ROOT,
    )


# ---------------------------------------------------------------------------
# 1-2. pdtier_01 — the incident, verbatim
# ---------------------------------------------------------------------------


def test_pdtier_01_verbatim_is_unresolved_and_never_reaches_the_manifest(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    fixture = _write(tmp_path, "pdtier_01.py", PDTIER_01.read_text(encoding="utf-8"))
    code = guard.main(["--files", str(fixture)], fetch=_forbid_fetch)
    assert code == guard.EXIT_VIOLATION
    captured = capsys.readouterr()
    assert "COORD_SCHEMA_DROPS" in captured.err
    assert "cannot resolve statically" in captured.err
    assert "'{table}'" in captured.err
    assert "manifest" not in captured.out


def test_pdtier_01_verbatim_fails_by_subprocess_even_with_a_manifest(
    tmp_path: Path,
) -> None:
    fixture = _write(tmp_path, "pdtier_01.py", PDTIER_01.read_text(encoding="utf-8"))
    manifest = _write_manifest(tmp_path, READS_AGENT_WRITABLE)
    result = _run("--files", str(fixture), "--manifest-json", str(manifest))
    assert result.returncode == 1, result.stdout + result.stderr
    assert "COORD_SCHEMA_DROPS" in result.stderr
    # Fired before the manifest was consulted: no manifest line on stdout.
    assert "manifest:" not in result.stdout


def test_pdtier_01_with_declaration_names_both_surfaces_and_the_shas(
    tmp_path: Path,
) -> None:
    fixture = _write(
        tmp_path,
        "pdtier_01.py",
        PDTIER_01.read_text(encoding="utf-8") + DECLARATION,
    )
    manifest = _write_manifest(tmp_path, READS_AGENT_WRITABLE)
    result = _run("--files", str(fixture), "--manifest-json", str(manifest))
    assert result.returncode == 1, result.stdout + result.stderr
    assert "coord.prompt_documents.agent_writable" in result.stderr
    assert "coord.prompt_document_versions.agent_writable" in result.stderr
    assert DEPLOYED_SHA in result.stderr
    assert MAIN_SHA in result.stderr
    assert "Land the coord change that stops reading" in result.stderr
    assert "/health" in result.stderr
    # The remedy names the route the `main` half actually comes from, not the
    # Redis-era "coord's CI re-pushes it" story.
    assert "/coord/schema/read-surfaces-snapshot" in result.stderr
    assert "coord's CI re-pushes" not in result.stderr


def test_the_violation_remedy_offers_the_downgrade_only_shape_honestly(
    tmp_path: Path,
) -> None:
    """The third remediation (peer plan Phase 5): a DROP that is the reversal of
    an ADD belongs inside downgrade(), which the gate does not scan — and the
    remedy says a green from that shape is not a checked drop."""
    fixture = _write(
        tmp_path,
        "pdtier_01.py",
        PDTIER_01.read_text(encoding="utf-8") + DECLARATION,
    )
    manifest = _write_manifest(tmp_path, READS_AGENT_WRITABLE)
    result = _run("--files", str(fixture), "--manifest-json", str(manifest))
    assert result.returncode == 1
    assert (
        "write the DROP literally inside `downgrade()`, which this gate does not\nscan"
        in result.stderr
    )
    assert 'not "a drop was checked"' in result.stderr


def test_pdtier_01_with_declaration_passes_once_coord_stopped_reading(
    tmp_path: Path,
) -> None:
    """The same drop is fine once neither coord half names the surface."""
    fixture = _write(
        tmp_path,
        "pdtier_01.py",
        PDTIER_01.read_text(encoding="utf-8") + DECLARATION,
    )
    manifest = _write_manifest(tmp_path, READS_TIER_ONLY)
    result = _run("--files", str(fixture), "--manifest-json", str(manifest))
    assert result.returncode == 0, result.stdout + result.stderr
    assert "OK: none of the 2 dropped surface(s)" in result.stdout


def test_report_only_downgrades_the_violation_but_still_reports_it(
    tmp_path: Path,
) -> None:
    fixture = _write(
        tmp_path,
        "pdtier_01.py",
        PDTIER_01.read_text(encoding="utf-8") + DECLARATION,
    )
    manifest = _write_manifest(tmp_path, READS_AGENT_WRITABLE)
    result = _run(
        "--files", str(fixture), "--manifest-json", str(manifest), "--report-only"
    )
    assert result.returncode == 0
    assert "coord.prompt_documents.agent_writable" in result.stderr
    assert "--report-only" in result.stdout


# ---------------------------------------------------------------------------
# The declaration is cross-checked, not trusted
# ---------------------------------------------------------------------------


def test_a_stale_declaration_naming_a_column_absent_from_the_module_fails(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    source = (
        PDTIER_01.read_text(encoding="utf-8")
        + '\nCOORD_SCHEMA_DROPS = [("prompt_documents", "no_such_column")]\n'
    )
    fixture = _write(tmp_path, "pdtier_01.py", source)
    code = guard.main(["--files", str(fixture)], fetch=_forbid_fetch)
    assert code == guard.EXIT_VIOLATION
    err = capsys.readouterr().err
    assert "'no_such_column'" in err
    assert "appears nowhere else in the module" in err


def test_a_declaration_cannot_launder_by_naming_only_a_docstring_mention(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """A name that appears only in prose is not a name the SQL drops."""
    source = (
        HEADER.replace('"""a revision"""', '"""mentions ghost_column in prose"""')
        + "_SQL = 'ALTER TABLE {table} DROP COLUMN {col}'\n"
        + "def upgrade() -> None:\n"
        + "    op.execute(_SQL.format(table='coord.prompt_documents', col='x'))\n"
        + "def downgrade() -> None:\n    pass\n"
        + 'COORD_SCHEMA_DROPS = [("prompt_documents", "ghost_column")]\n'
    )
    fixture = _write(tmp_path, "r.py", source)
    code = guard.main(["--files", str(fixture)], fetch=_forbid_fetch)
    assert code == guard.EXIT_VIOLATION
    assert "'ghost_column'" in capsys.readouterr().err


def test_an_empty_declaration_does_not_assert_no_coord_drops(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    source = PDTIER_01.read_text(encoding="utf-8") + "\nCOORD_SCHEMA_DROPS = []\n"
    fixture = _write(tmp_path, "pdtier_01.py", source)
    code = guard.main(["--files", str(fixture)], fetch=_forbid_fetch)
    assert code == guard.EXIT_VIOLATION
    assert "is empty" in capsys.readouterr().err


def test_a_declaration_of_a_non_coord_table_is_rejected(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    source = (
        HEADER
        + "_T = 'project.pr_watch_state'\n"
        + "def upgrade() -> None:\n"
        + "    op.execute(f'ALTER TABLE {_T} DROP COLUMN authoring_session_id')\n"
        + "def downgrade() -> None:\n    pass\n"
        + 'COORD_SCHEMA_DROPS = [("project.pr_watch_state", "authoring_session_id")]\n'
    )
    fixture = _write(tmp_path, "r.py", source)
    code = guard.main(["--files", str(fixture)], fetch=_forbid_fetch)
    assert code == guard.EXIT_VIOLATION
    assert "not a coord.* table" in capsys.readouterr().err


def test_a_declaration_is_unioned_with_what_the_scan_resolved_itself(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """A declaration must not HIDE a literal drop elsewhere in the file."""
    source = (
        HEADER
        + "_SQL = 'ALTER TABLE {table} DROP COLUMN {col}'\n"
        + "def upgrade() -> None:\n"
        + "    op.execute(_SQL.format(table='coord.prompt_documents', col='x'))\n"
        + '    op.drop_column("tasks", "id", schema="coord")\n'
        + "def downgrade() -> None:\n    pass\n"
        + 'COORD_SCHEMA_DROPS = [("prompt_documents", "x")]\n'
    )
    fixture = _write(tmp_path, "r.py", source)
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(READS_AGENT_WRITABLE))
    assert code == guard.EXIT_VIOLATION
    err = capsys.readouterr().err
    assert "coord.tasks.id" in err
    assert "readiness_required" in err


# ---------------------------------------------------------------------------
# 3. plain op.drop_column
# ---------------------------------------------------------------------------


def _drop_column_revision(table: str, column: str, schema: str = "coord") -> str:
    return (
        HEADER
        + "def upgrade() -> None:\n"
        + f'    op.drop_column("{table}", "{column}", schema="{schema}")\n'
        + "def downgrade() -> None:\n"
        + f'    op.add_column("{table}", sa.Column("{column}", sa.Boolean()), '
        + f'schema="{schema}")\n'
    ).replace(
        "from alembic import op\n", "import sqlalchemy as sa\nfrom alembic import op\n"
    )


def test_plain_drop_column_on_a_read_surface_is_a_violation(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(READS_AGENT_WRITABLE))
    assert code == guard.EXIT_VIOLATION
    err = capsys.readouterr().err
    assert "coord.prompt_documents.agent_writable (op.drop_column)" in err
    assert DEPLOYED_SHA in err


def test_plain_drop_column_on_a_surface_nothing_reads_passes(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "scratch")
    )
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(READS_AGENT_WRITABLE))
    assert code == 0
    assert "OK: none of the 1 dropped surface(s)" in capsys.readouterr().out


def test_coord_qualified_table_name_counts_without_schema_kwarg(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    source = (
        HEADER
        + "def upgrade() -> None:\n"
        + '    op.drop_column("coord.prompt_documents", "agent_writable")\n'
        + "def downgrade() -> None:\n    pass\n"
    )
    fixture = _write(tmp_path, "r.py", source)
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(READS_AGENT_WRITABLE))
    assert code == guard.EXIT_VIOLATION
    assert "coord.prompt_documents.agent_writable" in capsys.readouterr().err


def test_deployed_only_reader_is_named_as_the_deployed_build(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """main stopped reading, the deployed build has not: still a violation,
    and the message says WHICH half."""
    payload = _manifest(
        ("prompt_documents", "agent_writable", "sql"),
        main=[["prompt_documents", "agent_write_tier", "sql"]],
    )
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(payload))
    assert code == guard.EXIT_VIOLATION
    err = capsys.readouterr().err
    assert f"deployed build {DEPLOYED_SHA}" in err
    assert f"main {MAIN_SHA}" not in err


# ---------------------------------------------------------------------------
# 4-5. no network when nothing in coord.* is dropped
# ---------------------------------------------------------------------------


def test_downgrade_only_drop_passes_with_no_network(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    source = (
        HEADER
        + "def upgrade() -> None:\n"
        + '    op.add_column("prompt_documents", sa.Column("agent_writable", sa.Boolean()), schema="coord")\n'
        + "def downgrade() -> None:\n"
        + '    op.drop_column("prompt_documents", "agent_writable", schema="coord")\n'
        + '    op.execute("ALTER TABLE coord.prompt_documents DROP COLUMN agent_writable")\n'
    ).replace(
        "from alembic import op\n", "import sqlalchemy as sa\nfrom alembic import op\n"
    )
    fixture = _write(tmp_path, "r.py", source)
    code = guard.main(["--files", str(fixture)], fetch=_forbid_fetch)
    assert code == 0
    assert "nothing to check against coord" in capsys.readouterr().out


def test_project_schema_drop_passes_with_no_network(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """web#805's shape: pr_shepherd_retire_01's raw SQL, on project.*."""
    real = (
        REPO_ROOT
        / "backend/alembic/versions/pr_shepherd_retire_01_drop_watch_state_shepherd_columns.py"
    )
    code = guard.main(["--files", str(real)], fetch=_forbid_fetch)
    assert code == 0
    out = capsys.readouterr().out
    assert "0 resolved coord.* DROP/RENAME site(s) and 0 unresolved" in out


def test_project_schema_op_calls_pass_even_with_a_dynamic_table(
    tmp_path: Path,
) -> None:
    """`schema="project"` settles it whatever the table expression is."""
    source = (
        HEADER
        + "_T = 'pr_watch_state'\n"
        + "def upgrade() -> None:\n"
        + '    op.drop_column(_T, "authoring_session_id", schema="project")\n'
        + '    op.drop_table(_T, schema="project")\n'
        + "def downgrade() -> None:\n    pass\n"
    )
    fixture = _write(tmp_path, "r.py", source)
    assert guard.main(["--files", str(fixture)], fetch=_forbid_fetch) == 0


def test_the_pr_that_ships_this_gate_drops_nothing(
    capsys: pytest.CaptureFixture[str],
) -> None:
    """The base-ref lane on this checkout: an empty in-scope diff is an honest
    pass, and no network is touched. If origin/main is absent the gate reports
    UNKNOWN (exit 2), never a violation — assert that split rather than
    assume the ref exists on every CI checkout."""
    code = guard.main(["--base-ref", "origin/main"], fetch=_forbid_fetch)
    captured = capsys.readouterr()
    if code == guard.EXIT_VACUOUS:
        assert "could not list changed revision files" in captured.err
    else:
        assert code == 0, captured.err
        assert "changed vs origin/main" in captured.out


# ---------------------------------------------------------------------------
# 6. the manifest is UNKNOWN unless both halves are usable
# ---------------------------------------------------------------------------


def test_fetch_failure_is_vacuous_not_a_pass(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    def failing(url: str) -> bytes:
        raise guard.ManifestUnavailableError(f"{url}: HTTP Error 404: Not Found")

    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    code = guard.main(["--files", str(fixture)], fetch=failing)
    assert code == guard.EXIT_VACUOUS
    err = capsys.readouterr().err
    assert "404" in err
    assert "UNKNOWN is not green" in err


def test_main_null_is_vacuous_and_quotes_the_reason(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    payload = _manifest(("prompt_documents", "agent_write_tier", "sql"), main=None)
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(payload))
    assert code == guard.EXIT_VACUOUS
    err = capsys.readouterr().err
    assert "`main` half of the manifest is null" in err
    assert f"`main_unavailable_reason`: {MAIN_NULL_REASON}" in err
    assert guard.NO_REASON_SERVED not in err


def test_main_null_remediation_is_the_ingest_route_not_the_redis_era_story(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """A null `main` is fixed by coord's snapshot ingest landing, not by
    dispatching a CI workflow — and the gate says it fails closed on purpose."""
    payload = _manifest(("prompt_documents", "agent_write_tier", "sql"), main=None)
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    assert guard.main(["--files", str(fixture)], fetch=_fetch_of(payload)) == (
        guard.EXIT_VACUOUS
    )
    err = capsys.readouterr().err
    assert "UNKNOWN is not green" in err
    assert "POST /coord/schema/read-surfaces-snapshot" in err
    assert "fails closed BY DESIGN" in err
    assert "serves `main.sha`" in err
    assert "dispatch coord's ci.yml" not in err
    assert "since its last boot" not in err
    # The `deployed` remediation must not fire for a null `main`.
    assert "BUILD_SHA" not in err


def test_main_null_with_no_reason_says_no_reason_served(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    payload = _manifest(
        ("prompt_documents", "agent_write_tier", "sql"), main=None, main_reason=None
    )
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(payload))
    assert code == guard.EXIT_VACUOUS
    err = capsys.readouterr().err
    assert "`main` half of the manifest is null" in err
    assert guard.NO_REASON_SERVED in err
    assert "`main_unavailable_reason`" in err  # named, so the reader knows the key


def test_deployed_null_is_vacuous_and_quotes_deployed_unavailable_reason(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Symmetric with `main` (peer plan §5a): the reason is read on the
    `deployed` key exactly as `main_unavailable_reason` is read on `main`."""
    payload = _manifest(("prompt_documents", "agent_write_tier", "sql"), deployed=None)
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(payload))
    assert code == guard.EXIT_VACUOUS
    err = capsys.readouterr().err
    assert "`deployed` half of the manifest is null" in err
    assert f"`deployed_unavailable_reason`: {DEPLOYED_NULL_REASON}" in err
    assert guard.NO_REASON_SERVED not in err
    # Its own remediation, not main's.
    assert "coord DEPLOY defect" in err
    assert "read-surfaces-snapshot" not in err


def test_deployed_null_with_no_reason_says_no_reason_served(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    payload = _manifest(
        ("prompt_documents", "agent_write_tier", "sql"),
        deployed=None,
        deployed_reason=None,
    )
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(payload))
    assert code == guard.EXIT_VACUOUS
    err = capsys.readouterr().err
    assert "`deployed` half of the manifest is null" in err
    assert guard.NO_REASON_SERVED in err
    assert "`deployed_unavailable_reason`" in err


@pytest.mark.parametrize("blank", ["", "   ", 42])
def test_a_blank_or_non_string_reason_counts_as_no_reason(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], blank: object
) -> None:
    payload = _manifest(
        ("prompt_documents", "agent_write_tier", "sql"),
        main=None,
        main_reason=blank,  # type: ignore[arg-type]
    )
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    assert guard.main(["--files", str(fixture)], fetch=_fetch_of(payload)) == (
        guard.EXIT_VACUOUS
    )
    err = capsys.readouterr().err
    assert guard.NO_REASON_SERVED in err
    # The quoted-verbatim form never appears for a value that is not a reason.
    assert "`main_unavailable_reason`: " not in err


def test_empty_deployed_surfaces_is_vacuous_naming_the_deployed_half(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    payload = _manifest(
        ("prompt_documents", "agent_write_tier", "sql"), deployed_surfaces=[]
    )
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(payload))
    assert code == guard.EXIT_VACUOUS
    err = capsys.readouterr().err
    assert "`deployed` half" in err
    assert "no surfaces at all" in err


@pytest.mark.parametrize(
    "raw",
    [
        b"<html>Bad Gateway</html>",
        b'{"deployed": "nope"}',
        b'{"deployed": {"build_sha": "short", "surfaces": [["a","b","c"]]}, "main": null}',
        b'{"deployed": {"build_sha": "'
        + DEPLOYED_SHA.encode()
        + b'", "surfaces": [["a","b"]]}, "main": null}',
    ],
)
def test_unparseable_or_malformed_manifest_is_vacuous(
    tmp_path: Path, raw: bytes
) -> None:
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    assert (
        guard.main(["--files", str(fixture)], fetch=lambda _url: raw)
        == guard.EXIT_VACUOUS
    )


def test_manifest_json_file_bypasses_the_network(tmp_path: Path) -> None:
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    manifest = _write_manifest(tmp_path, READS_AGENT_WRITABLE)
    code = guard.main(
        ["--files", str(fixture), "--manifest-json", str(manifest)], fetch=_forbid_fetch
    )
    assert code == guard.EXIT_VIOLATION


def test_missing_manifest_json_file_is_vacuous(tmp_path: Path) -> None:
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    code = guard.main(
        ["--files", str(fixture), "--manifest-json", str(tmp_path / "absent.json")],
        fetch=_forbid_fetch,
    )
    assert code == guard.EXIT_VACUOUS


# ---------------------------------------------------------------------------
# 6b. the null-`main` UNKNOWN names its precondition as a machine-readable
#     marker (plan 2026-09-13-a-machine-checkable-precondition-written-as-prose-
#     is-an-unregistered-gate, Phase 4), and no other path prints one
# ---------------------------------------------------------------------------

# Byte-for-byte the line qontinui-coord's `guard_rerun.rs` test fixture pins
# (`const MARKER`) and its allowlist admits for this guard.
COORD_MARKER_LINE = (
    'UNKNOWN-PENDING-PRECONDITION: {"kind":"sql_count",'
    '"query_id":"schema_read_surfaces_main_at_head","op":"gte","n":1}'
)

# The check-run name coord's `guard_rerun.rs` `GUARDS` table (added by
# qontinui-coord#2542) keys this guard on: entry `qontinui/qontinui-web` +
# `coord-column-drop-guard`. coord reads a job log for the marker ONLY on a
# failed check run with this exact name. Nothing ties this constant to coord
# mechanically; it is the web half of that cross-repo contract.
COORD_RERUN_CHECK_NAME = "coord-column-drop-guard"
_WORKFLOW = REPO_ROOT / ".github" / "workflows" / "coord-column-drop-guard.yml"

# Job keys that rename the check run away from the bare job id: `name:`
# replaces it, a `strategy.matrix` suffixes it with `(…)`, and a job-level
# `uses:` (a reusable workflow) prefixes it as `caller / callee`. A `strategy:`
# with no matrix renames nothing; it is refused whole on purpose, since a
# matrix added under an existing `strategy:` would otherwise slip past.
_RENAMING_JOB_KEYS = frozenset({"name", "strategy", "uses"})


def test_the_check_name_coord_reruns_on_is_the_workflow_job_id() -> None:
    """The marker is inert unless the check run carries coord's allowlisted name.

    A renamed check run would leave coord reading no log and registering no
    re-run gate, with nothing on either side going red. The ``web-protect-main``
    ruleset will register the same string once the check is made required, per
    the workflow's header.
    """
    jobs = yaml.safe_load(_WORKFLOW.read_text(encoding="utf-8"))["jobs"]
    # `_SCRIPT_REF` is defined with the lane-roster tests below.
    invoking = [
        job_id
        for job_id, job in jobs.items()
        if any(_SCRIPT_REF in str(step.get("run", "")) for step in job.get("steps", []))
    ]
    assert invoking == [COORD_RERUN_CHECK_NAME]
    renaming = _RENAMING_JOB_KEYS & jobs[COORD_RERUN_CHECK_NAME].keys()
    assert not renaming, (
        f"{sorted(renaming)} on this job renames its check run away from the "
        "string coord's guard_rerun GUARDS table matches"
    )


@pytest.fixture(autouse=True)
def _no_step_summary(monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep a CI run of this suite from writing into its OWN step summary."""
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)


_WORKFLOW_COMMAND = re.compile(r"^::(error|warning|notice)(?: [^:]*)?::")
_ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
_TIMESTAMP = re.compile(r"^\d{4}-\d{2}-\d{2}T\S*Z ")


def _as_job_log(text: str) -> list[str]:
    """The process's raw streams as the Actions job log shows them: the runner
    RENDERS a ``::error::msg`` workflow command as ``##[error]msg`` (and
    ``::warning …::`` as ``##[warning]``). Plain lines pass through."""
    return [
        _WORKFLOW_COMMAND.sub(lambda m: f"##[{m.group(1)}]", line)
        for line in text.splitlines()
    ]


def _coord_clean(line: str) -> str:
    """A model of coord's ``ci_baseline::clean_log_line``: strip ANSI escapes,
    GitHub's per-line timestamp and ONE leading ``##[error]``, then trim."""
    line = _TIMESTAMP.sub("", _ANSI.sub("", line), count=1)
    return line.removeprefix("##[error]").strip()


def _markers(text: str) -> list[str]:
    """Lines coord's ``parse_precondition_markers`` would take as a marker."""
    prefix = guard.PRECONDITION_MARKER_PREFIX.rstrip()
    cleaned = (_coord_clean(line) for line in _as_job_log(text))
    return [line for line in cleaned if line.startswith(prefix)]


def test_the_marker_model_matches_coords_normalisation() -> None:
    """Pin the helper against the shapes coord's own tests use."""
    decorated = f"2026-09-13T10:00:01.0Z \x1b[31m##[error]{COORD_MARKER_LINE}\x1b[0m"
    assert _markers(decorated) == [COORD_MARKER_LINE]
    assert _markers(f"::error::{COORD_MARKER_LINE}") == [COORD_MARKER_LINE]
    # A warning is not stripped, and a mid-sentence mention is not a marker.
    assert _markers(f"::warning title=x::{COORD_MARKER_LINE}") == []
    assert _markers(f"see {COORD_MARKER_LINE}") == []


def _main_null_payload() -> dict:
    return _manifest(("prompt_documents", "agent_write_tier", "sql"), main=None)


def test_main_null_prints_exactly_one_marker_equal_to_the_constant(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(_main_null_payload()))
    assert code == guard.EXIT_VACUOUS  # still UNKNOWN, still not green
    captured = capsys.readouterr()
    markers = _markers(captured.out + captured.err)
    assert markers == [COORD_MARKER_LINE]
    body = markers[0].removeprefix(guard.PRECONDITION_MARKER_PREFIX)
    assert json.loads(body) == guard.MAIN_AT_HEAD_PRECONDITION
    # The human sentence stays beside it.
    assert "serves `main.sha`" in captured.err


def test_main_null_marker_survives_a_real_process_and_its_log(
    tmp_path: Path,
) -> None:
    """The job log is the process's streams: run it as CI does, offline."""
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    manifest = _write_manifest(tmp_path, _main_null_payload())
    result = _run("--files", str(fixture), "--manifest-json", str(manifest))
    assert result.returncode == guard.EXIT_VACUOUS
    assert _markers(result.stdout + result.stderr) == [COORD_MARKER_LINE]


def test_main_null_on_actions_annotates_a_warning_and_writes_the_summary(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    summary = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    monkeypatch.setattr(guard._gate_lib, "ANNOTATIONS", True)
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(_main_null_payload()))
    assert code == guard.EXIT_VACUOUS
    err = capsys.readouterr().err
    assert _markers(err) == [COORD_MARKER_LINE]
    warnings = [
        line
        for line in err.splitlines()
        if line.startswith("::warning title=UNKNOWN-PENDING-PRECONDITION::")
    ]
    assert len(warnings) == 1
    assert "Not a violation." in warnings[0]
    # Never an ::error:: annotation for the pending precondition itself.
    assert not any(line.startswith("::error::UNKNOWN") for line in err.splitlines())
    written = summary.read_text(encoding="utf-8")
    assert written.startswith("UNKNOWN — pending precondition ")
    # Only what the guard knows: coord MAY re-run, once, not on candidates.
    assert written.rstrip().endswith(
        "coord may re-run this check once when it holds (not on merge-candidate "
        "refs; at most once per head). Not a violation."
    )
    assert "coord re-runs this check when it holds" not in written + err


def test_an_unwritable_step_summary_is_reported_and_is_not_a_second_marker(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A directory cannot be opened for append: the OSError fallback fires.
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(tmp_path))
    monkeypatch.setattr(guard._gate_lib, "ANNOTATIONS", True)
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(_main_null_payload()))
    assert code == guard.EXIT_VACUOUS
    err = capsys.readouterr().err
    fallback = [line for line in err.splitlines() if "cannot append to" in line]
    assert len(fallback) == 1
    assert _markers(fallback[0]) == []
    assert _markers(err) == [COORD_MARKER_LINE]


def test_both_halves_null_reports_deployed_and_prints_no_marker(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """`deployed` is read first, so it is the half named — and its condition
    has no coord predicate, so no marker (see the comment in parse_manifest)."""
    payload = _manifest(
        ("prompt_documents", "agent_write_tier", "sql"), main=None, deployed=None
    )
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(payload))
    assert code == guard.EXIT_VACUOUS
    err = capsys.readouterr().err
    assert "`deployed` half of the manifest is null" in err
    assert "`main` half of the manifest is null" not in err
    assert _markers(err) == []


Case = tuple[list[str], guard.Fetcher]


def _drop_args(
    tmp_path: Path, table: str, column: str, schema: str = "coord"
) -> list[str]:
    fixture = _write(tmp_path, "r.py", _drop_column_revision(table, column, schema))
    return ["--files", str(fixture)]


def _deployed_null(tmp_path: Path) -> Case:
    payload = _manifest(("prompt_documents", "agent_write_tier", "sql"), deployed=None)
    return _drop_args(tmp_path, "prompt_documents", "agent_writable"), _fetch_of(
        payload
    )


def _empty_deployed(tmp_path: Path) -> Case:
    payload = _manifest(
        ("prompt_documents", "agent_write_tier", "sql"), deployed_surfaces=[]
    )
    return _drop_args(tmp_path, "prompt_documents", "agent_writable"), _fetch_of(
        payload
    )


def _wildcard(tmp_path: Path) -> Case:
    payload = _manifest(
        ("prompt_documents", "agent_write_tier", "sql"),
        ("prompt_documents", "*", "unresolved_wildcard"),
    )
    return _drop_args(tmp_path, "prompt_documents", "scratch"), _fetch_of(payload)


def _fetch_fails(tmp_path: Path) -> Case:
    def failing(url: str) -> bytes:
        raise guard.ManifestUnavailableError(f"{url}: connection reset")

    return _drop_args(tmp_path, "prompt_documents", "agent_writable"), failing


def _route_absent(tmp_path: Path) -> Case:
    return _drop_args(tmp_path, "prompt_documents", "agent_writable"), _http_error(404)


def _violation(tmp_path: Path) -> Case:
    return _drop_args(tmp_path, "prompt_documents", "agent_writable"), _fetch_of(
        READS_AGENT_WRITABLE
    )


def _report_only(tmp_path: Path) -> Case:
    args, fetch = _violation(tmp_path)
    return [*args, "--report-only"], fetch


def _static_violation(tmp_path: Path) -> Case:
    fixture = _write(tmp_path, "p.py", PDTIER_01.read_text(encoding="utf-8"))
    return ["--files", str(fixture)], _forbid_fetch


def _no_coord_drop(tmp_path: Path) -> Case:
    return _drop_args(
        tmp_path, "prompt_documents", "agent_writable", schema="project"
    ), _forbid_fetch


@pytest.mark.parametrize(
    ("case", "expected"),
    [
        (_deployed_null, guard.EXIT_VACUOUS),
        (_empty_deployed, guard.EXIT_VACUOUS),
        (_wildcard, guard.EXIT_VACUOUS),
        (_fetch_fails, guard.EXIT_VACUOUS),
        (_route_absent, guard.EXIT_VACUOUS),
        (_violation, guard.EXIT_VIOLATION),
        (_report_only, 0),
        (_static_violation, guard.EXIT_VIOLATION),
        (_no_coord_drop, 0),
    ],
    ids=[
        "deployed-null",
        "empty-deployed",
        "wildcard",
        "fetch-fails",
        "route-absent-404",
        "violation",
        "report-only",
        "static-violation",
        "no-coord-drop",
    ],
)
def test_no_other_path_prints_a_marker(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
    case,
    expected: int,
) -> None:
    """coord's allowlist admits only the null-`main` predicate for this guard,
    so any other UNKNOWN printing one would be refused — and any other exit is
    no pending precondition at all. Annotations ON, so a stray ``::warning``
    or summary line is caught too."""
    summary = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    monkeypatch.setattr(guard._gate_lib, "ANNOTATIONS", True)
    args, fetch = case(tmp_path)
    assert guard.main(args, fetch=fetch) == expected
    captured = capsys.readouterr()
    assert _markers(captured.out + captured.err) == []
    assert "UNKNOWN-PENDING-PRECONDITION" not in captured.out + captured.err
    assert "::warning" not in captured.out + captured.err
    assert not summary.exists()


# ---------------------------------------------------------------------------
# 7. the wildcard waiver
# ---------------------------------------------------------------------------


def test_wildcard_row_on_the_dropped_table_is_vacuous_naming_the_waiver(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    payload = _manifest(
        ("prompt_documents", "agent_write_tier", "sql"),
        ("prompt_documents", "*", "unresolved_wildcard"),
    )
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "scratch")
    )
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(payload))
    assert code == guard.EXIT_VACUOUS
    err = capsys.readouterr().err
    assert "INTENTIONALLY_UNRESOLVED" in err
    assert "unresolved_wildcard" in err
    # A source with no `: <reason>` half is named as such, never invented.
    assert f"unresolved_wildcard — {guard.NO_REASON_SERVED}" in err


# The exact spelling coord PR #2010 serves for a wildcard row's source: the
# waiver's file, then `: `, then its reason (measured live 2026-09-07).
_LIVE_WILDCARD_SOURCE = (
    "routes_phase3.rs: format!-composed SQL with a non-const runtime "
    "placeholder — column set not statically resolvable"
)


def test_wildcard_waiver_names_the_file_and_the_reason(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Peer plan Phase 5: on a wildcard half, name the REASON, not just the file."""
    # deployed carries both waivers; main only the second — three lines, each
    # attributed to its half.
    payload = _manifest(
        ("prompt_documents", "agent_write_tier", "sql"),
        ("prompt_documents", "*", _LIVE_WILDCARD_SOURCE),
        ("prompt_documents", "*", "prompt_documents.rs: unqualified columns"),
        main=[["prompt_documents", "*", "prompt_documents.rs: unqualified columns"]],
    )
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "scratch")
    )
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(payload))
    assert code == guard.EXIT_VACUOUS
    err = capsys.readouterr().err
    assert "3 INTENTIONALLY_UNRESOLVED waiver(s)" in err
    assert (
        f"deployed build {DEPLOYED_SHA}: routes_phase3.rs — format!-composed SQL "
        "with a non-const runtime placeholder — column set not statically "
        "resolvable" in err
    )
    assert f"main {MAIN_SHA}: prompt_documents.rs — unqualified columns" in err
    assert guard.NO_REASON_SERVED not in err
    assert "coord's own reason" in err


def test_parse_manifest_splits_a_wildcard_source_into_file_and_reason() -> None:
    payload = _manifest(
        ("prompt_documents", "*", _LIVE_WILDCARD_SOURCE),
        ("tasks", "*", "tasks.rs"),
        main=[["tasks", "*", "tasks.rs: "]],
    )
    manifest = guard.parse_manifest(json.dumps(payload))
    assert manifest.wildcards["prompt_documents"] == [
        (
            f"deployed build {DEPLOYED_SHA}",
            "routes_phase3.rs",
            "format!-composed SQL with a non-const runtime placeholder — column "
            "set not statically resolvable",
        )
    ]
    # No `: ` at all, and a trailing `: ` with nothing after it, both mean no reason.
    assert manifest.wildcards["tasks"] == [
        (f"deployed build {DEPLOYED_SHA}", "tasks.rs", None),
        (f"main {MAIN_SHA}", "tasks.rs", None),
    ]


def test_a_concrete_read_wins_over_the_wildcard(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Both apply: the definite answer (violation) is reported, not UNKNOWN."""
    payload = _manifest(
        ("prompt_documents", "agent_writable", "sql"),
        ("prompt_documents", "*", "unresolved_wildcard"),
    )
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(payload))
    assert code == guard.EXIT_VIOLATION


def test_wildcard_on_another_table_does_not_matter(tmp_path: Path) -> None:
    payload = _manifest(
        ("prompt_documents", "agent_write_tier", "sql"),
        ("tasks", "*", "unresolved_wildcard"),
    )
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "scratch")
    )
    assert guard.main(["--files", str(fixture)], fetch=_fetch_of(payload)) == 0


# ---------------------------------------------------------------------------
# 8. the queued customer: pdtier_03 (web#1180) must pass
# ---------------------------------------------------------------------------


def test_pdtier_03_passes_against_a_manifest_without_agent_writable(
    tmp_path: Path,
) -> None:
    """Negative control. pdtier_03 composes its DROP through
    ``_RECONCILE_AND_DROP.format(table=table, legacy=...)``, so the fixture
    carries the ``COORD_SCHEMA_DROPS`` declaration the gate demands."""
    fixture = _write(
        tmp_path, "pdtier_03.py", PDTIER_03.read_text(encoding="utf-8") + DECLARATION
    )
    manifest = _write_manifest(tmp_path, READS_TIER_ONLY)
    result = _run("--files", str(fixture), "--manifest-json", str(manifest))
    assert result.returncode == 0, result.stdout + result.stderr
    assert "OK: none of the 2 dropped surface(s)" in result.stdout


def test_pdtier_03_without_the_declaration_is_told_to_add_it(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    fixture = _write(tmp_path, "pdtier_03.py", PDTIER_03.read_text(encoding="utf-8"))
    code = guard.main(["--files", str(fixture)], fetch=_forbid_fetch)
    assert code == guard.EXIT_VIOLATION
    assert "COORD_SCHEMA_DROPS" in capsys.readouterr().err


def test_pdtier_03_would_have_failed_while_coord_still_read_the_bool(
    tmp_path: Path,
) -> None:
    fixture = _write(
        tmp_path, "pdtier_03.py", PDTIER_03.read_text(encoding="utf-8") + DECLARATION
    )
    manifest = _write_manifest(tmp_path, READS_AGENT_WRITABLE)
    result = _run("--files", str(fixture), "--manifest-json", str(manifest))
    assert result.returncode == 1


# ---------------------------------------------------------------------------
# parser edges the design rests on
# ---------------------------------------------------------------------------


def _scan(source: str) -> guard.FileScan:
    return guard.scan_source(source, Path("r.py"))


def _pairs(scan: guard.FileScan) -> set[tuple[str, str]]:
    return {(d.table, d.column) for d in scan.drops}


def test_unreferenced_module_level_template_still_counts() -> None:
    scan = _scan(
        HEADER
        + '_UNUSED = "ALTER TABLE coord.prompt_documents DROP COLUMN agent_writable"\n'
        + "def upgrade() -> None:\n    pass\n"
        + "def downgrade() -> None:\n    pass\n"
    )
    assert _pairs(scan) == {("prompt_documents", "agent_writable")}


def test_helper_functions_are_on_the_upgrade_path() -> None:
    scan = _scan(
        HEADER
        + "def _tidy() -> None:\n"
        + '    op.drop_column("prompt_documents", "x", schema="coord")\n'
        + "def upgrade() -> None:\n    _tidy()\n"
        + "def downgrade() -> None:\n    pass\n"
    )
    assert _pairs(scan) == {("prompt_documents", "x")}


def test_docstrings_are_prose_not_sql() -> None:
    scan = _scan(
        '"""ALTER TABLE coord.prompt_documents DROP COLUMN agent_writable — history."""\n'
        + "from alembic import op\n"
        + "def upgrade() -> None:\n"
        + '    """DROP TABLE coord.tasks would be bad."""\n'
        + "def downgrade() -> None:\n    pass\n"
    )
    assert not scan.drops and not scan.unresolved


def test_pdtier_01_fstring_template_renders_with_single_brace_placeholders() -> None:
    scan = _scan(PDTIER_01.read_text(encoding="utf-8"))
    assert not scan.drops
    assert (
        len(scan.unresolved) == 2
    )  # _MIGRATE_AND_DROP_LEGACY, _UNMIGRATE_AND_DROP_TIER
    assert all(u.detail == "table token '{table}'" for u in scan.unresolved)
    assert scan.violations and "COORD_SCHEMA_DROPS" in scan.violations[-1]


@pytest.mark.parametrize(
    ("sql", "expected"),
    [
        ("ALTER TABLE coord.t DROP COLUMN a", {("t", "a")}),
        ("ALTER TABLE coord.t DROP a", {("t", "a")}),
        ("ALTER TABLE IF EXISTS ONLY coord.t DROP COLUMN IF EXISTS a", {("t", "a")}),
        ("ALTER TABLE coord.t DROP COLUMN a, DROP COLUMN b", {("t", "a"), ("t", "b")}),
        ('ALTER TABLE "coord"."t" DROP COLUMN "a"', {("t", "a")}),
        ("ALTER TABLE coord.t RENAME COLUMN a TO b", {("t", "a")}),
        ("ALTER TABLE coord.t RENAME a TO b", {("t", "a")}),
        ("ALTER TABLE coord.t RENAME TO u", {("t", "*")}),
        ("ALTER TABLE coord.t SET SCHEMA project", {("t", "*")}),
        ("DROP TABLE coord.t", {("t", "*")}),
        ("DROP TABLE IF EXISTS coord.t, coord.u", {("t", "*"), ("u", "*")}),
        # Not drops of a column/table:
        ("ALTER TABLE coord.t DROP CONSTRAINT ck", set()),
        ("ALTER TABLE coord.t ALTER COLUMN a DROP DEFAULT", set()),
        ("ALTER TABLE coord.t ALTER COLUMN a DROP NOT NULL", set()),
        ("ALTER TABLE coord.t RENAME CONSTRAINT a TO b", set()),
        ("DROP INDEX IF EXISTS coord.idx_t", set()),
        ("ALTER TABLE coord.t ADD COLUMN a TEXT", set()),
        # Not coord's:
        ("ALTER TABLE project.t DROP COLUMN a", set()),
        ("DROP TABLE project.t", set()),
        ("ALTER TABLE t DROP COLUMN a", set()),
        # Comments do not count:
        ("-- ALTER TABLE coord.t DROP COLUMN a\nSELECT 1", set()),
    ],
)
def test_raw_sql_shapes(sql: str, expected: set[tuple[str, str]]) -> None:
    scan = guard.FileScan(path=Path("r.py"))
    guard.scan_sql(sql, "r.py:1", scan)
    assert _pairs(scan) == expected
    assert not scan.unresolved


@pytest.mark.parametrize(
    "sql",
    [
        "ALTER TABLE {table} DROP COLUMN a",
        "ALTER TABLE coord.t DROP COLUMN {col}",
        "ALTER TABLE coord.t DROP COLUMN %s",
        "ALTER TABLE coord.t DROP COLUMN :col",
        "ALTER TABLE %(t)s DROP COLUMN a",
        "DROP TABLE {table}",
        "DROP COLUMN a",  # no ALTER TABLE in the same string names its table
    ],
)
def test_placeholders_are_unresolved(sql: str) -> None:
    scan = guard.FileScan(path=Path("r.py"))
    guard.scan_sql(sql, "r.py:1", scan)
    assert scan.unresolved, sql
    assert not scan.drops


def test_fstring_and_concatenation_operands_are_placeholders() -> None:
    scan = _scan(
        HEADER
        + "_T = 'coord.t'\n"
        + "def upgrade() -> None:\n"
        + '    op.execute(f"ALTER TABLE {_T} DROP COLUMN a")\n'
        + '    op.execute("ALTER TABLE " + _T + " DROP COLUMN b")\n'
        + '    op.execute("ALTER TABLE coord.t DROP COLUMN {}".format("c"))\n'
        + "def downgrade() -> None:\n    pass\n"
    )
    assert not scan.drops
    assert len(scan.unresolved) == 3


def test_op_alter_column_rename_and_rename_table_count() -> None:
    scan = _scan(
        HEADER
        + "def upgrade() -> None:\n"
        + '    op.alter_column("t", "a", new_column_name="b", schema="coord")\n'
        + '    op.alter_column("t", "c", nullable=False, schema="coord")\n'
        + '    op.rename_table("u", "v", schema="coord")\n'
        + '    op.drop_table("w", schema="coord")\n'
        + "def downgrade() -> None:\n    pass\n"
    )
    assert _pairs(scan) == {("t", "a"), ("u", "*"), ("w", "*")}


def test_op_call_with_dynamic_column_or_schema_is_unresolved() -> None:
    scan = _scan(
        HEADER
        + "_C = 'a'\n_S = 'coord'\n"
        + "def upgrade() -> None:\n"
        + '    op.drop_column("t", _C, schema="coord")\n'
        + '    op.drop_column("t", "b", schema=_S)\n'
        + "def downgrade() -> None:\n    pass\n"
    )
    assert not scan.drops
    assert len(scan.unresolved) == 2


def test_whole_table_drop_names_every_column_coord_reads(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    source = (
        HEADER
        + "def upgrade() -> None:\n"
        + '    op.drop_table("prompt_documents", schema="coord")\n'
        + "def downgrade() -> None:\n    pass\n"
    )
    fixture = _write(tmp_path, "r.py", source)
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(READS_AGENT_WRITABLE))
    assert code == guard.EXIT_VIOLATION
    err = capsys.readouterr().err
    assert "removes table coord.prompt_documents" in err
    assert "agent_writable" in err and "agent_write_tier" in err


def test_declared_whole_table_star_is_accepted() -> None:
    scan = _scan(
        HEADER
        + "_T = 'coord.prompt_documents'\n"
        + "def upgrade() -> None:\n"
        + '    op.execute(f"DROP TABLE {_T}")\n'
        + "def downgrade() -> None:\n    pass\n"
        + 'COORD_SCHEMA_DROPS = [("coord.prompt_documents", "*")]\n'
    )
    assert not scan.violations
    assert _pairs(scan) == {("prompt_documents", "*")}


# ---------------------------------------------------------------------------
# the lanes' contract
# ---------------------------------------------------------------------------


def test_unparseable_revision_is_vacuous(tmp_path: Path) -> None:
    fixture = _write(tmp_path, "r.py", "def upgrade(:\n")
    result = _run("--files", str(fixture))
    assert result.returncode == 2
    assert "cannot parse" in result.stderr


def test_missing_file_is_vacuous(tmp_path: Path) -> None:
    result = _run("--files", str(tmp_path / "absent.py"))
    assert result.returncode == 2


def test_unknown_base_ref_is_vacuous() -> None:
    result = _run("--base-ref", "refs/no/such/ref")
    assert result.returncode == 2
    assert "UNKNOWN, not a pass" in result.stderr


@pytest.mark.parametrize(
    "flag", ["--base-ref", "--files", "--manifest-json", "--coord-url", "--report-only"]
)
def test_the_flags_every_lane_relies_on_exist(flag: str) -> None:
    result = _run("--help")
    assert result.returncode == 0
    assert flag in result.stdout


def test_the_fixtures_are_the_recorded_revisions() -> None:
    """Sanity: the incident file and the queued customer are both present and
    are the composed-SQL shape the design was decided on."""
    pdtier_01 = PDTIER_01.read_text(encoding="utf-8")
    assert 'revision: str = "pdtier_01"' in pdtier_01
    assert "_MIGRATE_AND_DROP_LEGACY = f" in pdtier_01
    pdtier_03 = PDTIER_03.read_text(encoding="utf-8")
    assert 'revision: str = "pdtier_03"' in pdtier_03
    assert "_RECONCILE_AND_DROP.format(" in pdtier_03


# ---------------------------------------------------------------------------
# THE LANE ROSTER — who actually invokes this gate.
#
# Everything above tests what the gate COMPUTES. These two test how many places
# run it. That property is the one `a208240e2` falsified invisibly on a sibling
# gate: a fourth invocation of the ruff-parity gate was added while three
# separate places in the tree went on saying there were three, and nothing
# failed for 90 commits.
#
# Four lanes invoke this script, and the gate's own docstring says so:
#
#   * .github/workflows/coord-column-drop-guard.yml, step "Check coord.* drops
#     against coord's read contract (PR)" — the PR gate.
#   * .github/workflows/web-guards.yml, step "coord-column-drop-guard: Check coord.* drops against coord's read contract" — the
#     consolidated one-job guard lane (plan
#     2026-09-26-web-guard-workflows-are-thirteen-scheduling-slots-for-three-minutes-of-work),
#     running the same command beside the per-guard workflow until a
#     later phase of that plan deletes the per-guard file.
#   * .qontinui/ci.toml, step `coord-column-drop-guard` — the
#     runner-as-CI-node lane, invoking this same script rather than mirroring a
#     command string, so the two cannot drift. It relies on a runner checkout
#     already having `origin/main`, so the argv stays bare.
#   * .pre-commit-config.yaml — the shift-left lane, handed the changed
#     revision files as `--files`.
#
# Asserted BY POSITION (a YAML `run:`/`entry:` value, a TOML `command = [...]`
# element) rather than by "a tracked non-comment line naming the script", which
# does not generalise across this class — four such lines name
# `count_alembic_heads.py` and invoke none of it. The position rule needs no
# exclusion list, including for this file, which names the script throughout.
# ---------------------------------------------------------------------------

_SCRIPT_REF = "scripts/ci/check_coord_column_drops.py"

_DECLARED_LANES = frozenset(
    {
        ".github/workflows/coord-column-drop-guard.yml",
        ".github/workflows/web-guards.yml",
        ".pre-commit-config.yaml",
        ".qontinui/ci.toml",
    }
)


# ---------------------------------------------------------------------------
# The downgrade-only helper: an ADDITIVE revision is not a drop
#
# Plan 2026-09-06-devops-coord-column-drop-guard-has-no-served-manifest.
# web#1273 (fleet_res_tel_05) adds three columns and removes exactly those three
# in downgrade(), generating both from one column list. The DROP fragment lives
# in a helper `downgrade()` alone calls, so the scan saw an unresolved site,
# demanded a COORD_SCHEMA_DROPS declaration, and the declaration ACTIVATED the
# manifest phase against columns no deployed coord could be reading. Two arms
# below: the shape now passes, and a genuine drop still fails.
# ---------------------------------------------------------------------------

# `_drop_columns` is reached ONLY from downgrade(); `_add_columns` only from
# upgrade(). Neither ALTER TABLE nor DROP COLUMN shares a string literal, which
# is what makes the site unresolvable and drove the original declaration.
_ADDITIVE = (
    HEADER
    + '_TABLE = "coord.device_resource_samples"\n'
    + '_COLUMNS = (("disk_inodes_total", "BIGINT"), ("swap_shmem_bytes", "BIGINT"))\n'
    + "def _add_columns(table: str) -> str:\n"
    + '    adds = ", ".join(f"ADD COLUMN IF NOT EXISTS {n} {t}" for n, t in _COLUMNS)\n'
    + '    return f"ALTER TABLE {table} {adds}"\n'
    + "def _drop_columns(table: str) -> str:\n"
    + '    drops = ", ".join(f"DROP COLUMN IF EXISTS {n}" for n, _ in _COLUMNS)\n'
    + '    return f"ALTER TABLE {table} {drops}"\n'
    + "def upgrade() -> None:\n    op.execute(_add_columns(_TABLE))\n"
    + "def downgrade() -> None:\n    op.execute(_drop_columns(_TABLE))\n"
)


def test_a_helper_reached_only_from_downgrade_is_not_the_upgrade_path(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """ARM 1 — web#1273's shape passes, offline, with no declaration.

    `_forbid_fetch` is the assertion that matters as much as the exit code: an
    additive revision must never reach the manifest at all.
    """
    fixture = _write(tmp_path, "r.py", _ADDITIVE)
    assert guard.main(["--files", str(fixture)], fetch=_forbid_fetch) == 0
    out = capsys.readouterr().out
    assert "0 resolved coord.* DROP/RENAME site(s) and 0 unresolved" in out
    assert "nothing to check against coord" in out


def test_the_zero_drop_pass_says_what_it_does_not_prove(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """A green here is 'this revision drops nothing', never 'a drop was checked'."""
    fixture = _write(tmp_path, "r.py", _ADDITIVE)
    assert guard.main(["--files", str(fixture)], fetch=_forbid_fetch) == 0
    out = capsys.readouterr().out
    assert "NOT evidence that a drop was checked" in out
    assert "none was found in the upgrade path" in out
    assert "inside downgrade()" in out
    assert "is not scanned" in out


def test_a_genuine_upgrade_path_drop_still_fails(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """ARM 2 — the teeth. A real drop of a column coord reads is still exit 1.

    Paired with ARM 1 deliberately: a guard that stopped refusing everything by
    refusing nothing would be worse than the defect it replaced.
    """
    source = (
        HEADER
        + "def upgrade() -> None:\n"
        + '    op.drop_column("prompt_documents", "agent_writable", schema="coord")\n'
        + "def downgrade() -> None:\n    pass\n"
    )
    fixture = _write(tmp_path, "r.py", source)
    code = guard.main(["--files", str(fixture)], fetch=_fetch_of(READS_AGENT_WRITABLE))
    assert code == guard.EXIT_VIOLATION
    assert "which coord still reads" in capsys.readouterr().err


def test_a_helper_reached_from_BOTH_paths_stays_on_the_upgrade_path(
    tmp_path: Path,
) -> None:
    """The exclusion is reachability, not name-matching.

    One extra call from upgrade() and the same helper must be scanned again —
    otherwise the fix would be a hole rather than a correction.
    """
    source = (
        HEADER
        + "def _tidy() -> None:\n"
        + '    op.drop_column("prompt_documents", "agent_writable", schema="coord")\n'
        + "def upgrade() -> None:\n    _tidy()\n"
        + "def downgrade() -> None:\n    _tidy()\n"
    )
    scan = _scan(source)
    assert _pairs(scan) == {("prompt_documents", "agent_writable")}


def test_a_transitive_downgrade_only_chain_is_excluded() -> None:
    """downgrade() -> _outer() -> _inner(): the whole chain is downgrade code."""
    source = (
        HEADER
        + "def _inner(table: str) -> str:\n"
        + '    return f"DROP COLUMN IF EXISTS {table}"\n'
        + "def _outer(table: str) -> str:\n    return _inner(table)\n"
        + "def upgrade() -> None:\n    pass\n"
        + 'def downgrade() -> None:\n    op.execute(_outer("x"))\n'
    )
    scan = _scan(source)
    assert not scan.drops and not scan.unresolved


def test_a_chain_whose_TAIL_is_shared_with_upgrade_stays_scanned() -> None:
    """If upgrade() reaches the inner helper too, the inner helper counts."""
    source = (
        HEADER
        + "def _inner() -> None:\n"
        + '    op.drop_column("prompt_documents", "agent_writable", schema="coord")\n'
        + "def _outer() -> None:\n    _inner()\n"
        + "def upgrade() -> None:\n    _inner()\n"
        + "def downgrade() -> None:\n    _outer()\n"
    )
    assert _pairs(_scan(source)) == {("prompt_documents", "agent_writable")}


def test_a_downgrade_only_helper_named_anywhere_else_stays_scanned() -> None:
    """Conservatism: a mention in a module-level constant is enough to keep it.

    A helper reached by getattr / globals() / a dispatch table is never in the
    closure at all, so it is scanned; this pins the nearest observable case.
    """
    source = (
        HEADER
        + "def _tidy() -> None:\n"
        + '    op.drop_column("prompt_documents", "agent_writable", schema="coord")\n'
        + "_DISPATCH = (_tidy,)\n"
        + "def upgrade() -> None:\n    pass\n"
        + "def downgrade() -> None:\n    _tidy()\n"
    )
    assert _pairs(_scan(source)) == {("prompt_documents", "agent_writable")}


def test_a_revision_with_no_downgrade_is_unaffected() -> None:
    source = (
        HEADER
        + "def _tidy() -> None:\n"
        + '    op.drop_column("prompt_documents", "agent_writable", schema="coord")\n'
        + "def upgrade() -> None:\n    pass\n"
    )
    assert _pairs(_scan(source)) == {("prompt_documents", "agent_writable")}


# ---------------------------------------------------------------------------
# An unserved manifest route is a gate defect, not a revision defect
# ---------------------------------------------------------------------------


def test_the_manifest_route_is_in_coords_schema_family() -> None:
    """Peer plan §5c. The edge answers an unprefixed `/schema/...` 401 before
    coord's router sees it, so every real drop exited 2 for the wrong reason
    until the constant moved under `/coord/schema/*` beside `lifecycle`."""
    assert guard.MANIFEST_ROUTE == "/coord/schema/read-surfaces"
    assert guard.MAIN_INGEST_ROUTE == "/coord/schema/read-surfaces-snapshot"
    # --help and the docstring both name the served spelling, never the old one.
    result = _run("--help")
    assert guard.MANIFEST_ROUTE in result.stdout
    source = (REPO_ROOT / _SCRIPT_REF).read_text(encoding="utf-8")
    assert "<coord-url>/schema/read-surfaces" not in source


def test_an_unserved_route_now_names_the_build_that_predates_it(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The route HAS shipped (coord #2010); a 401 now means a stale build or a
    wrong host, and the text must not claim the coord half never shipped."""
    source = (
        HEADER
        + "def upgrade() -> None:\n"
        + '    op.drop_column("prompt_documents", "agent_writable", schema="coord")\n'
        + "def downgrade() -> None:\n    pass\n"
    )
    fixture = _write(tmp_path, "r.py", source)
    assert guard.main(["--files", str(fixture)], fetch=_http_error(401)) == (
        guard.EXIT_VACUOUS
    )
    errs = capsys.readouterr().err
    assert "coord PR #2010" in errs
    assert "has not shipped" not in errs


def _http_error(status: int):
    """A fetch that fails the way `fetch_manifest` fails on an HTTP error.

    `fetch_manifest` is what converts the `HTTPError` into a
    `ManifestUnavailableError` carrying the status; injecting a fetch that
    raised the raw `HTTPError` would test a seam `main()` never sees. The
    conversion itself is pinned by
    `test_fetch_manifest_records_the_http_status` below.
    """

    def fetch(url: str) -> bytes:
        raise guard.ManifestUnavailableError(
            f"{url}: HTTP Error {status}: nope", http_status=status
        )

    return fetch


def test_the_gate_names_itself_to_the_edge(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The edge refuses urllib's default agent, so a real drop could never pass.

    Enters through ``main()`` with its default fetch, as every lane does.
    """
    agents: list[str] = []

    def edge(request, timeout):  # noqa: ANN001, ARG001
        if isinstance(request, str):
            request = urllib.request.Request(request)
        # With no header of its own, urlopen would send "Python-urllib/3.x".
        agent = request.get_header("User-agent") or "Python-urllib/3.13"
        agents.append(agent)
        if agent.startswith("Python-urllib"):
            raise urllib.error.HTTPError(
                request.full_url, 403, "Forbidden", Message(), None
            )
        return io.BytesIO(
            json.dumps(_manifest(("sessions", "id", "sessions.rs"))).encode()
        )

    monkeypatch.setattr(guard.urllib.request, "urlopen", edge)
    fixture = _write(
        tmp_path, "r.py", _drop_column_revision("prompt_documents", "agent_writable")
    )
    assert guard.main(["--files", str(fixture)]) == 0
    assert agents == [guard.USER_AGENT]


def test_fetch_manifest_records_the_http_status(monkeypatch) -> None:
    """The status must survive the fetch, or `main()` cannot tell 401 from 503."""

    def boom(request, timeout):  # noqa: ANN001, ARG001
        raise urllib.error.HTTPError(request.full_url, 404, "nope", Message(), None)

    monkeypatch.setattr(guard.urllib.request, "urlopen", boom)
    with pytest.raises(guard.ManifestUnavailableError) as excinfo:
        guard.fetch_manifest("https://coord.example/schema/read-surfaces")
    assert excinfo.value.http_status == 404


def test_each_try_builds_its_own_request(monkeypatch: pytest.MonkeyPatch) -> None:
    """Behind an https proxy urlopen rewrites the Request it is given.

    A Request reused across tries would leave the third one on port 80.
    """
    seen: list[urllib.request.Request] = []

    def boom(request, timeout):  # noqa: ANN001, ARG001
        seen.append(request)
        raise TimeoutError("timed out")

    monkeypatch.setattr(guard.urllib.request, "urlopen", boom)
    monkeypatch.setattr(guard.time, "sleep", lambda _: None)
    with pytest.raises(guard.ManifestUnavailableError):
        guard.fetch_manifest("https://coord.example/schema/read-surfaces")
    assert len(seen) == guard.FETCH_TRIES
    assert len({id(request) for request in seen}) == guard.FETCH_TRIES


def test_a_refusal_quotes_who_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    """The edge's block and coord's own 403 differ only in the body."""

    def edge(request, timeout):  # noqa: ANN001, ARG001
        raise urllib.error.HTTPError(
            request.full_url,
            403,
            "Forbidden",
            Message(),
            io.BytesIO(b"error code: 1010\n"),
        )

    monkeypatch.setattr(guard.urllib.request, "urlopen", edge)
    with pytest.raises(guard.ManifestUnavailableError, match="error code: 1010"):
        guard.fetch_manifest("https://coord.example/schema/read-surfaces")


def test_a_refusal_cut_off_mid_body_is_still_a_refusal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A dropped connection must not turn UNKNOWN (exit 2) into a crash (exit 1)."""

    class CutOff(io.BytesIO):
        def read(self, *_: object) -> bytes:
            raise http.client.IncompleteRead(b"err")

    def edge(request, timeout):  # noqa: ANN001, ARG001
        raise urllib.error.HTTPError(
            request.full_url, 403, "Forbidden", Message(), CutOff()
        )

    monkeypatch.setattr(guard.urllib.request, "urlopen", edge)
    with pytest.raises(guard.ManifestUnavailableError) as excinfo:
        guard.fetch_manifest("https://coord.example/schema/read-surfaces")
    assert excinfo.value.http_status == 403


def test_a_manifest_cut_off_mid_body_is_unknown_not_a_crash(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The same dropped connection on a 200 is retried, then unavailable."""
    tries: list[int] = []

    class CutOff(io.BytesIO):
        def read(self, *_: object) -> bytes:
            tries.append(1)
            raise http.client.IncompleteRead(b"{")

    monkeypatch.setattr(guard.urllib.request, "urlopen", lambda *_, **__: CutOff())
    monkeypatch.setattr(guard.time, "sleep", lambda _: None)
    with pytest.raises(guard.ManifestUnavailableError) as excinfo:
        guard.fetch_manifest("https://coord.example/schema/read-surfaces")
    assert excinfo.value.http_status is None
    assert len(tries) == guard.FETCH_TRIES


def test_fetch_manifest_records_no_status_for_a_transport_failure(
    monkeypatch,
) -> None:
    """A timeout is not an HTTP status, and must not be reported as one."""

    def boom(request, timeout):  # noqa: ANN001, ARG001
        raise TimeoutError("timed out")

    monkeypatch.setattr(guard.urllib.request, "urlopen", boom)
    monkeypatch.setattr(guard.time, "sleep", lambda _: None)
    with pytest.raises(guard.ManifestUnavailableError) as excinfo:
        guard.fetch_manifest("https://coord.example/schema/read-surfaces")
    assert excinfo.value.http_status is None


@pytest.mark.parametrize("status", [401, 404])
def test_an_unserved_manifest_route_names_the_gate_not_the_revision(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], status: int
) -> None:
    """coord answers an UNROUTED path 401 and an existing one 403.

    Measured against controls on 2026-09-06. So a 401 here means the coord half
    never shipped — and the guard must say so instead of advising a declaration,
    which is what ACTIVATES the phase that cannot pass.
    """
    source = (
        HEADER
        + "def upgrade() -> None:\n"
        + '    op.drop_column("prompt_documents", "agent_writable", schema="coord")\n'
        + "def downgrade() -> None:\n    pass\n"
    )
    fixture = _write(tmp_path, "r.py", source)
    code = guard.main(["--files", str(fixture)], fetch=_http_error(status))
    assert code == guard.EXIT_VACUOUS
    errs = capsys.readouterr().err
    assert "does not SERVE" in errs
    assert "NO EDIT INSIDE THIS PR CAN FIX IT" in errs
    assert guard.DECLARATION_NAME in errs  # named, to be refused
    assert "2026-09-06-devops-coord-column-drop-guard" in errs


def test_a_transient_manifest_failure_keeps_the_original_advice(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """A 503 is coord being down, NOT the route being absent — different advice."""
    source = (
        HEADER
        + "def upgrade() -> None:\n"
        + '    op.drop_column("prompt_documents", "agent_writable", schema="coord")\n'
        + "def downgrade() -> None:\n    pass\n"
    )
    fixture = _write(tmp_path, "r.py", source)
    code = guard.main(["--files", str(fixture)], fetch=_http_error(503))
    assert code == guard.EXIT_VACUOUS
    errs = capsys.readouterr().err
    assert "does not SERVE" not in errs
    assert "UNKNOWN is not green" in errs


def test_the_unresolved_advice_warns_that_declaring_activates_the_manifest(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The remedy must stop being a trap.

    An unresolved site reached from upgrade() still demands a declaration — but
    the advice now says what a declaration COSTS while the route is unserved.
    """
    source = (
        HEADER
        + "def upgrade() -> None:\n"
        + '    op.execute(f"ALTER TABLE coord.{TBL} DROP COLUMN agent_writable")\n'
        + "def downgrade() -> None:\n    pass\n"
    ).replace("from alembic import op\n", 'TBL = "x"\nfrom alembic import op\n')
    fixture = _write(tmp_path, "r.py", source)
    assert guard.main(["--files", str(fixture)], fetch=_forbid_fetch) == (
        guard.EXIT_VIOLATION
    )
    errs = capsys.readouterr().err
    assert "ACTIVATES the manifest check" in errs
    assert "reached only from downgrade()" in errs


def _gate_docstring() -> str | None:
    """The gate's module docstring, read WITHOUT importing the gate.

    These gates are argv-only programs; `ast` never executes a line of one, and
    the sibling roster modules all read the same way.
    """
    source = (REPO_ROOT / _SCRIPT_REF).read_text(encoding="utf-8")
    return ast.get_docstring(ast.parse(source))


def test_the_lane_roster_is_exactly_the_declared_lanes() -> None:
    assert_lane_roster(_SCRIPT_REF, _DECLARED_LANES)


def test_the_scripts_docstring_names_every_lane() -> None:
    """The roster in prose must be the roster in the tree.

    The gate opens by naming its four lanes and what each is for. That prose is
    what a reader trusts instead of grepping, so a lane added without touching
    it leaves the script describing a shape the repo no longer has.
    """
    assert_docstring_names_every_lane(_gate_docstring(), _SCRIPT_REF, _DECLARED_LANES)


# ---------------------------------------------------------------------------
# An EDITED landed revision is judged by its delta (qontinui-web#1457)
# ---------------------------------------------------------------------------

_LANDED = (
    '"""landed revision"""\n'
    "from alembic import op\n\n"
    "def upgrade():\n"
    '    op.drop_column("sessions", "plan_slug", schema="coord")\n\n'
    "def downgrade():\n"
    "    pass\n"
)


def test_an_edit_that_adds_no_drop_to_a_landed_revision_is_not_rejudged(
    tmp_path: Path,
) -> None:
    """web#1457's shape: a landed drop revision gains only a SET LOCAL line."""
    edited = _LANDED.replace(
        "def upgrade():\n",
        "def upgrade():\n    op.execute(\"SET LOCAL lock_timeout = '5s'\")\n",
    )
    path = tmp_path / "rev.py"
    head = guard.scan_source(edited, path)
    base = guard.scan_source(_LANDED, path)
    assert [(d.table, d.column) for d in head.drops] == [("sessions", "plan_slug")]
    delta = guard.delta_scan(head, base, edited, _LANDED)
    assert delta.drops == []
    assert delta.unresolved == []
    assert delta.violations == []


def test_a_new_drop_added_to_a_landed_revision_is_still_judged(tmp_path: Path) -> None:
    """Mutation guard: the delta arm must not launder a drop the edit ADDS."""
    edited = _LANDED.replace(
        '    op.drop_column("sessions", "plan_slug", schema="coord")\n',
        '    op.drop_column("sessions", "plan_slug", schema="coord")\n'
        '    op.drop_column("sessions", "work_unit_slug", schema="coord")\n',
    )
    path = tmp_path / "rev.py"
    delta = guard.delta_scan(
        guard.scan_source(edited, path),
        guard.scan_source(_LANDED, path),
        edited,
        _LANDED,
    )
    assert [(d.table, d.column) for d in delta.drops] == [
        ("sessions", "work_unit_slug")
    ]


_LANDED_DECLARED = (
    '"""landed revision with a declared unresolved drop"""\n'
    "from alembic import op\n\n"
    'revision = "abc"\n'
    'down_revision = "xyz"\n\n'
    'COORD_SCHEMA_DROPS: list[tuple[str, str]] = [("sessions", "plan_slug")]\n\n'
    "def upgrade():\n"
    '    t, c = "sessions", "plan_slug"\n'
    '    op.execute(f"ALTER TABLE coord.{t} DROP COLUMN {c}")\n\n'
    "def downgrade():\n"
    "    pass\n"
)


def test_a_new_unresolved_site_under_an_unchanged_declaration_is_judged_whole(
    tmp_path: Path,
) -> None:
    """Review blocker: a second f-string drop the declaration silently covers."""
    edited = _LANDED_DECLARED.replace(
        '    op.execute(f"ALTER TABLE coord.{t} DROP COLUMN {c}")\n',
        '    op.execute(f"ALTER TABLE coord.{t} DROP COLUMN {c}")\n'
        '    t2, c2 = "sessions", "work_unit_slug"\n'
        '    op.execute(f"ALTER TABLE coord.{t2} DROP COLUMN {c2}")\n',
    )
    path = tmp_path / "rev.py"
    head = guard.scan_source(edited, path)
    delta = guard.delta_scan(
        head, guard.scan_source(_LANDED_DECLARED, path), edited, _LANDED_DECLARED
    )
    assert delta is head
    assert delta.drops


def test_a_rewritten_revision_identity_is_judged_whole(tmp_path: Path) -> None:
    """A landed file given a new revision id is a new migration that will run."""
    edited = _LANDED_DECLARED.replace('revision = "abc"', 'revision = "def"', 1)
    path = tmp_path / "rev.py"
    head = guard.scan_source(edited, path)
    delta = guard.delta_scan(
        head, guard.scan_source(_LANDED_DECLARED, path), edited, _LANDED_DECLARED
    )
    assert delta is head


def test_a_violation_the_edit_introduces_is_not_laundered(tmp_path: Path) -> None:
    """The edit removes the only other mention of the declared names, so the
    declaration cross-check now fails; the delta must not clear that."""
    edited = _LANDED_DECLARED.replace(
        '    t, c = "sessions", "plan_slug"\n', "    t, c = TABLE, COLUMN\n"
    )
    path = tmp_path / "rev.py"
    head = guard.scan_source(edited, path)
    base = guard.scan_source(_LANDED_DECLARED, path)
    assert head.violations and not base.violations
    assert guard.delta_scan(head, base, edited, _LANDED_DECLARED) is head


_LANDED_UNDECLARED = (
    '"""landed before the gate: an unresolved site and no declaration"""\n'
    "from alembic import op\n\n"
    "def upgrade():\n"
    '    t, c = "sessions", "plan_slug"\n'
    '    op.execute(f"ALTER TABLE coord.{t} DROP COLUMN {c}")\n\n'
    "def downgrade():\n"
    "    pass\n"
)


def test_a_line_shift_alone_keeps_a_landed_violation_out_of_the_verdict(
    tmp_path: Path,
) -> None:
    """Static violations compare up to line numbers: inserting a line above a
    landed revision's pre-existing violation is not a new violation."""
    edited = _LANDED_UNDECLARED.replace(
        "def upgrade():\n",
        "def upgrade():\n    op.execute(\"SET LOCAL lock_timeout = '5s'\")\n",
    )
    path = tmp_path / "rev.py"
    head = guard.scan_source(edited, path)
    base = guard.scan_source(_LANDED_UNDECLARED, path)
    assert head.violations and head.violations != base.violations
    delta = guard.delta_scan(head, base, edited, _LANDED_UNDECLARED)
    assert delta is not head
    assert delta.violations == []


def test_the_base_ref_lane_applies_the_delta_only_to_landed_files(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """main()'s wiring: a file present at the merge base is delta-judged and
    reported as such; an ADDED file (``base_source`` -> ``None``) is judged whole."""
    edited = _LANDED.replace(
        "def upgrade():\n",
        "def upgrade():\n    op.execute(\"SET LOCAL lock_timeout = '5s'\")\n",
    )
    landed = _write(tmp_path, "landed.py", edited)
    monkeypatch.setattr(guard, "changed_revision_files", lambda _ref: [landed])
    monkeypatch.setattr(guard, "merge_base", lambda _ref: "base-sha")
    monkeypatch.setattr(
        guard, "base_source", lambda _sha, path: _LANDED if path == landed else None
    )
    assert guard.main(["--base-ref", "origin/main"], fetch=_forbid_fetch) == 0
    out = capsys.readouterr().out
    assert "edited landed revision, judged by its delta; 1 drop(s)" in out
    # The verdict must not read as "drops nothing" when a landed drop was skipped.
    assert "this PR's edits ADD no drop" in out
    assert "1 drop(s) in edited landed revision(s) were judged when" in out

    added = _write(tmp_path, "added.py", _LANDED_UNDECLARED)
    monkeypatch.setattr(guard, "changed_revision_files", lambda _ref: [added])
    code = guard.main(["--base-ref", "origin/main"], fetch=_forbid_fetch)
    captured = capsys.readouterr()
    assert code == guard.EXIT_VIOLATION
    assert "cannot resolve statically" in captured.err
    assert "edited landed revision" not in captured.out
    assert "drop(s) in edited landed revision(s)" not in captured.out


def test_the_files_lane_never_consults_a_merge_base(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``--files`` has no base: it judges whole and must not resolve one."""

    def _no_merge_base(_ref: str) -> str:
        raise AssertionError("--files resolved a merge base")

    def _no_base_source(_sha: str, _path: Path) -> str:
        raise AssertionError("--files read a base-version source")

    monkeypatch.setattr(guard, "merge_base", _no_merge_base)
    monkeypatch.setattr(guard, "base_source", _no_base_source)
    fixture = _write(tmp_path, "rev.py", _LANDED_UNDECLARED)
    code = guard.main(["--files", str(fixture)], fetch=_forbid_fetch)
    assert code == guard.EXIT_VIOLATION


def test_an_ok_verdict_also_names_the_landed_drops_it_skipped(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """A PR that adds a checked drop AND edits a landed revision passes on the
    manifest path; the OK line must not hide the landed drop the delta skipped."""
    edited = _LANDED.replace(
        "def upgrade():\n",
        "def upgrade():\n    op.execute(\"SET LOCAL lock_timeout = '5s'\")\n",
    )
    landed = _write(tmp_path, "landed.py", edited)
    added = _write(
        tmp_path,
        "added.py",
        _LANDED.replace('"sessions", "plan_slug"', '"sessions", "unread_col"'),
    )
    monkeypatch.setattr(guard, "changed_revision_files", lambda _ref: [landed, added])
    monkeypatch.setattr(guard, "merge_base", lambda _ref: "base-sha")
    monkeypatch.setattr(
        guard, "base_source", lambda _sha, path: _LANDED if path == landed else None
    )
    code = guard.main(
        ["--base-ref", "origin/main"], fetch=_fetch_of(READS_AGENT_WRITABLE)
    )
    out = capsys.readouterr().out
    assert code == 0
    assert "OK: none of the 1 dropped surface(s)" in out
    assert "1 drop(s) in edited landed revision(s) were judged when" in out
