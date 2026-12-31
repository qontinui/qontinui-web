#!/usr/bin/env python3
"""Rehearse the coord data revisions a pull request adds, and say what is known of each.

THE single home of the logic of ``.github/workflows/data-revision-rehearsal.yml``.
Plan ``2026-12-08-generated-worlds-rehearse-coord-data-changes-against-a-known-answer``
(Phase 5). The rehearsal itself is qworld's (``qontinui-stack/worlds``): it builds a
generated world at the revision's base, applies the revision through alembic, and
compares the result with what the revision's effect declaration said beforehand.

Two verbs (and ``classify``, which prints what given revision files write):

``detect``
    Lists the revision files the pull request ADDS, classifies each one, and looks up
    its declaration in a qontinui-stack checkout. An added revision is

    * ``data``: its upgrade path writes rows of coord, or may (see "What counts");
    * ``schema``: it does not.

    A ``data`` revision with no usable declaration reads ``Unverifiable`` right there.
    An edited or deleted revision that is already on the default branch is not rehearsed,
    since alembic never runs a landed revision again; it is named in the output.

    When the pull request edits this harness (``HARNESS_PATHS``) and declares nothing of
    its own, it rehearses one recorded case (``SELF_TEST_PATH``), which must end exactly
    as recorded, so a broken harness goes red on the pull request that broke it.

``rehearse``
    Runs ``qworld rehearse --alembic --host-landings`` for one declared revision, then
    ``qworld check-record`` on the record, and maps the two exit codes to one reading.

The readings, and what each does to the job:

==================  =====================================================  ==========
reading             meaning                                                job
==================  =====================================================  ==========
``Confirmed``       Confirmed, admitted as evidence, and github.com holds  green, and
                    everything the record rests on                         EVIDENCE
``NotEvidence``     it ran and nothing contradicts the declaration, but    green
                    it does not count: Partial, a demonstration, not
                    admitted by the firewall, or refused by the host
``Unverifiable``    no declaration, or one for another base revision       green
``Disproved``       the change did something else than declared, or a      RED
                    listed mutant was not told apart from it
``Unknown``         the rehearsal or the host check did not answer         RED
==================  =====================================================  ==========

Green is therefore NOT evidence. The evidence signal is the separate check ``Data
Revision Rehearsed``, which runs (and so concludes ``success``) only when every data
revision of the pull request reads ``Confirmed`` and nothing else that differs from the
default branch runs inside the rehearsal (``IMAGE_PATHS``), and is skipped otherwise.

THAT CHECK IS NOT PROOF AGAINST ITS OWN PULL REQUEST. A ``pull_request`` workflow and
this script come from the pull request, which can edit either, or add another workflow
with a job of the same name. The conditions here stop accidents, not a forgery. Whoever
counts the check as evidence must establish, outside the pull request, that its diff
touches nothing under ``.github/workflows/`` or ``scripts/ci/`` (a new module there can
stand in for one this script imports), and nothing else in ``IMAGE_PATHS`` but the
declared revisions, and that the check run belongs to this workflow; ``qworld check-record`` on the uploaded record is the
independent half. The log is not a source: read the check run and the record.

Why an
undeclared revision is not red: coord holds a pull request on any failing check,
required or not, so red would block every data revision in the fleet. What a missing
rehearsal costs is decided by coord's escalate-evidence door, not here. Red is kept
for a change shown to be wrong and for a run that produced no answer.

What counts as a data revision
------------------------------
Read offline by AST; the module is never imported. The scan covers what
``check_coord_column_drops`` scans: the module minus ``downgrade()`` and minus the
helpers only it reaches. Docstrings are prose and are skipped, and so are ``COMMENT ON``
statements and the functions the revision only CREATES (a trigger's ``INSERT`` does not
run at upgrade), unless the revision also calls that function.

It is a ``data`` revision when the scan finds any of:

* ``UPDATE .. SET``, ``INSERT INTO``, ``DELETE FROM``, ``MERGE INTO``, ``TRUNCATE``,
  ``COPY .. FROM``, or ``CREATE TABLE .. AS`` in a string;
* ``op.bulk_insert``, or a SQLAlchemy ``insert`` / ``update`` / ``delete`` construct;
* a column type change with a ``USING`` expression, which rewrites every value;
* a call of a coord routine from a statement that runs (``SELECT coord.f()``, ``CALL``);
* a write it cannot see, because the revision reads a file, runs built code, opens an ORM
  session, or uses something imported from outside alembic, SQLAlchemy and the standard
  library.

and the write is not provably to another schema. A target whose schema cannot be read
counts as coord's when the revision names coord anywhere. Every doubt falls toward
``data``: a false ``Unverifiable`` is a line in a log, a missed data change is silence.

NOT covered: ``SELECT .. INTO``, a write to another schema even when it reads coord, a
column added with a ``server_default``, a dropped column (the column-drop guard's
subject), what a trigger does when an ``UPDATE`` fires it (the rehearsal sees that, this
scan does not), a routine called without the literal ``coord.`` before it, and SQL put
together where no one string shows its verb and target: by
``replace``, by appending to a variable, or from parts held in different names.

Exit codes: ``detect`` 0, or 2 when it could not decide. ``rehearse`` 0 for the green
readings, 1 for ``Disproved``, 2 for ``Unknown``. An unknown is never a pass
(``_gate_lib``).
"""

