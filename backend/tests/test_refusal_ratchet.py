"""D4 ratchet: bare-string HTTP error responses may fall, never rise.

Plan ``2026-09-20-the-published-product-works-without-knowing-a-development-environment-exists``,
Phase D4. Every operator-facing refusal should be built through
``app.core.refusal.refusal_error``, which cannot be called without a typed
next action. This test counts the error responses under ``app/`` that are
still constructed OUTSIDE it, as a free-text sentence only:

* an ``HTTPException`` (or any ``*HTTPException`` class, e.g. Starlette's or a
  local subclass — ``RefusalHTTPException`` excepted) whose ``detail`` is a
  bare string: a literal, an f-string, a ``+``/``%`` concatenation or a
  ``"...".format(...)``;
* a ``JSONResponse`` whose status is 400 or more — an int literal or a
  ``status.HTTP_4xx_*``/``HTTP_5xx_*`` constant — and whose ``content`` is
  a dict literal carrying a bare-string ``"detail"`` and NO ``refusal`` key
  (a route that returns its body by hand nests the envelope there — see
  ``app.core.refusal``).

The count must EQUAL :data:`BASELINE`. Above it, a new free-text refusal was
added — build it with ``refusal_error`` instead. Below it, a conversion
landed and the baseline is stale — lower :data:`BASELINE` to the new count in
the same change, so the floor it guards moves down with it.

Detection is syntactic (``ast``), and says so rather than claiming more. NOT
counted: a string held in a variable and passed as ``detail=name``; a
``content`` built in a variable; a computed status; an exception class
imported under an alias, or a subclass whose name does not end in
``HTTPException``.

The baseline is exact, so a PR that lands between another's measurement and
its merge and changes the count turns this red on ``main`` until one of them
re-measures. That is the ratchet working, not flaking.
"""

from __future__ import annotations

import ast
from collections import Counter
from pathlib import Path

