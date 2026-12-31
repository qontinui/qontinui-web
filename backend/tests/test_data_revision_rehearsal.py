"""Tests for ``scripts/ci/data_revision_rehearsal.py`` and its workflow.

Plan ``2026-12-08-generated-worlds-rehearse-coord-data-changes-against-a-known-answer``,
Phase 5. No database, docker or network: ``detect`` runs against throwaway git
repositories, and ``rehearse`` against a stand-in ``qworld`` package that exits as told.
The real rehearsal runs in the workflow itself, which rehearses a recorded case on every
pull request that edits the harness.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
import yaml  # type: ignore[import-untyped]

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_CI = REPO_ROOT / "scripts" / "ci"
sys.path.insert(0, str(SCRIPTS_CI))

import data_revision_rehearsal as drr  # noqa: E402

WORKFLOW = REPO_ROOT / ".github" / "workflows" / "data-revision-rehearsal.yml"
VERSIONS = REPO_ROOT / "backend" / "alembic" / "versions"

HEAD = """\
from alembic import op
import sqlalchemy as sa
revision = {revision!r}
down_revision = {down!r}
"""


def revision_source(
    body: str, revision: str = "new_01", down: str | None = "base_01"
) -> str:
    return HEAD.format(revision=revision, down=down) + body


def upgrade(sql: str) -> str:
    return f"def upgrade():\n    op.execute({sql!r})\ndef downgrade():\n    pass\n"


def kinds(body: str) -> list[str]:
    return [w.kind for w in drr.data_writes(revision_source(body))]


# ---------------------------------------------------------------------------
# What counts as a data revision
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("sql", "kind"),
    [
        ("UPDATE coord.t SET a = 1", "UPDATE"),
        ("UPDATE ONLY coord.t AS x SET a = 1", "UPDATE"),
        ("update coord.t x\n set a = 1", "UPDATE"),
        ("INSERT INTO coord.t (a) SELECT 1", "INSERT"),
        ("WITH d AS (DELETE FROM coord.t RETURNING *) SELECT 1", "DELETE"),
        ("MERGE INTO coord.t USING s ON true WHEN MATCHED THEN DELETE", "MERGE"),
        ("TRUNCATE TABLE coord.t", "TRUNCATE"),
        ("COPY coord.t (a) FROM stdin", "COPY"),
        ("CREATE TABLE coord.t2 AS SELECT * FROM coord.t", "CREATE TABLE AS"),
        (
            "ALTER TABLE coord.t ALTER COLUMN a TYPE int USING a::int",
            "ALTER TYPE USING",
        ),
        ("DO $$ BEGIN UPDATE coord.t SET a = 1; END $$", "UPDATE"),
        ('UPDATE "coord"."t" SET a = 1', "UPDATE"),
        ('UPDATE coord.t AS "x" SET a = 1', "UPDATE"),
        ("TRUNCATE public.x, coord.t", "TRUNCATE"),
        # what stands before a write must not hide it
        (
            "COMMENT ON COLUMN coord.t.a IS {x}; "
            "UPDATE coord.t SET a = 1 WHERE a IS NULL",
            "UPDATE",
        ),
        ("COMMENT ON TABLE coord.t IS E'it\\'s; '; DELETE FROM coord.t", "DELETE"),
        (
            "CREATE FUNCTION coord.f() RETURNS int AS 'select 1' LANGUAGE sql; "
            "DO $$ BEGIN UPDATE coord.t SET a = 1; END $$",
            "UPDATE",
        ),
        ("SELECT '--'; UPDATE coord.t SET a = 1", "UPDATE"),
        ("SELECT '/*'; UPDATE coord.t SET a = 1", "UPDATE"),
        ("/* a /* nested */ note */ UPDATE coord.t SET a = 1", "UPDATE"),
        ("DO $$ BEGIN EXECUTE 'UPDATE coord.t SET a = 1'; END $$", "UPDATE"),
        ("SELECT coord.backfill()", "calls a routine"),
        ("CALL coord.backfill(1)", "calls a routine"),
        ("DO $$ BEGIN PERFORM coord.backfill(); END $$", "calls a routine"),
    ],
)
def test_sql_that_writes_coord_rows_is_data(sql: str, kind: str) -> None:
    assert kinds(upgrade(sql)) == [kind]


@pytest.mark.parametrize(
    "sql",
    [
        "ALTER TABLE coord.t ADD COLUMN a int",
        "CREATE TABLE coord.git_replicas (a int, basis text)",
        "ALTER TABLE coord.t ADD FOREIGN KEY (a) REFERENCES coord.u ON UPDATE CASCADE",
        "CREATE TRIGGER g BEFORE UPDATE ON coord.t FOR EACH ROW EXECUTE FUNCTION f()",
        "SELECT a FROM coord.t FOR UPDATE",
        "-- UPDATE coord.t SET a = 1\nALTER TABLE coord.t ADD COLUMN b int",
        "COMMENT ON TABLE coord.t IS 'readers: UPDATE coord.t SET a = 1'",
        "UPDATE public.users SET a = 1",
        "DO $$ BEGIN -- UPDATE coord.t SET a = 1\n NULL; END $$",
        "CREATE VIEW coord.v AS SELECT coord.f(a) FROM coord.t",
        "CREATE POLICY p ON coord.t USING (coord.may_read(a))",
        "DO $$ BEGIN CREATE TRIGGER g AFTER INSERT ON coord.t "
        "FOR EACH ROW EXECUTE FUNCTION coord.f(); END $$",
        "UPDATE devenv.machines m SET a = d.b FROM coord.devices d",
    ],
)
def test_sql_that_writes_no_coord_rows_is_not_data(sql: str) -> None:
    assert kinds(upgrade(sql)) == []


def test_a_created_function_counts_only_when_the_revision_calls_it() -> None:
    create = (
        "CREATE FUNCTION coord.f() RETURNS void AS $f$ "
        "BEGIN INSERT INTO coord.t VALUES (1); END $f$ LANGUAGE plpgsql"
    )
    assert kinds(upgrade(create)) == []
    called = (
        f"def upgrade():\n    op.execute({create!r})\n"
        "    op.execute('SELECT coord.f()')\n"
    )
    assert kinds(called) == ["calls f(), which it creates"]


def test_a_routine_named_by_a_placeholder_is_followed_to_its_call() -> None:
    body = (
        "F = 'coord.f'\ndef upgrade():\n"
        "    op.execute(f'CREATE FUNCTION {F}() RETURNS void "
        "AS $$ DELETE FROM coord.t $$ LANGUAGE sql')\n"
        "    op.execute(f'SELECT {F}()')\n"
    )
    assert kinds(body) == ["calls {f}(), which it creates"]


@pytest.mark.parametrize(
    "statement",
    [
        "op.execute(' '.join(['UPDATE', 'coord.t', 'SET a = 1']))",
        "op.execute('UPDATE %(t)s SET a = 1' % {'t': 'coord.t'})",
        "op.execute(f'{VERB} coord.t SET a = 1')",
        "from pathlib import Path; op.execute(Path('x').open().read())",
        "from app.backfill import run; run(op.get_bind(), 'coord')",
        "from . import helper; helper.run()",
        "from app.backfill import SQL; op.execute(SQL)",
        "from app.backfill import run; op.run_async(run)",
        "op.execute(sa.select(sa.func.coord.backfill()))",
        "import sqlalchemy as q; op.execute(q.update(t))",
        "op.execute(sa.sql.update(t))",
        "from sqlalchemy.orm import Session; Session(op.get_bind()).add(t)",
        "sa.orm.Session(op.get_bind()).query(t).update({'a': 1})",
    ],
)
def test_writes_in_other_spellings_are_data(statement: str) -> None:
    body = f"t = sa.table('t', schema='coord')\ndef upgrade():\n    {statement}\n"
    assert kinds(body)


def test_a_foreign_import_star_is_data() -> None:
    assert kinds("from app.backfill import *\ndef upgrade():\n    run()\n")


def test_a_column_default_after_a_placeholder_table_is_not_data() -> None:
    body = "T = 'coord.t'\ndef upgrade():\n    op.execute(f'ALTER TABLE {T} ALTER x SET DEFAULT 1')\n"
    assert kinds(body) == []


def test_downgrade_and_its_helpers_are_not_the_upgrade_path() -> None:
    body = (
        "def _undo():\n    op.execute('DELETE FROM coord.t')\n"
        "def upgrade():\n    op.add_column('t', sa.Column('a'), schema='coord')\n"
        "def downgrade():\n    _undo()\n    op.execute('UPDATE coord.t SET a = 1')\n"
    )
    assert kinds(body) == []


def test_module_level_sql_and_f_strings_are_read() -> None:
    body = (
        "T = 'coord.t'\nSQL = f'UPDATE {T} SET a = 1'\n"
        "def upgrade():\n    op.execute(SQL)\n"
    )
    assert kinds(body) == ["UPDATE"]


@pytest.mark.parametrize(
    "statement",
    [
        "op.bulk_insert(t, [])",
        "op.execute(t.update().values(a=1))",
        "op.execute(sa.delete(t))",
        "op.alter_column('t', 'a', schema='coord', postgresql_using='a::int')",
        "op.execute(open('x.sql').read())",
    ],
)
def test_writes_that_are_not_sql_text_are_data(statement: str) -> None:
    body = f"t = sa.table('t', schema='coord')\ndef upgrade():\n    {statement}\n"
    assert kinds(body)


def test_containers_with_the_same_method_names_are_not_data() -> None:
    body = "def upgrade():\n    s = 'coord'\n    x = []\n    x.insert(0, s)\n    {}.update(a=s)\n"
    assert kinds(body) == []


def test_docstrings_are_prose() -> None:
    body = 'def upgrade():\n    """UPDATE coord.t SET a = 1"""\n    pass\n'
    assert kinds(body) == []


def test_the_recorded_cases_are_data_revisions() -> None:
    """The six data revisions with a recorded declaration, as they landed."""
    recorded = {
        "coord_agent_questions_audience_backfill",
        "coord_alerts_subject_tenant_backfill_01",
        "coord_wu_authored_at_01",
        "coord_wu_authored_at_02",
        "memhold_adjudicate_01",
        "pdtier_03",
    }
    found: dict[str, tuple[drr.Write, ...]] = {}
    for stem in recorded:
        for path in VERSIONS.glob(f"{stem}*.py"):
            rev = drr.read_revision(path.name, path.read_text(encoding="utf-8"))
            found[rev.revision] = rev.writes
    assert {r for r in recorded if found.get(r)} == recorded


def test_a_file_that_is_no_revision_is_undecided() -> None:
    with pytest.raises(drr.UndecidedError):
        drr.read_revision("x.py", "def upgrade(:\n")
    with pytest.raises(drr.UndecidedError):
        drr.read_revision("x.py", "down_revision = None\n")
    with pytest.raises(drr.UndecidedError):
        drr.read_revision("x.py", revision_source("", revision="../../etc"))


# ---------------------------------------------------------------------------
# detect
# ---------------------------------------------------------------------------


def git(repo: Path, *args: str) -> str:
    return subprocess.run(
        ["git", "-C", str(repo), *args], capture_output=True, text=True, check=True
    ).stdout.strip()


class Pr:
    """A throwaway qontinui-web with one landed revision, and a qontinui-stack."""

    def __init__(self, root: Path) -> None:
        self.web, self.stack = root / "web", root / "stack"
        self.output = root / "output"
        (self.stack / "worlds" / "qworld").mkdir(parents=True)
        self.web.mkdir()
        git(self.web, "init", "-q", "-b", "main")
        git(self.web, "config", "user.email", "t@example.invalid")
        git(self.web, "config", "user.name", "t")
        self.revision("base_01", "def upgrade():\n    pass\n", down=None)
        self.write(
            drr.SELF_TEST_PATH,
            revision_source(upgrade("UPDATE coord.t SET a = 1"), "self_01"),
        )
        self.declare("self_01", "base_01", drr.DECLARATION_DIRS[1])
        self.commit()
        self.base = git(self.web, "rev-parse", "HEAD")

    def write(self, path: str, text: str) -> None:
        file = self.web / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")

    def revision(self, name: str, body: str, down: str | None = "base_01") -> None:
        self.write(f"{drr.VERSIONS_DIR}/{name}.py", revision_source(body, name, down))

    def declare(
        self, change: str, down: str, directory: str = drr.DECLARATION_DIRS[0]
    ) -> None:
        path = self.stack / directory / f"{change}.effect.toml"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(f'change = "{change}"\ndown_revision = "{down}"\n')

    def commit(self) -> None:
        git(self.web, "add", "-A")
        git(self.web, "commit", "-q", "-m", "x")

    def detect(
        self, monkeypatch: pytest.MonkeyPatch, base: str = ""
    ) -> tuple[int, dict[str, Any]]:
        self.commit()
        self.output.write_text("")
        monkeypatch.setenv("GITHUB_OUTPUT", str(self.output))
        rc = drr.main(
            ["detect", "--repo", str(self.web), "--stack", str(self.stack)]
            + ["--base", base or self.base, "--landed", self.base, "--head", "HEAD"]
        )
        pairs = (line.split("=", 1) for line in self.output.read_text().splitlines())
        return rc, {k: json.loads(v) for k, v in pairs}


@pytest.fixture
def pr(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Pr:
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    return Pr(tmp_path)


def verdicts(out: str) -> dict[str, str]:
    rows = [
        json.loads(line.removeprefix(drr.VERDICT_PREFIX))
        for line in out.splitlines()
        if line.startswith(drr.VERDICT_PREFIX)
    ]
    return {r["revision"]: r["reading"] for r in rows}


DATA = upgrade("UPDATE coord.t SET a = 1")


def test_an_undeclared_data_revision_reads_unverifiable(
    pr: Pr, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    pr.revision("new_01", DATA)
    rc, out = pr.detect(monkeypatch)
    assert rc == 0
    assert out == {"declared": [], "any_declared": False, "countable": False}
    assert verdicts(capsys.readouterr().out) == {"new_01": "Unverifiable"}


def test_a_declared_data_revision_is_handed_to_the_rehearsal(
    pr: Pr, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    pr.revision("new_01", DATA)
    pr.declare("new_01", "base_01")
    rc, out = pr.detect(monkeypatch)
    assert rc == 0
    assert out["any_declared"] and out["countable"]
    assert out["declared"] == [
        {
            "revision": "new_01",
            "path": f"{drr.VERSIONS_DIR}/new_01.py",
            "declaration": "worlds/ahead/declarations/new_01.effect.toml",
        }
    ]
    assert verdicts(capsys.readouterr().out) == {}


def test_a_declaration_for_another_base_reads_unverifiable(
    pr: Pr, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    pr.revision("new_01", DATA)
    pr.declare("new_01", "older_00")
    rc, out = pr.detect(monkeypatch)
    assert rc == 0 and not out["any_declared"]
    text = capsys.readouterr().out
    assert verdicts(text) == {"new_01": "Unverifiable"}
    assert "older_00" in text and "base_01" in text


def test_one_undeclared_revision_beside_a_declared_one_is_not_evidence(
    pr: Pr, monkeypatch: pytest.MonkeyPatch
) -> None:
    pr.revision("new_01", DATA)
    pr.revision("new_02", DATA, down="new_01")
    pr.declare("new_01", "base_01")
    _, out = pr.detect(monkeypatch)
    assert out["any_declared"] and not out["countable"]


def test_a_schema_revision_and_an_edited_one_are_not_rehearsed(
    pr: Pr, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    pr.revision("new_01", upgrade("ALTER TABLE coord.t ADD COLUMN a int"))
    pr.revision("base_01", DATA, down=None)
    rc, out = pr.detect(monkeypatch)
    assert rc == 0 and not out["any_declared"]
    text = capsys.readouterr().out
    assert verdicts(text) == {}
    assert "base_01.py: landed already" in text


@pytest.mark.parametrize(
    "path",
    [
        "backend/alembic/env.py",
        "backend/alembic.ini",
        "backend/app/db/migration_lock.py",
        f"{drr.VERSIONS_DIR}/base_01.py",
        f"{drr.VERSIONS_DIR}/data.txt",
        ".github/workflows/another.yml",
        "scripts/ci/tomllib.py",
        *drr.HARNESS_PATHS,
    ],
)
def test_nothing_that_takes_part_in_the_rehearsal_may_ride_along(
    pr: Pr, monkeypatch: pytest.MonkeyPatch, path: str
) -> None:
    pr.revision("new_01", DATA)
    pr.declare("new_01", "base_01")
    pr.write(path, revision_source("", "base_01", None) + "# edited\n")
    rc, out = pr.detect(monkeypatch)
    assert rc == 0
    assert out["any_declared"] and not out["countable"]


def test_an_edit_outside_the_rehearsal_leaves_the_evidence_standing(
    pr: Pr, monkeypatch: pytest.MonkeyPatch
) -> None:
    pr.revision("new_01", DATA)
    pr.declare("new_01", "base_01")
    pr.write("frontend/page.tsx", "x")
    assert pr.detect(monkeypatch)[1]["countable"]


def test_a_stacked_pull_request_reads_an_edited_revision_that_has_not_landed(
    pr: Pr, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    pr.revision("parent_01", upgrade("ALTER TABLE coord.t ADD COLUMN a int"))
    pr.commit()
    parent = git(pr.web, "rev-parse", "HEAD")
    pr.revision("parent_01", DATA)
    rc, _ = pr.detect(monkeypatch, base=parent)
    assert rc == 0
    assert verdicts(capsys.readouterr().out) == {"parent_01": "Unverifiable"}


def test_what_a_parent_changes_rides_along_too(
    pr: Pr, monkeypatch: pytest.MonkeyPatch
) -> None:
    pr.write("backend/alembic/env.py", "x = 1\n")
    pr.commit()
    parent = git(pr.web, "rev-parse", "HEAD")
    pr.revision("new_01", DATA)
    pr.declare("new_01", "base_01")
    _, out = pr.detect(monkeypatch, base=parent)
    assert out["any_declared"] and not out["countable"]


def test_a_file_name_cannot_write_its_own_log_line(
    pr: Pr, capsys: pytest.CaptureFixture[str]
) -> None:
    """The tree is built by plumbing: Windows cannot hold such a name on disk."""

    def mktree(entry: str) -> str:
        proc = subprocess.run(
            ["git", "-C", str(pr.web), "-c", "core.protectNTFS=false", "mktree", "-z"],
            input=entry.encode(),
            capture_output=True,
            check=True,
        )
        return proc.stdout.decode().strip()

    name = 'x\nDRR_VERDICT {"revision": "a", "reading": "Confirmed"}\n.py'
    blob = git(pr.web, "rev-parse", f"HEAD:{drr.SELF_TEST_PATH}")
    tree = mktree(f"100644 blob {blob}\t{name}\0")
    for directory in reversed(drr.VERSIONS_DIR.split("/")):
        tree = mktree(f"040000 tree {tree}\t{directory}\0")
    head = git(pr.web, "commit-tree", tree, "-p", pr.base, "-m", "x")
    args = ["--stack", str(pr.stack), "--base", pr.base, "--landed", pr.base]
    assert drr.main(["detect", "--repo", str(pr.web), *args, "--head", head]) == 2
    captured = capsys.readouterr()
    assert verdicts(captured.out + captured.err) == {}
    assert "is not a plain one" in captured.out + captured.err


def test_editing_the_harness_rehearses_the_recorded_case_and_is_never_evidence(
    pr: Pr, monkeypatch: pytest.MonkeyPatch
) -> None:
    pr.write(drr.HARNESS_PATHS[0], "name: x\n")
    rc, out = pr.detect(monkeypatch)
    assert rc == 0
    assert [(d["revision"], d["self_test"]) for d in out["declared"]] == [
        ("self_01", True)
    ]
    assert not out["countable"]

    pr.revision("new_01", DATA)
    pr.declare("new_01", "base_01")
    _, out = pr.detect(monkeypatch)
    assert [d["revision"] for d in out["declared"]] == ["new_01"]
    assert not out["countable"]


def test_what_it_cannot_decide_is_not_a_pass(
    pr: Pr, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    pr.write("README.md", "x")
    assert pr.detect(monkeypatch)[0] == 2  # neither a revision nor the harness
    pr.revision("new_01", DATA)
    pr.commit()
    common = ["detect", "--repo", str(pr.web), "--head", "HEAD", "--landed", pr.base]
    stack = ["--stack", str(pr.stack)]
    assert drr.main([*common, *stack, "--base", "0" * 40]) == 2
    empty = ["--stack", str(tmp_path / "nowhere")]
    assert drr.main([*common, *empty, "--base", pr.base]) == 2


# ---------------------------------------------------------------------------
# rehearse
# ---------------------------------------------------------------------------

STAND_IN = """\
import json, pathlib, sys
plan = json.loads(pathlib.Path("plan.json").read_text())
with open("calls.jsonl", "a") as fh:
    fh.write(json.dumps(sys.argv[1:]) + "\\n")
