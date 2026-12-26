"""No skip/fail reason and no parametrize id may show an unmasked database URL.

The test database's admin URL carries its password, and pytest prints every
reason to the console (``-ra``) and the junit XML, which CI uploads and agents
read. 56 calls in 55 modules did exactly that. A node id is printed too, and
unlike a reason no report hook can redact it.

This is an AST taint walk over every ``tests/**/*.py``. It starts from names
that say they hold a URL, follows assignments and string operations inside one
module, and reports any that reach a printed position without going through
``tests._dsn_redaction.redacted_url``. It catches copy-paste, not an author who
renames a variable to evade it.

The fix for a finding is ``redacted_url(url)``, or
``tests._alembic_harness.admin_url_or_skip()`` where the reason is a skip for an
unreachable test database.
"""

from __future__ import annotations

import ast
import re
import textwrap
from collections.abc import Iterator
from pathlib import Path

import pytest

_TESTS = Path(__file__).resolve().parent

# Paths relative to `backend/tests`, each with the reason it is exempt.
_ALLOWLIST: dict[str, str] = {
    "_redaction_probe_aborts.py": (
        "stops a run with a random password in the message, to prove conftest masks it"
    ),
    "_redaction_probe_cases.py": (
        "leaks a throwaway DSN on purpose; test_dsn_redaction.py runs it to prove "
        "the report hooks mask it"
    ),
}

_SANITIZER = "redacted_url"
# Returns the admin URL, though its name does not end like one.
_URL_HELPER = "admin_url_or_skip"
_URL_NAME = re.compile(r"(?:url|dsn)$", re.IGNORECASE)
_PASSWORD_URL = re.compile(r"://[^\s/?#:]*:[^\s/?#]+@")

# Calls whose result still holds the URL text they were given. Any other call
# is opaque: `create_engine(url)` or `conn.execute(...)` returns something else.
_TRANSFORMERS = frozenset(
    """
    str repr format make_url replace rpartition partition split rsplit strip
    lstrip rstrip removeprefix removesuffix lower upper join render_as_string
    set encode decode
    """.split()
)
# Parts of a parsed URL that carry no password.
_HARMLESS_PARTS = frozenset(
    {"host", "hostname", "port", "database", "username", "drivername", "scheme"}
)

_REASON_CALLS = frozenset({"skip", "fail", "xfail", "exit"})
_REASON_KEYWORDS = frozenset({"reason", "msg"})
_MARKS = frozenset({"skip", "skipif", "xfail", "parametrize"})


def _name_of(node: ast.expr) -> str:
    if isinstance(node, ast.Attribute):
        return node.attr
    return node.id if isinstance(node, ast.Name) else ""


def _is_environ(node: ast.expr) -> bool:
    return _name_of(node) == "environ"


def _is_url_key(node: ast.expr | None) -> bool:
    return (
        isinstance(node, ast.Constant)
        and isinstance(node.value, str)
        and _URL_NAME.search(node.value) is not None
    )


def _bindings(tree: ast.AST) -> Iterator[tuple[ast.expr, ast.expr]]:
    """Every ``(target, value)`` pair that gives a name its value."""
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign):
            for target in node.targets:
                yield target, node.value
        elif isinstance(node, ast.AnnAssign | ast.AugAssign | ast.NamedExpr):
            if node.value is not None:
                yield node.target, node.value
        elif isinstance(node, ast.For | ast.AsyncFor | ast.comprehension):
            # A literal table taints each row's own names, not every row.
            rows = node.iter
            literal = isinstance(rows, ast.Tuple | ast.List | ast.Set)
            for value in rows.elts if literal else [rows]:
                yield node.target, value
        elif isinstance(node, ast.With | ast.AsyncWith):
            for item in node.items:
                if item.optional_vars is not None:
                    yield item.optional_vars, item.context_expr


def _target_names(target: ast.expr) -> Iterator[str]:
    if isinstance(target, ast.Name):
        yield target.id
    elif isinstance(target, ast.Tuple | ast.List):
        for element in target.elts:
            yield from _target_names(element)
    elif isinstance(target, ast.Starred):
        yield from _target_names(target.value)