from __future__ import annotations

import argparse
import ast
import json
import os
import re
import subprocess
import sys
import tomllib
from dataclasses import asdict, dataclass
from pathlib import Path

# last, so that no file here can stand in for a standard module (the workflow runs
# ``python -P``, which keeps this directory from the front)
sys.path.append(str(Path(__file__).resolve().parent))

from _gate_lib import (  # noqa: E402
    ANNOTATIONS,
    EXIT_VACUOUS,
    EXIT_VIOLATION,
    err,
    note,
)
from check_coord_column_drops import (  # noqa: E402
    _body_without_docstring,
    _downgrade_only_helpers,
    _render,
)

VERSIONS_DIR = "backend/alembic/versions"
#: Where a declaration lives in qontinui-stack. ``ahead`` first: only a declaration
#: committed there, before its change, can count as evidence (``worlds/ahead/README.md``).
DECLARATION_DIRS = ("worlds/ahead/declarations", "worlds/coord/declarations")
#: The files whose edit could change a reading.
HARNESS_PATHS = (
    ".github/workflows/data-revision-rehearsal.yml",
    "scripts/ci/_gate_lib.py",
    "scripts/ci/check_coord_column_drops.py",
    "scripts/ci/data_revision_rehearsal.py",
)
#: What the pull request puts inside the migrator image (``migrator/Dockerfile``), where it
#: runs beside the revision and could change what the rehearsal sees: ``env.py`` alone runs
#: ``app.db`` code around every upgrade. All of ``app`` is meant: following its imports
#: would be a second thing to get wrong, and a data revision can travel without it. The
#: workflows are here because any of them can define a job of any name, and ``scripts/ci``
#: because this script imports from it.
IMAGE_PATHS = (
    ".github/workflows",
    "backend/alembic",
    "backend/alembic.ini",
    "backend/app",
    "scripts/ci",
)
#: A landed revision with a recorded declaration (``worlds/coord``). Its declaration came
#: after it, so its rehearsal is Confirmed as a demonstration: qworld exit 7.
SELF_TEST_PATH = f"{VERSIONS_DIR}/coord_wu_authored_at_01_work_units_authored_at.py"
#: The reading as one JSON line, for people and for searching logs. It is not evidence.
VERDICT_PREFIX = "DRR_VERDICT "

CONFIRMED = "Confirmed"
NOT_EVIDENCE = "NotEvidence"
UNVERIFIABLE = "Unverifiable"
DISPROVED = "Disproved"
UNKNOWN = "Unknown"
EXIT_OF = {
    CONFIRMED: 0,
    NOT_EVIDENCE: 0,
    UNVERIFIABLE: 0,
    DISPROVED: EXIT_VIOLATION,
    UNKNOWN: EXIT_VACUOUS,
}

_REVISION_ID = re.compile(r"[A-Za-z0-9_]{1,128}")
_PLAIN_PATH = re.compile(r"[A-Za-z0-9_./-]+")


class UndecidedError(Exception):
    """The gate could not decide. Exit 2, never a pass."""


# ---------------------------------------------------------------------------
# Is it a data revision?
# ---------------------------------------------------------------------------