#: The exact count on the head that introduced this ratchet (848 on the
#: ``origin/main`` it was measured against, 04d134535, before the D2
#: conversions on the same change). Lower it when a conversion lands; never
#: raise it.
#: 795 (from 800), plan 2026-10-30-memory-session-scope-clamp-trusts-an-unproven-
#: caller-session: five memory 404s (by-id, graph, supersede, hold, delete) now
#: pass ``_RECORD_NOT_FOUND_IN_TENANT``, a module constant this syntactic
#: detector does not count. That is NOT a conversion: those refusals are still
#: free text, and the by-id detail is a coord wire contract, so moving them to
#: ``refusal_error`` belongs in its own change. The PR's two NEW refusals
#: (``_refuse_withheld_scopes``, ``_withheld_duplicate_conflict``) do use
#: ``refusal_error``.
#: 789 (from 795), plan 2026-11-06-verification-stores-nothing-writes-are-
#: deleted-and-their-open-write-doors-close Phase 2: the six bare refusals of
#: ``endpoints/historical.py`` left with the file when every
#: ``/api/v1/testing/historical`` route was deleted. A deletion, not a
#: conversion.
#: 788 (from 789), plan 2026-11-08-save-per-tab-runner-session-lists-on-sessions-
#: page-kept-14-days: the runner HTTP relay moved out of
#: ``endpoints/device_bridge_ws.py`` into ``app/services/runner_relay.py``. That
#: is NOT a conversion: the 413 "request body exceeds relay size cap" refusal is
#: still free text, but it now reaches the response through
#: ``InvalidRequest.detail``, a dataclass attribute this syntactic detector does
#: not count (device_bridge_ws.py 8 -> 7, runner_relay.py 0). Moving it to
#: ``refusal_error`` belongs in its own change.
#: 785 (from 788), f69c1a00c: the three bare refusals of the deleted
#: mock-execute and PDF report routes. A deletion, not a conversion.
#: 782 (from 785), plan 2026-11-19-design-surface-defects-and-stale-records-
#: found-by-the-design-loop-study Phase 2: the three bare refusals of the
#: design-policy routes left with them when the routes were deleted (the
#: design_policies table itself is dropped by a later revision, once this
#: code removal is deployed). A deletion, not a conversion. (Measured as 786 from
#: 789 on #2324's own base; rebased onto main's 785 by its adoption.)
#: 779 (from 782), 2026-12-19, plan 2026-12-07-the-factory-arq-path-enqueues-
#: into-a-queue-nothing-reads Phase 2: the three bare refusals of
#: ``endpoints/auth/verification.py`` left with the file when the
#: device-verification routes were deleted. A deletion, not a conversion.
#: 753 (from 779), plan 2026-11-06-verification-stores-nothing-writes-are-
#: deleted-and-their-open-write-doors-close Phase 3: the 26 bare refusals of the deleted
#: writer-less testing store (``endpoints/testing/deps.py`` 4,
#: ``query_endpoints.py`` 1, ``runner_endpoints.py`` 2, ``visual_baselines.py``
#: 11, ``visual_comparison.py`` 8) left with their files. A deletion, not a
#: conversion.
#: 740 (from 753), the post-merge follow-up of qontinui-web#2001 (adopts
#: #2155): ``runs_drift`` moved to ``refusal_error``, and the unmounted
#: ``rag_export`` route module was deleted.
#: 739 (from 740), plan 2026-09-22-the-plan-corpus-has-no-tenant-axis-so-a-
#: multi-bound-device-cannot-scope-its-plans: the missing-``tenant_id`` 401 of
#: ``GET /devices/me`` moved into ``DeviceTokenContext.tenant_claim`` and is now
#: built with ``refusal_error``. A conversion. (The malformed-``tenant_id`` 401
#: the same change adds beside it is typed from the start, so it never counts.)
#: 729 (from 739), plan 2026-12-23-web-models-realigned-with-the-migrated-
#: schema Phase 3 (adopts qontinui-web#2738): the bare refusals of the deleted
#: ``endpoints/state_machine_configs.py`` (5), ``endpoints/known_issues.py``
#: (1) and ``services/known_issue_service.py`` (4) left with their files. A
#: deletion, not a conversion.
#: 726 (from 729), plan 2026-12-23-web-models-realigned-with-the-migrated-
#: schema Phase 2: nine copies of the task-run 404 and 403 in
#: ``endpoints/task_runs.py`` became the two in ``_owned_task_run_id``, and four
#: new bare refusals came in (``endpoints/error_monitor.py`` 1 and the
#: ``services/task_run`` modules 3). A de-duplication, not a conversion.
#: 725 (from 726), plan 2026-12-26-unified-workflow-service-followups Phases
#: 1-3: the five by-id 404s of ``endpoints/unified_workflows.py`` became the
#: one in ``services/unified_workflow_service.py``, and three new 422s came in
#: (that module 1, ``services/workflow_definition.py`` 2). A de-duplication,
#: not a conversion.
#: Lowered again for the marketplace request fix: the f-string refusal of
#: ``create_package`` became ``detail=str(e)`` raises, and ``update_package``
#: gained one. This count did not read them; they were later moved to
#: ``refusal_error``, which does not change it.
#: Lowered for the unreadable Cognito key set on the identity-link route, which now
#: answers a typed, retryable refusal.
#: 721 (from 723), plan 2026-12-26-a-project-image-upload-is-answered-by-a-
#: handler-that-never-records-the-image Phases 1-2: four left with
#: ``endpoints/images.py``, and two came in for an image or screenshot that
#: storage would not delete. A deletion, not a conversion.
#: 708 (from 721), 2027-01-01, plan 2027-01-01-extraction-sessions-check-
#: project-access Phase 1: the bad-id 400s and the session 404s of
#: ``endpoints/extraction.py`` left the handlers. The 400 is now one, in
#: ``app/api/extraction_access.py``; the 404 there is built with
#: ``refusal_error``. The deleted DELETE route took two with it.
BASELINE = 708

APP_DIR = Path(__file__).resolve().parent.parent / "app"

_EXEMPT_CLASSES = frozenset({"RefusalHTTPException"})


def _is_bare_string(node: ast.AST) -> bool:
    if isinstance(node, ast.Constant):
        return isinstance(node.value, str)
    if isinstance(node, ast.JoinedStr):
        return True
    if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Add, ast.Mod)):
        return _is_bare_string(node.left)
    if (
        isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == "format"
    ):
        return _is_bare_string(node.func.value)
    return False


def _callee_name(call: ast.Call) -> str | None:
    if isinstance(call.func, ast.Name):
        return call.func.id
    if isinstance(call.func, ast.Attribute):
        return call.func.attr
    return None


def _kwarg(call: ast.Call, name: str) -> ast.AST | None:
    for kw in call.keywords:
        if kw.arg == name:
            return kw.value
    return None


def _is_bare_http_exception(call: ast.Call) -> bool:
    name = _callee_name(call)
    if not name or not name.endswith("HTTPException") or name in _EXEMPT_CLASSES:
        return False
    detail = _kwarg(call, "detail")
    if detail is None and len(call.args) >= 2:
        detail = call.args[1]
    return detail is not None and _is_bare_string(detail)