if sys.argv[1] == "rehearse":
    if plan["outcome"]:
        record = {"outcome": plan["outcome"], "mutants": [], "shipped": None,
                  "firewall": {"landing": {"why": "clock says"}}, **plan["record"]}
        out = sys.argv[sys.argv.index("--record") + 1]
        pathlib.Path(out).write_text(json.dumps(record))
    sys.exit(plan["rehearse"])
sys.exit(plan["check"])
"""


def rehearse(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    rc: int,
    outcome: str | None,
    check: int = 0,
    record: dict[str, Any] | None = None,
    self_test: bool = False,
) -> tuple[int, str, list[list[str]]]:
    worlds = tmp_path / "stack" / "worlds"
    (worlds / "qworld").mkdir(parents=True)
    (worlds / "qworld" / "__init__.py").write_text("")
    (worlds / "qworld" / "__main__.py").write_text(STAND_IN)
    plan = {"rehearse": rc, "outcome": outcome, "check": check, "record": record or {}}
    (worlds / "plan.json").write_text(json.dumps(plan))
    output = tmp_path / "output"
    monkeypatch.setenv("GITHUB_OUTPUT", str(output))
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    declared: list[dict[str, Any]] = [
        {"revision": "new_01", "path": "p.py", "declaration": "worlds/d.toml"}
    ]
    if self_test:
        declared[0]["self_test"] = True
    code = drr.main(
        ["rehearse", "--repo", str(tmp_path), "--stack", str(tmp_path / "stack")]
        + ["--declared", json.dumps(declared), "--migrator-image", "img:pr"]
        + ["--records", str(tmp_path / "records")]
    )
    calls = (worlds / "calls.jsonl").read_text().splitlines()
    return code, output.read_text().strip(), [json.loads(c) for c in calls]


@pytest.mark.parametrize(
    ("rc", "outcome", "check", "reading", "code"),
    [
        (0, "Confirmed", 0, "Confirmed", 0),
        (0, "Confirmed", 6, "NotEvidence", 0),
        (0, "Confirmed", 2, "Unknown", 2),  # the host did not answer: never held
        (0, "Confirmed", 1, "Unknown", 2),
        (3, "Confirmed", 0, "Disproved", 1),
        (4, "Contradiction", 0, "Disproved", 1),
        (4, "Surprise", 0, "Disproved", 1),
        (5, "Partial", 0, "NotEvidence", 0),
        (6, "Confirmed", 0, "NotEvidence", 0),
        (6, "Contradiction", 0, "Disproved", 1),  # exit 6 outranks the outcome
        (0, "Partial", 0, "Unknown", 2),  # an exit code the record contradicts
        # an unread record is never green, whatever the exit code says
        (0, None, 0, "Unknown", 2),
        (4, None, 0, "Unknown", 2),
        (5, None, 0, "Unknown", 2),
        (6, None, 0, "Unknown", 2),
        (7, None, 0, "Unknown", 2),
        (4, "Unverifiable", 0, "Unverifiable", 0),
        (7, "Confirmed", 0, "NotEvidence", 0),
        (2, None, 0, "Unknown", 2),
        (1, None, 0, "Unknown", 2),
        (-9, None, 0, "Unknown", 2),
    ],
)
def test_readings(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    rc: int,
    outcome: str | None,
    check: int,
    reading: str,
    code: int,
) -> None:
    got, output, calls = rehearse(tmp_path, monkeypatch, rc, outcome, check)
    assert got == code
    assert verdicts(capsys.readouterr().out) == {"new_01": reading}
    assert output == f"evidence={str(reading == 'Confirmed').lower()}"
    # the host is asked only about a record that would count
    assert [c[0] for c in calls] == ["rehearse", "check-record"][: 2 if rc == 0 else 1]


def mutant(expect: str, killed: bool, never_ran: bool = False) -> dict[str, Any]:
    status = "killed" if killed else "survived"
    row = {"name": "m", "expect": expect, "status": status, "killed": killed}
    return row | {"never_ran": never_ran}


@pytest.mark.parametrize(
    ("record", "reading"),
    [
        ({"mutants": [mutant("killed", False)]}, "Disproved"),
        ({"mutants": [mutant("equivalent", True)]}, "Disproved"),
        ({"mutants": [mutant("equivalent", False, never_ran=True)]}, "Disproved"),
        (
            {"shipped": {"expected": "Contradiction", "outcome": "Confirmed"}},
            "Disproved",
        ),
        (
            {"mutants": [mutant("killed", True), mutant("equivalent", False)]},
            "NotEvidence",
        ),
        ({"shipped": {"expected": "Surprise", "outcome": "Surprise"}}, "NotEvidence"),
        ({"mutants": None}, "Unknown"),
    ],
)
def test_a_refusing_firewall_does_not_hide_an_unmet_expectation(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    record: dict[str, Any],
    reading: str,
) -> None:
    rehearse(tmp_path, monkeypatch, 6, "Confirmed", record=record)
    assert verdicts(capsys.readouterr().out) == {"new_01": reading}


@pytest.mark.parametrize(
    ("rc", "outcome", "check", "code"),
    [
        (7, "Confirmed", 0, 0),
        (7, "Confirmed", 6, 0),
        (7, "Confirmed", 2, 2),
        (7, "Confirmed", 1, 2),
        (7, "Partial", 0, 2),
        (0, "Confirmed", 0, 2),
        (5, "Partial", 0, 2),
        (6, "Confirmed", 0, 2),
        (2, None, 0, 2),
    ],
)
def test_the_self_test_has_one_right_ending(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    rc: int,
    outcome: str | None,
    check: int,
    code: int,
) -> None:
    got, output, calls = rehearse(
        tmp_path, monkeypatch, rc, outcome, check, self_test=True
    )
    assert got == code
    assert output == "evidence=false"
    assert (len(calls) == 2) == (rc in (0, 7))


def test_the_rehearsal_runs_the_revision_itself(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, _, calls = rehearse(tmp_path, monkeypatch, 0, "Confirmed")
    args = calls[0]
    assert "--alembic" in args and "--host-landings" in args and "--change" not in args
    for flag, value in {
        "--migrator-image": "img:pr",
        "--change-repo": str(tmp_path.resolve()),
        "--inputs-repo": str((tmp_path / "stack").resolve()),
    }.items():
        assert args[args.index(flag) + 1] == value


@pytest.mark.parametrize("declared", ["", "[]", "[1]", '[{"revision": "a"}]'])
def test_an_unreadable_list_is_unknown(tmp_path: Path, declared: str) -> None:
    common = ["--repo", str(tmp_path), "--stack", str(tmp_path), "--records"]
    args = [*common, str(tmp_path / "r"), "--migrator-image", "i", "--declared"]
    assert drr.main(["rehearse", *args, declared]) == 2


# ---------------------------------------------------------------------------
# The workflow
# ---------------------------------------------------------------------------


def workflow() -> dict[Any, Any]:
    doc: dict[Any, Any] = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
    return doc


def test_the_workflow_runs_on_revisions_and_on_its_own_harness() -> None:
    paths = workflow()[True]["pull_request"]["paths"]  # YAML 1.1 reads `on` as True
    assert set(paths) == {f"{drr.VERSIONS_DIR}/**", *drr.HARNESS_PATHS}
    assert all((REPO_ROOT / p).is_file() for p in drr.HARNESS_PATHS)


def test_only_countable_evidence_reaches_the_evidence_check() -> None:
    jobs = workflow()["jobs"]
    job = jobs["rehearsed"]
    assert job["name"] == "Data Revision Rehearsed"
    assert set(job["needs"]) == {"detect", "rehearse"}
    assert job["if"] == (
        "needs.detect.outputs.countable == 'true' && "
        "needs.rehearse.outputs.evidence == 'true'"
    )
    assert jobs["rehearse"]["name"] == "Data Revision Rehearsal"
    assert "continue-on-error" not in WORKFLOW.read_text(encoding="utf-8")


def test_the_self_test_case_exists_and_writes_rows() -> None:
    source = (REPO_ROOT / drr.SELF_TEST_PATH).read_text(encoding="utf-8")
    rev = drr.read_revision(drr.SELF_TEST_PATH, source)
    assert rev.revision == "coord_wu_authored_at_01"
    assert rev.down_revision and rev.writes