_PART = r"(?:\"[^\"]+\"|(?:%\(\w+\)s|[\w{}$%:])+)"
_TABLE = rf"{_PART}(?:\s*\.\s*{_PART})?"
_NAME = rf"(?P<table>{_TABLE})"
_WRITES: tuple[tuple[str, re.Pattern[str]], ...] = tuple(
    (label, re.compile(pattern, re.IGNORECASE | re.DOTALL))
    for label, pattern in (
        # `FOR UPDATE`, `ON UPDATE CASCADE` and `BEFORE UPDATE ON t` carry no SET
        # after one table name and an optional alias. The verb may be a placeholder.
        (
            "UPDATE",
            rf"(?:\bUPDATE|\{{[^{{}}]*\}}(?!\s+ALTER\b))\s+(?:ONLY\s+)?{_NAME}(?:\s*\*)?"
            r"(?:\s+(?:AS\s+)?(?!SET\b)(?:\w+|\"[^\"]+\"))?\s+SET\b",
        ),
        ("INSERT", rf"\bINSERT\s+INTO\s+{_NAME}"),
        ("DELETE", rf"\bDELETE\s+FROM\s+(?:ONLY\s+)?{_NAME}"),
        ("MERGE", rf"\bMERGE\s+INTO\s+(?:ONLY\s+)?{_NAME}"),
        (
            "TRUNCATE",
            r"\bTRUNCATE\s+(?:TABLE\s+)?(?:ONLY\s+)?"
            rf"(?P<table>{_TABLE}(?:\s*,\s*{_TABLE})*)",
        ),
        ("COPY", rf"\bCOPY\s+{_NAME}\s*(?:\([^)]*\)\s*)?FROM\b"),
        (
            "CREATE TABLE AS",
            rf"\bCREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?{_NAME}"
            r"\s*(?:\([^)]*\)\s*)?\bAS\s+(?:SELECT|WITH|VALUES|TABLE|\()",
        ),
        (
            "ALTER TYPE USING",
            rf"\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?{_NAME}[^;]*?"
            r"\bTYPE\b[^;]*?\bUSING\b",
        ),
    )
)
_CREATED_ROUTINE = re.compile(
    r"\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s+(?P<name>[\w.\"{}]+)\s*\(",
    re.IGNORECASE,
)
_COMMENT_ON = re.compile(r"\s*COMMENT\s+ON\b", re.IGNORECASE)
_RUNS_EXPRESSIONS = re.compile(r"\s*(?:SELECT|CALL|WITH|DO|VALUES)\b", re.IGNORECASE)
#: ``coord.f(``, unless the word before it makes it a table with a column list or a
#: routine that is only named (``EXECUTE FUNCTION coord.f()`` in a trigger).
_COORD_CALL = re.compile(
    r"(?:\b(?P<before>\w+)\s+|(?<![\w.\"]))\"?coord\"?\s*\.\s*\"?(?P<name>\w+)\"?\s*\(",
    re.IGNORECASE,
)
_NAMED_NOT_CALLED = frozenset(
    {"copy", "exists", "function", "into", "on", "only", "procedure", "references"}
    | {"routine", "table", "view"}
)
_DOLLAR_TAG = re.compile(r"\$(?:[A-Za-z_]\w*)?\$")
#: ``table.insert()`` / ``sa.update(t)``. ``list.insert(0, x)`` and
#: ``dict.update(other)`` share the names, so the receiver or the arity decides.
_DML_NAMES = frozenset({"insert", "update", "delete"})
_OPAQUE_CALLS = frozenset({"open", "exec", "eval", "__import__"})
_OPAQUE_ATTRS = frozenset(
    {"open", "read_text", "read_bytes", "import_module", "exec_module", "run_path"}
)
_ORM_SESSIONS = frozenset({"Session", "sessionmaker", "scoped_session"})
#: Packages whose calls in a revision only build schema objects or log lines.
_KNOWN_PACKAGES = sys.stdlib_module_names | {
    "alembic",
    "fastapi_users_db_sqlalchemy",
    "pgvector",
    "sqlalchemy",
    "structlog",
}


@dataclass(frozen=True)
class Write:
    """One place the upgrade path writes rows, or may."""

    kind: str
    table: str
    line: int


def _schema_of(table: str) -> str | None:
    """The schema a table token names, lowercased; None when it names none we can read."""
    head, dot, _ = re.sub(r"\s", "", table).partition(".")
    schema = head.strip('"').lower()
    return schema if dot and re.fullmatch(r"\w+", schema) else None


def _statements(sql: str) -> list[tuple[str, bool]]:
    """(statement, whole) for each statement of one string, its comments removed. A ``;``,
    ``--`` or ``/*`` inside a literal is text. ``whole`` is False when a literal does not
    end, as in a string that is one piece of a statement."""
    out: list[tuple[str, bool]] = []
    text: list[str] = []
    whole, i = True, 0
    while i < len(sql):
        char = sql[i]
        tag = _DOLLAR_TAG.match(sql, i) if char == "$" else None
        if sql.startswith("--", i):
            end = sql.find("\n", i)
            i = len(sql) if end < 0 else end
            text.append(" ")
        elif sql.startswith("/*", i):
            depth, i = 1, i + 2
            while i < len(sql) and depth:
                step = {"/*": 1, "*/": -1}.get(sql[i : i + 2], 0)
                depth, i = depth + step, i + (2 if step else 1)
            text.append(" ")
        elif char == ";":
            out.append(("".join(text), whole))
            text, whole, i = [], True, i + 1
        elif tag:
            end = sql.find(tag[0], tag.end())
            whole = whole and end >= 0
            stop = len(sql) if end < 0 else end
            body = "; ".join(s for s, _ in _statements(sql[tag.end() : stop]))
            text.append(f"{tag[0]} {body} {tag[0]}")
            i = stop + len(tag[0])
        elif char in "'\"":
            escapes = char == "'" and re.search(r"(?<!\w)[eE]$", sql[max(0, i - 2) : i])
            j = i + 1
            while j < len(sql):
                if escapes and sql[j] == "\\":
                    j += 2
                elif sql[j] != char:
                    j += 1
                elif sql.startswith(char, j + 1):
                    j += 2
                else:
                    break
            whole = whole and j < len(sql)
            text.append(sql[i : j + 1])
            i = j + 1
        else:
            text.append(char)
            i += 1
    out.append(("".join(text), whole))
    return out


