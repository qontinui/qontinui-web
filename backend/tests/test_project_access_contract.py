"""Every route that touches project data has a project access check or a reviewed row.

The routes come from the live app through the walk in ``tests/_project_reach.py``,
the rows from ``app/core/project_access_posture.py``, whose header says what a row
means and what this test cannot prove.

Each variant of the app is walked once, in a process of its own: the walk reads
every loaded ``app`` module, and the other tests of a session load more of them.
CI installs ``qontinui_cloud_control``, so it walks both variants.
"""

from __future__ import annotations

import importlib
import importlib.util
import json
import os
import re
import subprocess
import sys
from collections import Counter, defaultdict
from collections.abc import Callable, Collection, Iterable, Sequence
from dataclasses import fields
from pathlib import Path
from typing import Any

import pytest

from app.api import project_deps
from app.core import project_access_posture as posture
from app.core.project_access_posture import (
    AdminOnly,
    InlineCheck,
    NotProjectData,
    Posture,
    Public,
    ReachOnly,
    Row,
    Unproven,
    UnreachedFunction,
    UserScoped,
    WalkGap,
)
from tests import _project_reach as reach

BACKEND = Path(__file__).resolve().parents[1]
#: A reason shorter than this names nothing. Same as in ``test_evidence_posture.py``.
_MIN_REASON = 40
#: The rules a ``WalkGap`` can explain. R2 is about functions, not routes.
_ROUTE_RULES = ("R1", "R3", "R4", "R5")
#: The deadline of one walk. It takes about a minute, more on a busy machine.
_WALK_TIMEOUT = 900

WAYS_OUT = (
    "Ways out: give a path project_id the type ReadableProjectId or "
    "WritableProjectId from app.api.project_deps, or take another dependency of "
    "STRUCTURAL_CHECKS in tests/_project_reach.py; or read the handler and add a row "
    "to app/core/project_access_posture.py; or teach tests/_project_reach.py to "
    "follow the code."
)

#: Just below what was measured when the table landed. A lower count means that the
#: walk stopped seeing routes, or that many were removed: then lower the floor.
FLOORS: dict[str, dict[str, int]] = {
    "base": {
        "http_operations": 1250,
        "http_touching": 375,
        "http_checked": 165,
        "http_structural": 6,
        "socket_operations": 12,
        "socket_touching": 4,
        "owned_tables": 80,
        "touching_functions": 600,
    },
    "composed": {
        "http_operations": 1290,
        "http_touching": 385,
        "http_checked": 165,
        "http_structural": 6,
        "socket_operations": 14,
        "socket_touching": 4,
        "owned_tables": 80,
        "touching_functions": 600,
    },
}

_IGNORED_IN_BASE: dict[str, list[str]] = {
    "delete": [
        "app.repositories.feedback_score:FeedbackScoreRepository.delete",
        "app.services.session_repository:SessionRepository.delete",
    ],
    "search": ["app.repositories.unified_workflow:UnifiedWorkflowRepository.search"],
    "update": [
        "app.repositories.execution_issue:ExecutionIssueRepository.update",
        "app.services.session_repository:SessionRepository.update",
    ],
}
#: Names R1 does not report, because library types have them too, with the app
#: methods of that name that reach project data. Before adding a method, check that
#: no route loses a call to it.
IGNORED_NAMES: dict[str, dict[str, list[str]]] = {
    "base": _IGNORED_IN_BASE,
    "composed": {
        "create": [
            "app.repositories.execution_issue:ExecutionIssueRepository.create",
            "app.repositories.execution_screenshot:ExecutionScreenshotRepository.create",
            "app.repositories.execution_tree_event:ExecutionTreeEventRepository.create",
            "app.repositories.feedback_score:FeedbackScoreRepository.create",
            "app.services.session_repository:SessionRepository.create",
        ],
        **_IGNORED_IN_BASE,
    },
}

#: Routes whose answer is known, so that a walk that finds nothing, or a check
#: everywhere, cannot pass.
CONTROLS: dict[str, tuple[str, str | None]] = {
    "GET /api/v1/projects/{project_id}/files": ("structural", None),
    "GET /api/v1/projects/{project_id}": ("reach-only", "ReachOnly"),
    "GET /api/v1/capture/capture-sessions": ("none", "UserScoped"),
    "WEBSOCKET /api/v1/ws/projects/{project_id}/sync": ("reach-only", "ReachOnly"),
}

