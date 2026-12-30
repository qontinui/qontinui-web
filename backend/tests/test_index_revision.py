"""``_index_revision``'s assertions, held to synthetic revisions.

A revision a test writes here is compliant except in the one way the test names,
so each assertion is shown to be the one that fails.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest

from tests import _index_revision
from tests._index_revision import assert_one_concurrent_index, assert_revision_wiring

_INDEX = "idx_t_k"
_CREATE = (
    "CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_t_k "
    "ON coord.t (k)\n            WHERE k = 'x'"
)
_DROP = "DROP INDEX CONCURRENTLY IF EXISTS coord.idx_t_k"


def _block(*statements: str) -> str:
    """A ``with autocommit_block`` over one ``op.execute`` per statement."""
    calls = "".join(f'        op.execute("""{sql}""")\n' for sql in statements)
    return f"    with op.get_context().autocommit_block():\n{calls}"


def _revision(
    versions: Path,
    name: str = "child",
    *,
    revision: str | None = None,
    down: str = '"parent"',
    labels: str = "None",
    depends_on: str = "None",
    docstring: str = "Revision ID: child\nRevises: parent",
    extra: str = "",
    upgrade: str = _block(_CREATE),
    downgrade: str = _block(_DROP),
) -> Path:
    path = versions / f"{name}.py"
    path.write_text(
        f'"""One index.\n\n{docstring}\n"""\n\n'
        "from alembic import op\n\n"
        f'revision: str = "{revision or name}"\n'
        f"down_revision = {down}\n"
        f"branch_labels = {labels}\n"
        f"depends_on = {depends_on}\n\n{extra}\n"
        f"def upgrade() -> None:\n{upgrade}\n\n"
        f"def downgrade() -> None:\n{downgrade}",
        encoding="utf-8",
    )
    return path


@pytest.fixture
def versions(tmp_path: Path) -> Path:
    """A versions directory that holds the parent alone.

    pytest can hand a later test the path of a finished one, so the parsed
    directory of the last test is dropped first.
    """
    _index_revision._revisions_in.cache_clear()
    _revision(tmp_path, "parent", down="None")
    return tmp_path


# ---------------------------------------------------------------------------
# assert_revision_wiring
# ---------------------------------------------------------------------------

_EVERY_OPTION: dict[str, Any] = {
    "docstring": True,
    "gate_parser": True,
    "no_fork": True,
}


@pytest.mark.parametrize(
    "down", ['"parent"', '(\n    "parent"  # was "older"\n)'], ids=["plain", "wrapped"]
)
@pytest.mark.parametrize("parent", ["parent", None], ids=["pinned", "followed"])
def test_a_wired_revision_passes_every_assertion(
    versions: Path, down: str, parent: str | None
) -> None:
    path = _revision(versions, down=down)
    assert_revision_wiring(path, "child", parent, **_EVERY_OPTION)


def test_another_revision_id_fails(versions: Path) -> None:
    with pytest.raises(AssertionError, match="declares 'child', and this test pins"):
        assert_revision_wiring(_revision(versions), "other", "parent")


def test_another_parent_fails_and_names_both(versions: Path) -> None:
    _revision(versions, "older", down="None")
    path = _revision(versions, down='"older"')
    with pytest.raises(AssertionError, match="is 'older', and this test pins 'parent'"):
        assert_revision_wiring(path, "child", "parent")


def test_a_merge_fails_and_names_both_parents(versions: Path) -> None:
    _revision(versions, "second", down="None")
    path = _revision(versions, down='("parent", "second")')
    with pytest.raises(AssertionError, match=re.escape("('parent', 'second')")):
        assert_revision_wiring(path, "child", "parent")
    with pytest.raises(AssertionError, match="must name ONE parent"):
        assert_revision_wiring(path, "child", None)


@pytest.mark.parametrize("parent", ["absent", None], ids=["pinned", "followed"])
@pytest.mark.parametrize("once", [True, False], ids=["exactly-one", "at-least-one"])
def test_a_parent_no_file_defines_fails(
    versions: Path, parent: str | None, once: bool
) -> None:
    path = _revision(versions, down='"absent"')
    with pytest.raises(AssertionError, match="'absent' names no existing revision"):
        assert_revision_wiring(path, "child", parent, parent_defined_once=once)


def test_a_revision_is_not_its_own_parent(versions: Path) -> None:
    path = _revision(versions, down='"child"')
    with pytest.raises(AssertionError, match="names no existing revision"):
        assert_revision_wiring(path, "child", None)


# One entry per keyword: how the revision or its directory breaks that one
# assertion, and what the failure says.
_VIOLATIONS: dict[str, tuple[dict[str, str], dict[str, Any] | None, str]] = {
    "parent_defined_once": (
        {},
        {"name": "copy", "revision": "parent", "down": "None"},
        "exactly one existing revision",
    ),
    "no_fork": ({}, {"name": "fork"}, r"\['fork.py'\] also declare 'parent'"),
    "no_labels_or_dependencies": ({"labels": '("web",)'}, None, "web"),
    "docstring": (
        {"docstring": "Revision ID: child\nRevises: older"},
        None,
        "no line 'Revises: parent'",
    ),
    # Python reads the last assignment and the gate's parser the first.
    "gate_parser": (
        {"down": '"older"\ndown_revision = "parent"'},
        None,
        "the head gate reads the parent 'older'",
    ),
}


@pytest.mark.parametrize("keyword", _VIOLATIONS)
def test_each_keyword_is_one_assertion(versions: Path, keyword: str) -> None:
    child, beside, message = _VIOLATIONS[keyword]
    if beside is not None:
        _revision(versions, **beside)
    path = _revision(versions, **child)
    others = dict.fromkeys(_VIOLATIONS, True) | {keyword: False}
    assert_revision_wiring(path, "child", "parent", **others)
    with pytest.raises(AssertionError, match=message):
        assert_revision_wiring(path, "child", "parent", **{keyword: True})


@pytest.mark.parametrize(
    ("child", "keyword", "message"),
    [
        ({"depends_on": '"parent"'}, "no_labels_or_dependencies", "parent"),
        (
            {"docstring": "Revision ID: older\nRevises: parent"},
            "docstring",
            "no line 'Revision ID: child'",
        ),
    ],
    ids=["depends_on", "revision-id-line"],
)
def test_a_keywords_second_half(
    versions: Path, child: dict[str, str], keyword: str, message: str
) -> None:
    path = _revision(versions, **child)
    assert_revision_wiring(path, "child", "parent", **{keyword: False})
    with pytest.raises(AssertionError, match=message):
        assert_revision_wiring(path, "child", "parent", **{keyword: True})


# ---------------------------------------------------------------------------
# assert_one_concurrent_index
# ---------------------------------------------------------------------------


def test_one_concurrent_index_passes_and_returns_its_create(versions: Path) -> None:
    create = assert_one_concurrent_index(_revision(versions), _INDEX, "t")
    assert create == (
        "CREATE INDEX CONCURRENTLY IF NOT EXISTS IDX_T_K ON COORD.T (K) WHERE K = 'X'"
    )


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"extra": "def _helper() -> None: ...\n\n"}, "module-level helper"),
        ({"extra": "_f = lambda: None\n\n"}, "a lambda is a helper"),
        (
            {"upgrade": "    op.get_bind()\n" + _block(_CREATE)},
            "get_bind anywhere in the revision",
        ),
        (
            {"upgrade": _block(_CREATE) + '    op.create_index("i", "t", ["v"])\n'},
            r"op\.\* calls: \['create_index'",
        ),
        ({"upgrade": _block(_CREATE, _CREATE)}, "one CREATE INDEX, and nothing else"),
        (
            {"upgrade": "    op.get_context()\n    op.execute(_SQL)\n"},
            "one static literal",
        ),
        (
            {"upgrade": f'    op.get_context()\n    op.execute("""{_CREATE}""")\n'},
            "CONCURRENTLY cannot run in a transaction",
        ),
        (
            {"upgrade": _block(_CREATE.replace(" CONCURRENTLY", ""))},
            "CREATE INDEX IF NOT EXISTS IDX_T_K",
        ),
        ({"upgrade": _block(_CREATE.replace("coord.t", "coord.u"))}, "ON COORD.U"),
        (
            {"upgrade": _block(f"{_CREATE}; DROP INDEX coord.idx_old")},
            "DROP INDEX COORD.IDX_OLD",
        ),
        ({"downgrade": _block(_DROP, _DROP)}, "one DROP INDEX, and nothing else"),
        (
            {"downgrade": f'    op.execute("{_DROP}")\n'},
            r"DROP \.\.\. CONCURRENTLY cannot run",
        ),
        (
            {"downgrade": _block(_DROP.replace(" CONCURRENTLY", ""))},
            "takes ACCESS EXCLUSIVE",
        ),
    ],
    ids=[
        "helper",
        "lambda",
        "get-bind",
        "create-index",
        "two-executes",
        "not-a-literal",
        "outside-the-block",
        "not-concurrent",
        "another-table",
        "drop-on-upgrade",
        "two-drops",
        "drop-outside-the-block",
        "plain-drop",
    ],
)
def test_one_concurrent_index_refuses(
    versions: Path, change: dict[str, str], message: str
) -> None:
    path = _revision(versions, **change)
    with pytest.raises(AssertionError, match=message):
        assert_one_concurrent_index(path, _INDEX, "t")