def _sql_writes(sql: str, line: int) -> tuple[list[Write], set[str], list[str]]:
    """The writes in one string, the routines it creates, and the statements left once
    those routines and any ``COMMENT ON`` are gone."""
    created: set[str] = set()
    rest: list[str] = []
    for statement, whole in _statements(sql):
        routine = _CREATED_ROUTINE.match(statement)
        if routine:
            created.add(routine["name"].replace('"', "").rsplit(".", 1)[-1].lower())
        if not whole or not (routine or _COMMENT_ON.match(statement)):
            rest.append(statement)
    writes = [
        Write(kind, re.sub(r"\s+", " ", table).strip(), line)
        for statement in rest
        for kind, pattern in _WRITES
        for m in pattern.finditer(statement)
        for table in (m["table"].split(",") if kind == "TRUNCATE" else [m["table"]])
    ]
    return writes, created, rest


def _root(node: ast.expr) -> str | None:
    """``a`` of ``a.b.c``; None when the chain starts at anything but a name."""
    while isinstance(node, ast.Attribute):
        node = node.value
    return node.id if isinstance(node, ast.Name) else None


@dataclass(frozen=True)
class Imports:
    sqlalchemy: frozenset[str]
    foreign: frozenset[str]


def _imports(nodes: list[ast.AST]) -> Imports:
    """The names bound to SQLAlchemy, and those bound to code this scan cannot vouch for."""
    names: dict[str, str] = {}
    for node in nodes:
        if isinstance(node, ast.Import):
            for alias in node.names:
                package = alias.name.split(".")[0]
                names[alias.asname or package] = package
        elif isinstance(node, ast.ImportFrom):
            package = "" if node.level else (node.module or "").split(".")[0]
            for alias in node.names:
                names[alias.asname or alias.name] = package
    return Imports(
        frozenset(n for n, package in names.items() if package == "sqlalchemy"),
        frozenset(n for n, package in names.items() if package not in _KNOWN_PACKAGES),
    )


def _call_writes(call: ast.Call, imports: Imports) -> list[Write]:
    func, line = call.func, call.lineno
    root = _root(func)
    if isinstance(func, ast.Name):
        if func.id in _OPAQUE_CALLS:
            return [Write(f"opaque {func.id}()", "", line)]
        if func.id in _DML_NAMES & imports.sqlalchemy:
            return [Write(f"sqlalchemy {func.id}()", "", line)]
        return []
    if not isinstance(func, ast.Attribute):
        return []
    if re.search(r"\bfunc\.coord\.\w+$", ast.unparse(func)):
        return [Write("calls a routine", f"coord.{func.attr}", line)]
    if func.attr == "bulk_insert":
        return [Write("op.bulk_insert", "", line)]
    if func.attr in _OPAQUE_ATTRS:
        return [Write(f"opaque .{func.attr}()", "", line)]
    if func.attr in _DML_NAMES:
        if root in imports.sqlalchemy or not (call.args or call.keywords):
            return [Write(f"sqlalchemy .{func.attr}()", "", line)]
    if func.attr == "alter_column" and any(
        k.arg == "postgresql_using" for k in call.keywords
    ):
        return [Write("alter_column USING", "", line)]
    return []


def _upgrade_nodes(tree: ast.Module) -> list[ast.AST]:
    """Every node of the upgrade path, docstrings and ``comment=`` text left out."""
    skipped = _downgrade_only_helpers(tree) | {"downgrade"}
    out: list[ast.AST] = []

    def walk(node: ast.AST) -> None:
        out.append(node)
        if isinstance(
            node, ast.Module | ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef
        ):
            body = _body_without_docstring(node.body)
            others = [c for c in ast.iter_child_nodes(node) if c not in node.body]
            children: list[ast.AST] = [*others, *body]
        elif isinstance(node, ast.JoinedStr):
            children = []  # rendered whole by the caller
        else:
            children = list(ast.iter_child_nodes(node))
        for child in children:
            if (
                isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef)
                and isinstance(node, ast.Module)
                and child.name in skipped
            ):
                continue
            if isinstance(child, ast.keyword) and child.arg == "comment":
                continue
            walk(child)

    walk(tree)
    return out