type Proof = Callable[[reach.Record, Posture], bool]


# --------------------------------------------------------------------------- #
# The contract
# --------------------------------------------------------------------------- #


def _name(row: Row) -> str:
    handler = f" ({row.handler})" if row.handler else ""
    return f"{row.method} {row.path}{handler}"


def _sort_key(row: Row) -> tuple[str, str, str]:
    return row.path, row.method, row.handler or ""


def _sort_of(row: Row) -> str:
    return "WalkGap" if isinstance(row.posture, WalkGap) else "access"


def malformed(rows: Sequence[Row], functions: Sequence[UnreachedFunction]) -> list[str]:
    """What is wrong with the tables themselves."""
    found = []
    for name, reason in [
        *((_name(r), getattr(r.posture, "reason", None)) for r in rows),
        *((f.function, f.reason) for f in functions),
    ]:
        if reason is not None and len(reason.strip()) < _MIN_REASON:
            found.append(f"{name}: short reason, under {_MIN_REASON} characters")
    for row in rows:
        kind = row.posture
        if isinstance(kind, ReachOnly) and kind.added_by not in (
            posture.BASELINE,
            posture.PROJECT_ACCESS_PLAN,
        ):
            found.append(
                f"{_name(row)}: bad added_by {kind.added_by!r}; it is BASELINE or "
                "PROJECT_ACCESS_PLAN"
            )
        if isinstance(kind, WalkGap) and (
            not kind.rules
            or len(set(kind.rules)) < len(kind.rules)
            or not set(kind.rules) <= set(_ROUTE_RULES)
        ):
            found.append(f"{_name(row)}: bad rules {kind.rules!r}")
    for (row_name, sort), count in Counter(
        (_name(r), _sort_of(r)) for r in rows
    ).items():
        if count > 1:
            found.append(f"{row_name}: duplicate, {count} {sort} rows")
    for name, count in Counter(f.function for f in functions).items():
        if count > 1:
            found.append(f"{name}: duplicate, {count} function rows")
    keys = [_sort_key(r) for r in rows]
    for before, after in zip(keys, keys[1:], strict=False):
        if after < before:
            found.append(f"PROJECT_ACCESS is unsorted at {after[1]} {after[0]}")
    names = [f.function for f in functions]
    for earlier, later in zip(names, names[1:], strict=False):
        if later < earlier:
            found.append(f"UNREACHED_FUNCTIONS is unsorted at {later}")
    return found


def _stale(record: reach.Record, kind: Posture, proves: Proof) -> str | None:
    """Why this row no longer fits its route."""
    if isinstance(kind, WalkGap):
        gone = [rule for rule in kind.rules if rule not in record.rules]
        return f"rule {', '.join(gone)} no longer fires" if gone else None
    if isinstance(kind, ReachOnly):
        if record.protection != "reach-only":
            return f"its check is now: {record.protection}"
        return None if record.touches else "it touches no project table"
    if record.protection != "none":
        return f"it has a check now ({record.protection})"
    unexplained = isinstance(kind, Unproven) and record.rules
    if not record.touches and record.method != "WEBSOCKET" and not unexplained:
        return "it touches no project table"
    if not proves(record, kind):
        return f"the code does not do what {kind} says"
    return None