class _Taint:
    """Which expressions of one module hold a database URL's text."""

    def __init__(self, tree: ast.AST) -> None:
        self._names: set[str] = set()
        bindings = list(_bindings(tree))
        grew = True
        while grew:
            before = len(self._names)
            for target, value in bindings:
                self._bind(target, value)
            grew = len(self._names) > before

    def _bind(self, target: ast.expr, value: ast.expr) -> None:
        pair = (ast.Tuple, ast.List)
        if (
            isinstance(target, pair)
            and isinstance(value, pair)
            and len(target.elts) == len(value.elts)
        ):
            for sub_target, sub_value in zip(target.elts, value.elts, strict=True):
                self._bind(sub_target, sub_value)
        elif isinstance(value, ast.Tuple | ast.List | ast.Set | ast.Dict):
            # Only one entry of the table is the URL, and nothing here can say
            # which entry a later subscript reads.
            return
        elif self.holds_url(value):
            self._names.update(_target_names(target))

    def holds_url(self, node: ast.expr, *, literals: bool = False) -> bool:
        """``literals`` also counts a string literal spelling out a password."""

        def sub(child: ast.expr) -> bool:
            return self.holds_url(child, literals=literals)

        if isinstance(node, ast.Constant):
            return (
                literals
                and isinstance(node.value, str)
                and _PASSWORD_URL.search(node.value) is not None
            )
        if isinstance(node, ast.Name):
            return node.id in self._names or _URL_NAME.search(node.id) is not None
        if isinstance(node, ast.Attribute):
            if _URL_NAME.search(node.attr):
                return True
            return node.attr not in _HARMLESS_PARTS and sub(node.value)
        if isinstance(node, ast.Subscript):
            if _is_environ(node.value):
                return _is_url_key(node.slice)
            return sub(node.value)
        if isinstance(node, ast.Call):
            return self._call_holds_url(node, literals=literals)
        if isinstance(node, ast.IfExp):
            return sub(node.body) or sub(node.orelse)
        if isinstance(node, ast.Compare | ast.Lambda):
            return False
        children: list[ast.expr] = []
        for child in ast.iter_child_nodes(node):
            if isinstance(child, ast.expr):
                children.append(child)
        return any(sub(child) for child in children)

    def _call_holds_url(self, node: ast.Call, *, literals: bool) -> bool:
        name = _name_of(node.func)
        if name == _SANITIZER:
            return False
        if name in {"get", "getenv"} and (
            name == "getenv"
            or (isinstance(node.func, ast.Attribute) and _is_environ(node.func.value))
        ):
            return bool(node.args) and _is_url_key(node.args[0])
        if name not in _TRANSFORMERS:
            # `admin_database_url()`, but not the exception `InvalidURL()`.
            return name == _URL_HELPER or (
                name.islower() and _URL_NAME.search(name) is not None
            )
        parts = [*node.args, *(keyword.value for keyword in node.keywords)]
        if isinstance(node.func, ast.Attribute):
            parts.append(node.func.value)
        return any(self.holds_url(part, literals=literals) for part in parts)