def _joined_strings(nodes: list[ast.AST]) -> list[tuple[str, int]]:
    """Each string of the upgrade path once. A ``"a" + b`` chain is read as one string
    (its parts too, which can only add a write, never hide one)."""
    texts: list[tuple[str, int]] = []
    for node in nodes:
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            texts.append((node.value, node.lineno))
        elif isinstance(node, ast.JoinedStr | ast.BinOp):
            rendered = _render(node)
            if rendered:
                texts.append((rendered, node.lineno))
        elif (  # " ".join(["UPDATE", "coord.t", "SET a = 1"])
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr == "join"
            and isinstance(node.func.value, ast.Constant)
            and isinstance(node.func.value.value, str)
            and len(node.args) == 1
            and isinstance(node.args[0], ast.List | ast.Tuple)
        ):
            parts = [_render(part) or "{_}" for part in node.args[0].elts]
            texts.append((node.func.value.value.join(parts), node.lineno))
    return texts


def data_writes(source: str) -> list[Write]:
    """The coord writes on a revision's upgrade path; empty for a schema-only revision."""
    tree = ast.parse(source)
    nodes = _upgrade_nodes(tree)
    imports = _imports(nodes)
    writes: list[Write] = []
    created: set[str] = set()
    remaining: list[tuple[str, int]] = []
    names_coord = False
    for text, line in _joined_strings(nodes):
        names_coord = names_coord or re.search(r"\bcoord\b", text) is not None
        found, routines, rest = _sql_writes(text, line)
        writes += found
        created |= routines
        remaining += ((statement, line) for statement in rest)
    for node in nodes:
        if isinstance(node, ast.Call):
            writes += _call_writes(node, imports)
        name = getattr(node, "id", None) or getattr(node, "attr", None)
        if isinstance(node, ast.Name) and name in imports.foreign:
            writes.append(Write(f"opaque {name}, imported", "", node.lineno))
        elif isinstance(node, ast.ImportFrom) and "*" in imports.foreign:
            if any(alias.name == "*" for alias in node.names):
                writes.append(Write("opaque import *", "", node.lineno))
        if isinstance(node, ast.Name | ast.Attribute) and name in _ORM_SESSIONS:
            writes.append(Write(f"opaque ORM {name}", "", node.lineno))
    # a routine this revision creates AND calls runs at upgrade, body included
    for name in sorted(created):
        called = re.compile(
            rf"\b(?:SELECT|PERFORM|CALL)\b.*?(?<!\w){re.escape(name)}\"?\s*\(",
            re.IGNORECASE | re.DOTALL,
        )
        hit = next((line for text, line in remaining if called.search(text)), None)
        if hit is not None:
            writes.append(Write(f"calls {name}(), which it creates", "", hit))
    for text, line in remaining:
        if not _RUNS_EXPRESSIONS.match(text):
            continue
        for call in _COORD_CALL.finditer(text):
            routine, before = call["name"].lower(), (call["before"] or "").lower()
            if routine not in created and before not in _NAMED_NOT_CALLED:
                writes.append(Write("calls a routine", f"coord.{routine}", line))

    def is_coords(write: Write) -> bool:
        schema = _schema_of(write.table)
        if schema is None:
            return names_coord or write.kind.startswith("opaque")
        return schema == "coord"

    unique = dict.fromkeys(w for w in writes if is_coords(w))
    return sorted(unique, key=lambda w: (w.line, w.kind, w.table))


# ---------------------------------------------------------------------------
# The pull request's revisions and their declarations
# ---------------------------------------------------------------------------


def _assigned(source: str, name: str) -> object:
    """The literal a module assigns to ``name`` at top level; raises when it has none."""
    for stmt in ast.parse(source).body:
        targets: list[ast.expr] = []
        value: ast.expr | None = None
        if isinstance(stmt, ast.Assign):
            targets, value = stmt.targets, stmt.value
        elif isinstance(stmt, ast.AnnAssign):
            targets, value = [stmt.target], stmt.value
        if value is not None and any(
            isinstance(t, ast.Name) and t.id == name for t in targets
        ):
            return ast.literal_eval(value)
    raise ValueError(f"no top-level {name} assignment")


@dataclass(frozen=True)
class Revision:
    path: str
    revision: str
    down_revision: str | None
    writes: tuple[Write, ...]


def read_revision(path: str, source: str) -> Revision:
    try:
        revision = _assigned(source, "revision")
        down = _assigned(source, "down_revision")
        writes = tuple(data_writes(source))
    except (SyntaxError, ValueError) as exc:
        raise UndecidedError(f"{path} cannot be read as a revision: {exc}") from None
    if not isinstance(revision, str) or not _REVISION_ID.fullmatch(revision):
        raise UndecidedError(f"{path} has the unusable revision id {revision!r}")
    # a merge revision's parents are a tuple: it has no single base to rehearse at
    return Revision(path, revision, down if isinstance(down, str) else None, writes)


def _git(repo: Path, *args: str) -> str:
    proc = subprocess.run(
        ["git", "-C", str(repo), *args], capture_output=True, text=True, check=False
    )
    if proc.returncode != 0:
        raise UndecidedError(f"git {args[0]} failed: {proc.stderr.strip()[-300:]}")
    return proc.stdout