def problems(
    records: Iterable[reach.Record],
    unreached: Collection[str],
    *,
    proves: Proof,
    rows: Sequence[Row],
    functions: Sequence[UnreachedFunction],
    composed: bool,
) -> list[str]:
    """Every way in which the app and the tables disagree."""
    found = []
    by_key: dict[tuple[str, str], list[reach.Record]] = defaultdict(list)
    for record in records:
        by_key[record.method, record.path].append(record)
    covering: dict[tuple[str, str, str], list[Posture]] = defaultdict(list)

    for row in rows:
        if row.composed_only and not composed:
            continue
        behind = by_key[row.method, row.path]
        if row.handler is None and len({r.handler for r in behind}) > 1:
            found.append(
                f"{_name(row)}: two handlers share this method and path, so the row "
                f"must name its handler: {', '.join(r.handler for r in behind)}"
            )
        matched = [r for r in behind if row.handler in (None, r.handler)]
        if not matched:
            found.append(f"{_name(row)}: stale row, the route is gone")
        for record in matched:
            covering[record.method, record.path, record.handler].append(row.posture)
            why = _stale(record, row.posture, proves)
            if why:
                found.append(f"{_name(row)}: stale row, {why}")
            if composed and row.composed_only is record.handler.startswith("app."):
                found.append(
                    f"{_name(row)}: composed_only must be "
                    f"{not row.composed_only}, the handler is {record.handler}"
                )

    for record in (r for group in by_key.values() for r in group):
        kinds = covering[record.method, record.path, record.handler]
        access = [k for k in kinds if not isinstance(k, WalkGap | ReachOnly)]
        where = f"{record.key} ({record.handler}, {record.source})"
        touched = f"It can touch {', '.join(record.tables) or 'no project table'}."
        if record.unchecked and not access:
            found.append(
                f"{where}: no project access check and no row. {touched} {WAYS_OUT}"
            )
        if (
            record.touches
            and record.protection == "reach-only"
            and not any(isinstance(k, ReachOnly) for k in kinds)
        ):
            found.append(
                f"{where}: the check is reachable but is not a dependency, and there "
                f"is no ReachOnly row. {touched} {WAYS_OUT}"
            )
        explained = {rule for k in kinds if isinstance(k, WalkGap) for rule in k.rules}
        if any(isinstance(k, Unproven) for k in access):
            explained |= set(_ROUTE_RULES)
        elif access:
            explained.add("R5")
        for rule, hits in record.rules.items():
            if rule not in explained:
                found.append(
                    f"{where}: the walk reports {rule} ({', '.join(hits)}) and no row "
                    f"explains it. {touched} {WAYS_OUT}"
                )

    for name in sorted(set(unreached) - {f.function for f in functions}):
        found.append(
            f"{name}: touches a project table and no route reaches it (R2). Delete it, "
            "or teach tests/_project_reach.py to follow the call, or add a row to "
            "UNREACHED_FUNCTIONS"
        )
    for function in functions:
        expected = not (function.base_only and composed)
        if (function.function in unreached) is not expected:
            found.append(
                f"{function.function}: stale function row, it is gone or reached"
                if expected
                else f"{function.function}: base_only must be False"
            )
    return found


# --------------------------------------------------------------------------- #
# One walk of the real app, in a process of its own
# --------------------------------------------------------------------------- #


def _column(path: str) -> tuple[type, str]:
    module, model, column = path.rsplit(".", 2)
    return getattr(importlib.import_module(module), model), column


def _prover(walk: reach.Walk, routes: Iterable[Any]) -> Proof:
    operations = {
        (o.method, o.path, reach.dotted(o.endpoint)): o
        for o in reach.enumerate_operations(routes)
    }

    def proves(record: reach.Record, kind: Posture) -> bool:
        operation = operations[record.method, record.path, record.handler]
        if isinstance(kind, UserScoped):
            return walk.compares_user_column(operation, *_column(kind.column))
        if isinstance(kind, AdminOnly):
            return walk.reaches(operation, reach.resolve_dotted(kind.check))
        if isinstance(kind, InlineCheck):
            return walk.handler_compares_owner(operation)
        return True

    return proves


def _report() -> dict[str, Any]:
    """Walk the imported app and compare it with the tables."""
    from app.main import app

    composed = "qontinui_cloud_control" in sys.modules
    walk = reach.app_walk()
    result = reach.walk_routes(walk, app.routes)
    counts = result.counts()
    counts["http_checked"] = counts["http_structural"] + counts["http_reach-only"]
    rows = [r for r in posture.PROJECT_ACCESS if composed or not r.composed_only]
    for kind, count in sorted(Counter(type(r.posture).__name__ for r in rows).items()):
        counts[f"row {kind}"] = count
    counts["row UnreachedFunction"] = len(
        [f for f in posture.UNREACHED_FUNCTIONS if not (composed and f.base_only)]
    )
    kinds = {f"{r.method} {r.path}": type(r.posture).__name__ for r in rows}
    return {
        "variant": "composed" if composed else "base",
        "seconds": round(result.seconds),
        "counts": counts,
        "problems": problems(
            result.records,
            result.unreached,
            proves=_prover(walk, app.routes),
            rows=posture.PROJECT_ACCESS,
            functions=posture.UNREACHED_FUNCTIONS,
            composed=composed,
        ),
        "ignored_names": result.removed_names,
        "controls": {
            key: [(r.protection, r.touches, kinds.get(key)) for r in result.find(key)]
            for key in CONTROLS
        },
    }