def _status_value(node: ast.AST | None) -> int | None:
    """The status a ``status_code=`` argument names: an int literal, or a
    ``status.HTTP_503_SERVICE_UNAVAILABLE``-style constant (read from its
    name, so no import is needed). ``None`` when it is computed."""
    if isinstance(node, ast.Constant) and isinstance(node.value, int):
        return node.value
    name = (
        node.attr
        if isinstance(node, ast.Attribute)
        else node.id
        if isinstance(node, ast.Name)
        else None
    )
    if name and name.startswith("HTTP_"):
        digits = name.split("_")[1]
        if digits.isdigit():
            return int(digits)
    return None


def _is_refusal_key(key: ast.AST | None) -> bool:
    """``REFUSAL_KEY`` or the literal ``"refusal"``: the body carries the
    typed envelope, so it is not a free-text refusal."""
    if isinstance(key, ast.Name):
        return key.id == "REFUSAL_KEY"
    return isinstance(key, ast.Constant) and key.value == "refusal"


def _is_bare_json_error(call: ast.Call) -> bool:
    if _callee_name(call) != "JSONResponse":
        return False
    status = _status_value(_kwarg(call, "status_code"))
    if status is None or status < 400:
        return False
    content = _kwarg(call, "content")
    if not isinstance(content, ast.Dict):
        return False
    if any(_is_refusal_key(key) for key in content.keys):
        return False
    for key, value in zip(content.keys, content.values, strict=True):
        if (
            isinstance(key, ast.Constant)
            and key.value == "detail"
            and _is_bare_string(value)
        ):
            return True
    return False


def count_bare_refusals(root: Path = APP_DIR) -> Counter[str]:
    """Per-file count of free-text error constructions under ``root``."""
    per_file: Counter[str] = Counter()
    for path in sorted(root.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and (
                _is_bare_http_exception(node) or _is_bare_json_error(node)
            ):
                per_file[str(path.relative_to(root))] += 1
    return per_file


def test_bare_refusal_count_matches_baseline() -> None:
    per_file = count_bare_refusals()
    total = sum(per_file.values())
    worst = ", ".join(f"{f}={n}" for f, n in per_file.most_common(5))
    assert total <= BASELINE, (
        f"{total - BASELINE} new free-text error response(s) under app/ "
        f"(count {total} > baseline {BASELINE}). Build operator-facing "
        "refusals with app.core.refusal.refusal_error, which requires a typed "
        f"next action. Largest files: {worst}"
    )
    assert total == BASELINE, (
        f"The count fell to {total} (baseline {BASELINE}): the baseline is "
        f"stale. Lower BASELINE in {Path(__file__).name} to {total} in this "
        "change so the ratchet holds the new floor."
    )


# --- the detector itself can fail -----------------------------------------


def _count_source(source: str, tmp_path: Path) -> int:
    (tmp_path / "mod.py").write_text(source, encoding="utf-8")
    return sum(count_bare_refusals(tmp_path).values())


def test_detector_counts_every_bare_shape(tmp_path: Path) -> None:
    source = """
from fastapi import HTTPException
from fastapi.responses import JSONResponse
from starlette import exceptions
x = 1
HTTPException(status_code=404, detail="gone")
HTTPException(404, "positional")
HTTPException(status_code=400, detail=f"bad {x}")
HTTPException(status_code=400, detail="a" + str(x))
HTTPException(status_code=400, detail="%s" % x)
HTTPException(status_code=400, detail="{}".format(x))
exceptions.HTTPException(status_code=401, detail="no")
JSONResponse(status_code=503, content={"detail": "down", "id": 1})
JSONResponse(status_code=status.HTTP_502_BAD_GATEWAY, content={"detail": "x"})
"""
    assert _count_source(source, tmp_path) == 9


def test_detector_ignores_structured_and_refusal_shapes(tmp_path: Path) -> None:
    source = """
from fastapi import HTTPException
from fastapi.responses import JSONResponse
msg = "held in a variable"
HTTPException(status_code=409, detail={"error": "E", "message": "m"})
HTTPException(status_code=502, detail=msg)
HTTPException(status_code=502)
RefusalHTTPException(502, refusal, error_code="E")
JSONResponse(status_code=status.HTTP_200_OK, content={"detail": "fine"})
JSONResponse(status_code=200, content={"detail": "fine"})
JSONResponse(status_code=404, content={"error": "E"})
JSONResponse(status_code=503, content={"detail": "down", REFUSAL_KEY: {}})
JSONResponse(status_code=503, content={"detail": "down", "refusal": {}})
"""
    assert _count_source(source, tmp_path) == 0