def _changes(repo: Path, base: str, head: str, *paths: str) -> dict[str, str]:
    """path -> status letter, against the merge base. A rename is an add and a delete, so
    a renamed file is read as the new revision it may be."""
    out = _git(
        repo, "diff", "--name-status", "--no-renames", "-z", f"{base}...{head}", "--", *paths,
    )  # fmt: skip
    fields = out.split("\0")[:-1]
    return dict(zip(fields[1::2], fields[::2], strict=True))


def changed_revisions(
    repo: Path, base: str, landed: str, head: str
) -> tuple[list[str], list[str]]:
    """(revisions alembic has yet to run, the other changed ones). ``landed`` is the
    default branch: on a stacked pull request an edited revision may not be on it yet."""
    listed = _git(
        repo, "ls-tree", "-r", "-z", "--name-only", landed, "--", VERSIONS_DIR
    )
    on_default = set(listed.split("\0"))
    new: list[str] = []
    other: list[str] = []
    for path, status in _changes(repo, base, head, VERSIONS_DIR).items():
        if not path.endswith(".py") or path.endswith("/__init__.py"):
            continue
        if not _PLAIN_PATH.fullmatch(path):
            # printed as it is, a newline in it would start a line of its choosing
            raise UndecidedError(f"the revision file name {path!a} is not a plain one")
        done = status == "D" or (status != "A" and path in on_default)
        (other if done else new).append(path)
    return new, other


def find_declaration(stack: Path, rev: Revision) -> tuple[str | None, str]:
    """(path in qontinui-stack, "") of a usable declaration, or (None, why there is none).

    A declaration written for another ``down_revision`` is not run: the world would be
    built at the wrong base, and every revision between the two would be charged to this
    one as something it did without saying so."""
    if not (stack / "worlds" / "qworld").is_dir():
        raise UndecidedError(
            f"{stack} holds no worlds/qworld: not a qontinui-stack checkout"
        )
    for directory in DECLARATION_DIRS:
        path = stack / directory / f"{rev.revision}.effect.toml"
        if not path.is_file():
            continue
        where = f"{directory}/{path.name}"
        try:
            decl = tomllib.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise UndecidedError(
                f"qontinui-stack {where} cannot be read: {exc}"
            ) from None
        if decl.get("change") != rev.revision:
            return None, f"{where} declares {decl.get('change')!r}, not this revision"
        if rev.down_revision is None or decl.get("down_revision") != rev.down_revision:
            return None, (
                f"{where} was written for down_revision {decl.get('down_revision')!r}, "
                f"and this revision sits on {rev.down_revision!r}"
            )
        return where, ""
    return None, "qontinui-stack main holds no declaration for it"


# ---------------------------------------------------------------------------
# Reading a rehearsal
# ---------------------------------------------------------------------------


def judge(
    rehearse_rc: int, outcome: str | None, check_rc: int | None, broken: str = ""
) -> tuple[str, str]:
    """(reading, why) from qworld's exit codes (``worlds/README.md``, "rehearse exit codes").

    ``check_rc`` is None when the host check was not run; ``broken`` is the expectation the
    record shows was not met."""
    if rehearse_rc in (0, 3, 4, 5, 6, 7) and outcome is None:
        return (
            UNKNOWN,
            f"the rehearsal ended (exit {rehearse_rc}) but its record cannot be read",
        )
    if rehearse_rc == 4 and outcome == UNVERIFIABLE:
        return UNVERIFIABLE, "the rehearsal could not verify the declaration's effects"
    if rehearse_rc == 0:
        if outcome != CONFIRMED or broken:
            return (
                UNKNOWN,
                f"exit 0, but the record reads {outcome} {broken}".rstrip(),
            )
        if check_rc == 0:
            return (
                CONFIRMED,
                "Confirmed as evidence, and github.com holds what the record rests on",
            )
        if check_rc == 6:
            return (
                NOT_EVIDENCE,
                "Confirmed, but github.com refused an anchor of the record",
            )
        return (
            UNKNOWN,
            f"Confirmed, but github.com was not heard on its anchors (check-record exit {check_rc})",
        )
    if rehearse_rc == 3:
        return DISPROVED, broken or "a listed mutant was not told apart from the change"
    if rehearse_rc == 4:
        return (
            DISPROVED,
            f"the change did not do what was declared (outcome {outcome})",
        )
    if rehearse_rc == 5:
        return (
            NOT_EVIDENCE,
            "Partial: the record's caps say what the world could not show",
        )
    if rehearse_rc == 6:
        # the firewall outranks everything else in qworld's exit code, so read it here
        if outcome in ("Contradiction", "Failure", "Surprise"):
            return (
                DISPROVED,
                f"the change did not do what was declared (outcome {outcome})",
            )
        if broken:
            return DISPROVED, broken
        return (
            NOT_EVIDENCE,
            "the firewall does not admit it: the declaration is not shown to be independent",
        )
    if rehearse_rc == 7:
        return (
            NOT_EVIDENCE,
            "Confirmed as a demonstration only: the declaration was written after the change",
        )
    return UNKNOWN, f"the rehearsal did not produce an answer (exit {rehearse_rc})"


