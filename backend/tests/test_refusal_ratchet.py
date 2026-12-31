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

The count of each file must EQUAL its row in ``.bare-refusals-allowlist``; a file
without a row has none. Above its row, a new free-text refusal was added: build
it with ``refusal_error`` instead. Below it, a conversion landed: lower the row
in the same change, by hand or with the command below. The reason for a change
belongs in its commit message, not in this file.

``python -m tests.test_refusal_ratchet``, run in ``backend/``, writes the list
from the tree. It refuses a larger sum, so a row can rise only when others fall
by at least as much in the same change (code that moved to another file).

Detection is syntactic (``ast``), and says so rather than claiming more. NOT
counted: a string held in a variable and passed as ``detail=name``; a
``content`` built in a variable; a computed status; an exception class
imported under an alias, or a subclass whose name does not end in
``HTTPException``.

The rows are exact and stand apart, each followed by an empty line, and a row
stays when it reaches zero. So git merges two changes to different rows without
a conflict. When a new row does conflict, take either side of the list and run
the command. Two changes that lower the same row to the same number still merge
cleanly to a wrong row; this test then names it on the merged tree.
"""

from __future__ import annotations

import ast
import sys
from collections import Counter
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent / "app"
ALLOWLIST = Path(__file__).resolve().parent / ".bare-refusals-allowlist"
ROW_PREFIX = "backend/app/"
COMMAND = "python -m tests.test_refusal_ratchet"

HEADER = f"""\
# Free-text error responses under backend/app, one row per file:
# `<repo-relative path> <count>`. tests/test_refusal_ratchet.py says what counts
# and requires each count to equal its row; a file without a row has none.
#
# The SUM of the rows must never go up. A row may go up only when others fall by
# at least as much in the same change, because code moved to another file. The
# command refuses a larger sum, and so does the release of a plan lane. A row
# raised by hand in any other pull request is for its reviewer to refuse.
# A row stays when it reaches zero, and an empty line follows each row: that is
# what lets git merge two changes to different rows without a conflict.
#
# Written by `{COMMAND}`, run in backend/. After a
# conflict here, take either side of this file and run it.

"""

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


class AllowlistError(Exception):
    """The list cannot be read, or the command refuses to write it."""


def rows_of_tree(root: Path = APP_DIR) -> Counter[str]:
    """The free-text count per file, under the names the list uses."""
    return Counter(
        {
            ROW_PREFIX + Path(name).as_posix(): count
            for name, count in count_bare_refusals(root).items()
        }
    )


def parse_rows(text: str) -> Counter[str]:
    rows: Counter[str] = Counter()
    for line in text.splitlines():
        if not line or line.startswith("#"):
            continue
        path, _, count = line.rpartition(" ")
        if not (path.startswith(ROW_PREFIX) and count.isascii() and count.isdecimal()):
            raise AllowlistError(f"`{line}` is not a row `{ROW_PREFIX}<path> <count>`")
        if path in rows:
            raise AllowlistError(f"two rows name `{path}`")
        rows[path] = int(count)
    return rows


def read_rows(allowlist: Path = ALLOWLIST) -> Counter[str]:
    if not allowlist.is_file():
        raise AllowlistError(f"{allowlist.name} is missing")
    return parse_rows(allowlist.read_bytes().decode())


def render_rows(tree: Counter[str], rows: Counter[str]) -> str:
    """The list for ``tree``. The files in ``rows`` keep a row, also at zero."""
    paths = sorted(tree.keys() | rows.keys())
    return HEADER + "".join(f"{path} {tree[path]}\n\n" for path in paths)


def mismatches(tree: Counter[str], rows: Counter[str]) -> list[str]:
    """One message for each file whose count differs from its row."""
    found = []
    for path in sorted(tree.keys() | rows.keys()):
        count, allowed = tree[path], rows[path]
        if count > allowed:
            found.append(
                f"{path}: {count} free-text error response(s), its row allows "
                f"{allowed}. Build operator-facing refusals with "
                "app.core.refusal.refusal_error, which requires a typed next "
                "action. If the answer only moved here from another file, run "
                f"`{COMMAND}` in backend/."
            )
        elif count < allowed:
            found.append(
                f"{path}: {count} free-text error response(s), its row still says "
                f"{allowed}. Lower it in this change so the ratchet holds the new "
                f"floor: write `{path} {count}`, or run `{COMMAND}` in backend/."
            )
    return found


def write_rows(allowlist: Path = ALLOWLIST, root: Path = APP_DIR) -> None:
    """Write the list from the tree, or change nothing and say why."""
    tree = rows_of_tree(root)
    rows: Counter[str] = Counter()
    if allowlist.exists():
        try:
            rows = read_rows(allowlist)
        except (AllowlistError, UnicodeDecodeError) as error:
            raise AllowlistError(
                f"{allowlist.name} cannot be read: {error}. Take one side of the "
                "list first, then run this again."
            ) from error
        if tree.total() > rows.total():
            above = ", ".join(
                f"{path} ({rows[path]} -> {tree[path]})"
                for path in sorted(tree)
                if tree[path] > rows[path]
            )
            raise AllowlistError(
                f"the sum would rise from {rows.total()} to {tree.total()}. Build "
                f"the new refusals with refusal_error. Above their rows: {above}"
            )
    else:
        print(f"No list found: writing a first one, its sum is {tree.total()}.")
    allowlist.write_bytes(render_rows(tree, rows).encode())


def test_every_file_matches_its_row() -> None:
    found = mismatches(rows_of_tree(), read_rows())
    assert not found, "\n".join(found)


def test_the_list_is_what_the_command_writes() -> None:
    expected = render_rows(rows_of_tree(), read_rows())
    assert ALLOWLIST.read_bytes().decode() == expected, (
        f"{ALLOWLIST.name} is not what `{COMMAND}` writes. Run it in backend/."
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


if __name__ == "__main__":
    try:
        write_rows()
    except AllowlistError as error:
        sys.exit(f"Nothing written: {error}")