def _pytest_names(tree: ast.AST) -> tuple[set[str], dict[str, str]]:
    """The module's aliases for ``pytest``, and names imported from it."""
    modules, members = {"pytest"}, {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            modules |= {
                alias.asname
                for alias in node.names
                if alias.name == "pytest" and alias.asname
            }
        elif isinstance(node, ast.ImportFrom) and node.module == "pytest":
            members |= {alias.asname or alias.name: alias.name for alias in node.names}
    return modules, members


def _printed_positions(tree: ast.AST) -> Iterator[tuple[ast.expr, bool]]:
    """Every expression pytest prints, as ``(expression, is_reason)``."""
    modules, members = _pytest_names(tree)
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        keywords = {k.arg: k.value for k in node.keywords if k.arg}
        reasons = [v for k, v in keywords.items() if k in _REASON_KEYWORDS]
        name = ""
        if isinstance(func, ast.Name):
            name = members.get(func.id, "")
        elif isinstance(func, ast.Attribute):
            if _name_of(func.value) == "mark" and func.attr in _MARKS:
                name = f"mark.{func.attr}"
            elif _name_of(func.value) in modules or func.attr == "skipTest":
                name = func.attr

        if name in _REASON_CALLS or name in {"mark.skip", "skipTest"}:
            yield from ((value, True) for value in [*node.args[:1], *reasons])
        elif name == "importorskip":
            yield from ((value, True) for value in [*node.args[2:3], *reasons])
        elif name in {"mark.skipif", "mark.xfail"}:
            yield from ((value, True) for value in reasons)
        elif name == "mark.parametrize":
            ids = [keywords[k] for k in ("argvalues", "ids") if k in keywords]
            yield from (
                (value, False) for value in [*node.args[1:2], *node.args[3:4], *ids]
            )
        elif name == "fixture":
            ids = [keywords[k] for k in ("params", "ids") if k in keywords]
            yield from ((value, False) for value in ids)
        elif name == "param":
            ids = [keywords["id"]] if "id" in keywords else []
            yield from ((value, False) for value in [*node.args, *ids])


def _findings(source: str) -> list[int]:
    """Line numbers where a printed position holds an unmasked database URL."""
    tree = ast.parse(source)
    taint = _Taint(tree)
    # A literal fake DSN is a legitimate test vector in an id position.
    return sorted(
        {
            value.lineno
            for value, is_reason in _printed_positions(tree)
            if taint.holds_url(value, literals=is_reason)
        }
    )


def test_no_reason_or_id_in_the_suite_shows_a_database_url() -> None:
    found = []
    for path in sorted(_TESTS.rglob("*.py")):
        relative = path.relative_to(_TESTS).as_posix()
        source = path.read_text(encoding="utf-8")
        # Cheap filter: every taint source contains one of these.
        if relative in _ALLOWLIST or not re.search(r"url|dsn|://", source, re.I):
            continue
        found += [f"backend/tests/{relative}:{line}" for line in _findings(source)]
    assert not found, (
        "pytest prints these, and they hold a database URL with its password. "
        "Wrap the URL in tests._dsn_redaction.redacted_url(...), or call "
        "tests._alembic_harness.admin_url_or_skip():\n" + "\n".join(found)
    )


def test_every_allowlisted_file_exists() -> None:
    assert [name for name in _ALLOWLIST if not (_TESTS / name).is_file()] == []


@pytest.mark.parametrize(
    "snippet",
    [
        pytest.param(
            """
            u = admin_database_url()
            pytest.skip(f"no Postgres at {u}")
            """,
            id="f-string of an admin_database_url result",
        ),
        pytest.param(
            """
            base = admin_url_or_skip()
            pytest.skip(f"no pgvector at {base}")
            """,
            id="f-string of an admin_url_or_skip result",
        ),
        pytest.param(
            """
            shown = make_url(url).render_as_string(hide_password=True)
            pytest.skip(f"at {shown}")
            """,
            id="sqlalchemy masking is not the sanitizer",
        ),
        pytest.param(
            """
            base, _, _ = admin_url.rpartition("/")
            pytest.skip("at " + base)
            """,
            id="partition then concatenation",
        ),
        pytest.param('pytest.skip("at %s" % url)', id="percent formatting"),
        pytest.param(
            """
            where = url
            pytest.skip("at {}".format(where))
            """,
            id="str.format of an alias",
        ),
        pytest.param(
            'pytestmark = pytest.mark.skipif(True, reason=f"{dsn}")',
            id="skipif reason",
        ),
        pytest.param(
            'pytest.importorskip("x", reason=f"{url}")', id="importorskip reason"
        ),
        pytest.param('pytest.skip(os.environ["DATABASE_URL"])', id="environ item"),
        pytest.param('pytest.skip(os.getenv("TEST_DSN"))', id="getenv"),
        pytest.param('pytest.skip("at postgresql://u:pw@h/db")', id="literal password"),
        pytest.param('pytest.fail(msg=f"{db_url}")', id="fail msg"),
        pytest.param('pytest.xfail(f"{url}")', id="xfail"),
        pytest.param('pytest.exit(f"{url}")', id="exit"),
        pytest.param(
            'pytest.skip(f"password {make_url(u_dsn).password}")',
            id="the password part",
        ),
        pytest.param('self.skipTest(f"{url}")', id="skipTest"),
        pytest.param(
            """
            @pytest.fixture(params=[admin_database_url()])
            def url_param(request): ...
            """,
            id="fixture params",
        ),
        pytest.param(
            """
            from pytest import skip as bail
            bail(f"{url}")
            """,
            id="skip imported under another name",
        ),
        pytest.param(
            '@pytest.mark.parametrize("u", [admin_database_url()])\ndef test(): ...',
            id="parametrize value",
        ),
        pytest.param('pytest.param(1, id=f"{url}")', id="param id"),
        pytest.param(
            """
            for label, where in [("a", 1), ("b", url)]:
                pytest.skip(f"{label} {where}")
            """,
            id="a loop over a literal table",
        ),
    ],
)
def test_the_detector_finds(snippet: str) -> None:
    assert _findings(textwrap.dedent(snippet).strip())


@pytest.mark.parametrize(
    "snippet",
    [
        pytest.param('pytest.skip(f"at {redacted_url(url)}")', id="redacted inline"),
        pytest.param(
            """
            shown = redacted_url(url)
            pytest.skip(f"at {shown}")
            """,
            id="redacted alias",
        ),
        pytest.param('pytest.skip("Postgres is unreachable")', id="constant"),
        pytest.param(
            """
            with ephemeral_database(admin_url, "p") as (engine, db_url):
                pytest.skip(f"{engine}")
            """,
            id="an opaque call's result",
        ),
        pytest.param(
            """
            with create_engine(url).connect() as conn:
                level = conn.execute(text("SHOW wal_level")).scalar()
            pytest.skip(f"wal_level is {level}")
            """,
            id="a value read through the engine",
        ),
        pytest.param('pytest.skip(f"on {make_url(url).host}")', id="the host part"),
        pytest.param(
            '@pytest.mark.parametrize("u", ["postgresql://u:pw@h/db"])\n'
            "def test(): ...",
            id="literal fake DSN in parametrize",
        ),
        pytest.param(
            """
            ROWS = [("case", COORD_URL)]
            rows = [pytest.param(row[1], id=row[0]) for row in ROWS]
            """,
            id="a row of a named table",
        ),
        pytest.param('pytest.param(httpx.InvalidURL("bad"))', id="an exception class"),
    ],
)
def test_the_detector_passes(snippet: str) -> None:
    assert _findings(textwrap.dedent(snippet).strip()) == []