def judge_self_test(
    rehearse_rc: int, outcome: str | None, check_rc: int | None, broken: str = ""
) -> tuple[str, str]:
    """The recorded case has one right ending; any other is a fault of the harness."""
    if (rehearse_rc, outcome, broken) == (7, CONFIRMED, "") and check_rc in (0, 6):
        return NOT_EVIDENCE, (
            "self-test: the recorded case ended as recorded, and github.com answered "
            f"about its anchors (check-record exit {check_rc})"
        )
    return UNKNOWN, (
        "self-test: the recorded case should end with exit 7, Confirmed, and an answer from "
        f"github.com; it ended with exit {rehearse_rc}, {outcome}, check-record {check_rc} {broken}"
    ).rstrip()


def _escape(text: str) -> str:
    return text.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")


def announce(revision: str, reading: str, why: str, path: str = "") -> None:
    """Say one reading in the log, as an annotation, and in the job summary."""
    print(
        VERDICT_PREFIX
        + json.dumps({"revision": revision, "reading": reading, "why": why})
    )
    if ANNOTATIONS and reading != CONFIRMED:
        level = "error" if EXIT_OF[reading] else "warning"
        at = f"file={path}," if path else ""
        print(
            f"::{level} {at}title=Data revision {revision} reads {reading}::{_escape(why)}"
        )
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as fh:
            fh.write(f"- `{revision}` reads **{reading}**: {why}\n")


# ---------------------------------------------------------------------------
# The verbs
# ---------------------------------------------------------------------------


def _outputs(values: dict[str, str]) -> None:
    target = os.environ.get("GITHUB_OUTPUT")
    if target:
        with open(target, "a", encoding="utf-8") as fh:
            fh.writelines(f"{k}={v}\n" for k, v in values.items())


def cmd_detect(args: argparse.Namespace) -> int:
    added, other = changed_revisions(args.repo, args.base, args.landed, args.head)
    harness = _changes(args.repo, args.base, args.head, *HARNESS_PATHS)
    if not (added or other or harness):
        raise UndecidedError(
            f"neither a revision nor this harness differs between {args.base} and "
            f"{args.head}, and this workflow runs only when one does"
        )
    for path in other:
        note(
            f"{path}: landed already, edited or deleted here; alembic does not run it again, so it is not rehearsed"
        )
    declared: list[dict[str, str | bool]] = []
    data = 0
    for path in added:
        rev = read_revision(path, _git(args.repo, "show", f"{args.head}:{path}"))
        if not rev.writes:
            note(f"{path}: {rev.revision} writes no coord rows")
            continue
        data += 1
        note(f"{path}: {rev.revision} writes coord rows:")
        for write in rev.writes:
            note(f"  line {write.line}: {write.kind} {write.table}".rstrip())
        where, why = find_declaration(args.stack, rev)
        if where is None:
            announce(
                rev.revision, UNVERIFIABLE,
                f"{why}. Its effect on data was not rehearsed. How to declare one, before the change "
                "lands: qontinui-stack worlds/ahead/README.md", path,
            )  # fmt: skip
        else:
            declared.append(
                {"revision": rev.revision, "path": path, "declaration": where}
            )
    note(
        f"{len(added)} added revision(s), {data} writing coord rows, {len(declared)} declared"
    )
    # Measured from the default branch, so that what a stacked pull request's parents
    # change counts too. A path is printed escaped: it is the pull request's text.
    riders = sorted(
        _changes(args.repo, args.landed, args.head, *IMAGE_PATHS).keys()
        - {str(d["path"]) for d in declared}
    )
    countable = bool(declared) and len(declared) == data and not riders
    if riders:
        note(
            "no reading here is evidence: besides the declared revisions, "
            f"{len(riders)} changed file(s) take part in the rehearsal or its verdict, such as {riders[0]!a}"
        )
    if harness and not declared:
        rev = read_revision(
            SELF_TEST_PATH, _git(args.repo, "show", f"{args.head}:{SELF_TEST_PATH}")
        )
        where, why = find_declaration(args.stack, rev)
        if where is None or not rev.writes:
            raise UndecidedError(
                f"the self-test case {rev.revision} is not usable: {why}"
            )
        note(f"self-test: rehearsing the recorded case {rev.revision}")
        declared.append(
            {
                "revision": rev.revision,
                "path": SELF_TEST_PATH,
                "declaration": where,
                "self_test": True,
            }
        )
    _outputs({
        "declared": json.dumps(declared),
        "any_declared": str(bool(declared)).lower(),
        "countable": str(countable).lower(),
    })  # fmt: skip
    return 0