@pytest.fixture(
    scope="module",
    params=[
        "base",
        pytest.param(
            "composed",
            marks=pytest.mark.skipif(
                importlib.util.find_spec("qontinui_cloud_control") is None,
                reason="qontinui_cloud_control is not importable",
            ),
        ),
    ],
)
def report(request: pytest.FixtureRequest, tmp_path_factory: Any) -> dict[str, Any]:
    out = tmp_path_factory.mktemp("project-access") / f"{request.param}.json"
    env = {k: v for k, v in os.environ.items() if not k.startswith("COV_CORE")}
    env.pop("QONTINUI_DISABLE_CLOUD_EXTENSIONS", None)
    if request.param == "base":
        env["QONTINUI_DISABLE_CLOUD_EXTENSIONS"] = "1"
    done = subprocess.run(  # noqa: S603
        [sys.executable, "-m", "tests.test_project_access_contract", str(out)],
        cwd=BACKEND,
        env=env,
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        timeout=_WALK_TIMEOUT,
    )
    assert done.returncode == 0, f"the walk failed:\n{done.stderr[-4000:]}"
    found: dict[str, Any] = json.loads(out.read_text(encoding="utf-8"))
    assert found["variant"] == request.param
    return found


def test_every_route_to_project_data_is_checked_or_listed(
    report: dict[str, Any], capsys: pytest.CaptureFixture[str]
) -> None:
    with capsys.disabled():
        print(f"\nproject access, {report['variant']} app, {report['seconds']}s walk:")
        for name, count in report["counts"].items():
            print(f"  {name}: {count}")
        print(f"  names R1 ignores: {', '.join(report['ignored_names'])}")
    found = report["problems"]
    assert not found, f"{len(found)} problems:\n" + "\n".join(f"- {p}" for p in found)


def test_the_walk_sees_the_app(report: dict[str, Any]) -> None:
    floors = FLOORS[report["variant"]]
    low = {n: report["counts"][n] for n, f in floors.items() if report["counts"][n] < f}
    assert not low, f"below the floors {floors}: {low}"


def test_the_names_r1_ignores_are_known(report: dict[str, Any]) -> None:
    assert report["ignored_names"] == IGNORED_NAMES[report["variant"]]


def test_known_routes_are_read_as_known(report: dict[str, Any]) -> None:
    assert report["controls"] == {
        key: [[protection, True, kind]] for key, (protection, kind) in CONTROLS.items()
    }


# --------------------------------------------------------------------------- #
# The tables themselves
# --------------------------------------------------------------------------- #


def test_the_tables_are_well_formed() -> None:
    assert malformed(posture.PROJECT_ACCESS, posture.UNREACHED_FUNCTIONS) == []


def test_every_row_has_an_empty_line_after_it() -> None:
    """Unrelated edits then never touch. ``ruff format`` would remove the lines."""
    source = Path(posture.__file__).read_text(encoding="utf-8")
    written = re.findall(r"^    (?:Row|UnreachedFunction)\(.*\),\n(.*)\n", source, re.M)
    assert len(written) == len(posture.PROJECT_ACCESS + posture.UNREACHED_FUNCTIONS)
    assert {line for line in written if line != ")"} == {""}


# --------------------------------------------------------------------------- #
# Every failure goes red, on a small table
# --------------------------------------------------------------------------- #

LONG = "A reason that says what limits access to the rows of this route."
GAP = WalkGap(("R4",), LONG)
SCOPED = UserScoped("app.models.task_run.TaskRun.created_by_user_id", LONG)
ME = posture.PROJECT_ACCESS_PLAN


def _record(
    path: str,
    protection: str = "none",
    *rules: str,
    method: str = "GET",
    tables: Sequence[str] = ("project.execution_issues",),
    handler: str = "app.small:handler",
) -> reach.Record:
    return reach.Record(
        method=method,
        path=path,
        handler=handler,
        source="app/small.py:1",
        tables=list(tables),
        checks=[],
        protection=protection,
        takes_project_id=False,
        lost_calls=[],
        lost_reads=[],
        dynamic=[],
        lost_imports=[],
        dependencies=[],
        rules={rule: ["x"] for rule in rules},
    )


def _small(
    records: Sequence[reach.Record],
    *rows: Row,
    unreached: Collection[str] = (),
    functions: Sequence[UnreachedFunction] = (),
    proven: bool = True,
    composed: bool = False,
) -> list[str]:
    return [
        *malformed(rows, functions),
        *problems(
            records,
            unreached,
            proves=lambda record, kind: proven,
            rows=rows,
            functions=functions,
            composed=composed,
        ),
    ]


def _quiet(path: str, *rules: str, method: str = "GET") -> reach.Record:
    """A route that touches no project table."""
    return _record(path, "none", *rules, method=method, tables=())


def test_a_fitting_table_is_quiet() -> None:
    records = [
        _record("/a", "structural"),
        _record("/b", "reach-only"),
        _record("/c", "none", "R1"),
        _record("/d", "none", "R4"),
        _quiet("/e"),
        _quiet("/f", "R4"),
        _quiet("/g", "R3"),
        _quiet("/h", "R5", method="WEBSOCKET"),
        _quiet("/i", "R5", method="WEBSOCKET"),
        _record("/j", handler="app.small:one"),
        _record("/j", "structural", handler="app.small:two"),
    ]
    rows = [
        Row("GET", "/b", ReachOnly(posture.BASELINE)),
        Row("GET", "/c", Unproven()),
        Row("GET", "/d", SCOPED),
        Row("GET", "/d", GAP),
        Row("GET", "/f", GAP),
        Row("GET", "/g", Unproven()),
        Row("WEBSOCKET", "/h", NotProjectData(LONG)),
        Row("WEBSOCKET", "/i", WalkGap(("R5",), LONG)),
        Row("GET", "/j", Public(LONG), handler="app.small:one"),
        Row("GET", "/k", SCOPED, composed_only=True),
    ]
    functions = [UnreachedFunction("app.small:spare", LONG)]
    assert not _small(
        records, *rows, unreached=["app.small:spare"], functions=functions
    )


@pytest.mark.parametrize(
    ("records", "rows", "expected"),
    [
        ([_record("/a")], [], "no project access check and no row"),
        ([_record("/a")], [Row("GET", "/a", GAP)], "no project access check"),
        ([_record("/a", "reach-only")], [], "no ReachOnly row"),
        *(
            ([_quiet("/a", rule)], [], f"reports {rule}")
            for rule in ("R1", "R3", "R4", "R5")
        ),
        ([_record("/a", "none", "R4")], [Row("GET", "/a", SCOPED)], "reports R4"),
        ([], [Row("GET", "/a", SCOPED)], "stale row, the route is gone"),
        ([], [Row("GET", "/a", ReachOnly(ME))], "stale row, the route is gone"),
        ([], [Row("GET", "/a", GAP)], "stale row, the route is gone"),
        (
            [_record("/a", "reach-only")],
            [Row("GET", "/a", SCOPED), Row("GET", "/a", ReachOnly(ME))],
            "stale row, it has a check now",
        ),
        (
            [_record("/a", "structural")],
            [Row("GET", "/a", Unproven())],
            "stale row, it has a check now",
        ),
        ([_quiet("/a")], [Row("GET", "/a", SCOPED)], "stale row, it touches no"),
        ([_quiet("/a")], [Row("GET", "/a", Unproven())], "stale row, it touches no"),
        (
            [_record("/a", "structural")],
            [Row("GET", "/a", ReachOnly(ME))],
            "stale row, its check is now: structural",
        ),
        (
            [_record("/a")],
            [Row("GET", "/a", ReachOnly(ME))],
            "stale row, its check is now: none",
        ),
        (
            [_record("/a", "structural")],
            [Row("GET", "/a", GAP)],
            "stale row, rule R4 no longer fires",
        ),
        (
            [_record("/a")],
            [Row("GET", "/a", SCOPED), Row("GET", "/a", Public(LONG))],
            "duplicate, 2 access rows",
        ),
        (
            [_record("/a", "structural", "R4")],
            [Row("GET", "/a", GAP), Row("GET", "/a", GAP)],
            "duplicate, 2 WalkGap rows",
        ),
        ([_record("/a")], [Row("GET", "/a", Public("Fine."))], "short reason"),
        (
            [_record("/a"), _record("/b")],
            [Row("GET", "/b", SCOPED), Row("GET", "/a", SCOPED)],
            "unsorted",
        ),
        (
            [_record("/a", "reach-only")],
            [Row("GET", "/a", ReachOnly("2027-01-01-some-repair-plan"))],
            "bad added_by",
        ),
        (
            [_record("/a", "structural", "R4")],
            [Row("GET", "/a", WalkGap((), LONG))],
            "bad rules",
        ),
        (
            [_record("/a", handler="app.s:one"), _record("/a", handler="app.s:two")],
            [Row("GET", "/a", SCOPED)],
            "must name its handler",
        ),
        (
            [_record("/a", handler="app.s:one"), _record("/a", handler="app.s:two")],
            [Row("GET", "/a", SCOPED, handler="app.s:one")],
            "app.s:two, app/small.py:1): no project access check",
        ),
    ],
)
def test_a_wrong_table_goes_red(
    records: list[reach.Record], rows: list[Row], expected: str
) -> None:
    found = _small(records, *rows)
    assert any(expected in p and "/a" in p for p in found), found