def _read_record(record: Path) -> tuple[str | None, str, str]:
    """(outcome, which listed expectations were not met, what the host's clock said). The
    outcome is None when the record cannot be read whole."""
    try:
        doc = json.loads(record.read_text(encoding="utf-8"))
        outcome = doc["outcome"]
        broken = [
            f"the mutant {m['name']!a} was expected {m['expect']} and is {m['status']}"
            for m in doc["mutants"]
            if m["never_ran"] or m["killed"] == (m["expect"] == "equivalent")
        ]
        shipped = doc["shipped"]
        if shipped is not None and shipped["outcome"] != shipped["expected"]:
            broken.append(
                f"the shipped file was expected {shipped['expected']} and is {shipped['outcome']}"
            )
        clock = ((doc.get("firewall") or {}).get("landing") or {}).get("why")
    except (OSError, ValueError, AttributeError, KeyError, TypeError):
        return None, "", ""
    return (
        outcome if isinstance(outcome, str) else None,
        "; ".join(broken)[:600],
        clock[:600] if isinstance(clock, str) else "",
    )


def _qworld(worlds: Path, *args: str) -> int:
    print("+ qworld " + " ".join(args), flush=True)
    return subprocess.run(
        [sys.executable, "-m", "qworld", *args], cwd=worlds, check=False
    ).returncode


def cmd_rehearse(args: argparse.Namespace) -> int:
    try:
        declared = json.loads(args.declared)
        todo = [
            (d["revision"], d["path"], d["declaration"], d.get("self_test") is True)
            for d in declared
        ]
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        raise UndecidedError(f"--declared is not detect's list: {exc}") from None
    if not todo:
        raise UndecidedError("--declared is empty: there is nothing to rehearse")
    repo, stack, records = (
        args.repo.resolve(),
        args.stack.resolve(),
        args.records.resolve(),
    )
    records.mkdir(parents=True, exist_ok=True)
    worlds = stack / "worlds"
    readings: list[str] = []
    for revision, path, declaration, self_test in todo:
        if not _REVISION_ID.fullmatch(revision):
            raise UndecidedError(f"unusable revision id {revision!r}")
        record = records / f"{revision}.json"
        record.unlink(
            missing_ok=True
        )  # a stale record must not lend its outcome to this run
        rc = _qworld(
            worlds, "rehearse", str(stack / declaration), "--alembic",
            "--migrator-image", args.migrator_image, "--host-landings",
            "--change-repo", str(repo), "--inputs-repo", str(stack), "--record", str(record),
        )  # fmt: skip
        check_rc = None
        if rc == 0 or (self_test and rc == 7):
            check_rc = _qworld(
                worlds,
                "check-record",
                str(record),
                "--out",
                str(records / f"{revision}.check.json"),
            )
        outcome, broken, clock = _read_record(record)
        verdict = judge_self_test if self_test else judge
        reading, why = verdict(rc, outcome, check_rc, broken)
        if reading == NOT_EVIDENCE and clock:
            why += f". The host's clock: {clock}"
        announce(revision, reading, why, path)
        readings.append(reading)
    _outputs({"evidence": str(all(r == CONFIRMED for r in readings)).lower()})
    return max(EXIT_OF[r] for r in readings)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    sub = parser.add_subparsers(dest="verb", required=True)
    detect = sub.add_parser(
        "detect", help="classify the added revisions and find their declarations"
    )
    detect.add_argument("--base", required=True, help="the base branch's current tip")
    detect.add_argument(
        "--landed", required=True, help="the default branch's current tip"
    )
    detect.add_argument("--head", required=True, help="the pull request's head commit")
    rehearse = sub.add_parser(
        "rehearse", help="rehearse the declared revisions and read the records"
    )
    rehearse.add_argument(
        "--declared", required=True, help="detect's `declared` output"
    )
    rehearse.add_argument("--migrator-image", required=True)
    rehearse.add_argument(
        "--records", type=Path, required=True, help="directory for the records"
    )
    for verb in (detect, rehearse):
        verb.add_argument(
            "--repo", type=Path, required=True, help="the qontinui-web checkout"
        )
        verb.add_argument(
            "--stack",
            type=Path,
            required=True,
            help="a qontinui-stack checkout at main",
        )
    classify = sub.add_parser(
        "classify", help="print what each revision file writes, as JSON lines"
    )
    classify.add_argument("files", type=Path, nargs="+")
    args = parser.parse_args(argv)
    try:
        if args.verb == "detect":
            return cmd_detect(args)
        if args.verb == "rehearse":
            return cmd_rehearse(args)
        for file in args.files:
            rev = read_revision(file.name, file.read_text(encoding="utf-8"))
            print(json.dumps(asdict(rev)))
        return 0
    except UndecidedError as exc:
        err(f"data-revision-rehearsal: {exc}. This is UNKNOWN, not a pass.")
        return EXIT_VACUOUS


if __name__ == "__main__":
    sys.exit(main())