def test_an_unproven_row_says_nothing_more() -> None:
    """The repository is public. A row that told more would point at the route."""
    assert not fields(Unproven)
    source = Path(posture.__file__).read_text(encoding="utf-8")
    assert re.findall(r"[0-9a-f]{8}-[0-9a-f]{4}-", source) == []


@pytest.mark.parametrize(
    "kind", [SCOPED, AdminOnly("app.api.admin_deps.require_admin", LONG)]
)
def test_a_row_whose_proof_fails_goes_red(kind: Posture) -> None:
    row = Row("GET", "/a", kind)
    assert not _small([_record("/a")], row, proven=True)
    assert "the code does not do what" in _small([_record("/a")], row, proven=False)[0]


def test_a_missing_row_names_the_route_the_tables_and_the_ways_out() -> None:
    (message,) = _small([_record("/a")])
    assert "GET /a (app.small:handler, app/small.py:1)" in message
    assert "project.execution_issues" in message
    assert WAYS_OUT in message


def test_the_ways_out_name_types_that_exist() -> None:
    assert project_deps.__name__ in WAYS_OUT
    for name in ("ReadableProjectId", "WritableProjectId"):
        assert name in WAYS_OUT
        assert hasattr(project_deps, name)


def test_a_composed_only_row_is_marked_and_checked() -> None:
    row = Row("GET", "/a", SCOPED, composed_only=True)
    theirs = _record("/a", handler="qontinui_cloud_control.small:handler")
    assert not _small([theirs], row, composed=True)
    assert "the route is gone" in _small([], row, composed=True)[0]
    assert "must be False" in _small([_record("/a")], row, composed=True)[0]
    unmarked = Row("GET", "/a", SCOPED)
    assert "must be True" in _small([theirs], unmarked, composed=True)[0]


def test_a_function_no_route_reaches_needs_a_fitting_row() -> None:
    spare = UnreachedFunction("app.small:spare", LONG)
    (message,) = _small([], unreached=["app.small:spare"])
    assert "app.small:spare" in message and "R2" in message
    assert "stale function row" in _small([], functions=[spare])[0]
    twice = _small([], unreached=["app.small:spare"], functions=[spare, spare])
    assert "duplicate, 2 function rows" in twice[0]
    short = UnreachedFunction("app.small:spare", "Unused.")
    found = _small([], unreached=["app.small:spare"], functions=[short])
    assert "short reason" in found[0]
    earlier = UnreachedFunction("app.small:a", LONG)
    both = ["app.small:a", "app.small:spare"]
    assert "unsorted" in _small([], unreached=both, functions=[spare, earlier])[0]


def test_a_base_only_function_is_reached_when_composed() -> None:
    spare = UnreachedFunction("app.small:spare", LONG, base_only=True)
    names = ["app.small:spare"]
    assert not _small([], unreached=names, functions=[spare])
    assert not _small([], functions=[spare], composed=True)
    found = _small([], unreached=names, functions=[spare], composed=True)
    assert "base_only must be False" in found[0]


if __name__ == "__main__":
    reach.ensure_offline_env()
    Path(sys.argv[1]).write_text(json.dumps(_report()), encoding="utf-8")
