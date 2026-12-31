"""The list behind ``test_refusal_ratchet.py``: what fails, what the command
writes and refuses, and that two changes to it merge without a conflict.

Plan ``2026-12-30-free-text-refusals-are-counted-per-file-so-two-changes-never-edit-one-number``.
"""

from __future__ import annotations

import subprocess
from collections import Counter
from pathlib import Path

import pytest

from tests.test_refusal_ratchet import (
    AllowlistError,
    mismatches,
    parse_rows,
    read_rows,
    render_rows,
    write_rows,
)

A, B, C = "backend/app/a.py", "backend/app/b.py", "backend/app/c.py"
ROWS = Counter({A: 2, B: 3, C: 1})


def _list(rows: dict[str, int]) -> str:
    return render_rows(Counter(rows), Counter(rows))


def _tree(tmp_path: Path, counts: dict[str, int]) -> Path:
    """An ``app`` directory whose files hold that many free-text refusals."""
    root = tmp_path / "app"
    root.mkdir()
    for name, count in counts.items():
        (root / name).write_text(
            'HTTPException(status_code=404, detail="gone")\n' * count,
            encoding="utf-8",
        )
    return root


# --- what the comparison reports -------------------------------------------


def test_equal_counts_report_nothing() -> None:
    assert mismatches(Counter(ROWS), Counter(ROWS)) == []


def test_a_file_above_its_row_is_named() -> None:
    (message,) = mismatches(Counter({**ROWS, B: 4}), ROWS)
    assert message.startswith(f"{B}: 4 ")
    assert "refusal_error" in message
    assert "python -m tests.test_refusal_ratchet" in message


def test_a_file_below_its_row_gets_the_row_to_write() -> None:
    (message,) = mismatches(Counter({**ROWS, B: 1}), ROWS)
    assert f"`{B} 1`" in message


def test_a_rise_is_not_hidden_by_a_fall_elsewhere() -> None:
    assert len(mismatches(Counter({A: 1, B: 4, C: 1}), ROWS)) == 2


def test_a_file_without_a_row_has_none() -> None:
    (message,) = mismatches(Counter({**ROWS, "backend/app/new.py": 1}), ROWS)
    assert message.startswith("backend/app/new.py: 1 ")


def test_a_zero_row_of_a_file_that_is_gone_is_fine() -> None:
    assert mismatches(Counter(ROWS), Counter({**ROWS, "backend/app/x.py": 0})) == []


# --- a list that cannot be read is never "everything is allowed" ------------


def test_a_missing_list_fails(tmp_path: Path) -> None:
    with pytest.raises(AllowlistError, match="is missing"):
        read_rows(tmp_path / "none")


@pytest.mark.parametrize(
    "line",
    [
        "backend/app/a.py",
        "backend/app/a.py two",
        "backend/app/a.py -1",
        "backend/app/a.py 1.5",
        "backend/app/a.py \u0662",  # a decimal digit, but not an ASCII one
        "app/a.py 1",
        " 1",
        "=" * 7,
    ],
)
def test_a_malformed_row_fails(line: str) -> None:
    with pytest.raises(AllowlistError, match="is not a row"):
        parse_rows(_list(ROWS) + line + "\n")


def test_a_duplicate_row_fails() -> None:
    with pytest.raises(AllowlistError, match="two rows name"):
        parse_rows(_list(ROWS) + f"{A} 2\n")


# --- two changes merge ------------------------------------------------------


@pytest.mark.parametrize(
    ("ours", "theirs"), [((1, 3, 1), (2, 2, 1)), ((2, 0, 1), (2, 3, 0))]
)
def test_neighbouring_rows_merge(
    tmp_path: Path, ours: tuple[int, ...], theirs: tuple[int, ...]
) -> None:
    base = tuple(ROWS[path] for path in (A, B, C))
    for name, counts in (("base", base), ("ours", ours), ("theirs", theirs)):
        text = _list(dict(zip((A, B, C), counts, strict=True)))
        (tmp_path / name).write_bytes(text.encode())
    merged = subprocess.run(
        ["git", "merge-file", "-p", "ours", "base", "theirs"],
        cwd=tmp_path,
        capture_output=True,
        check=False,
    )
    both = (min(pair) for pair in zip(ours, theirs, strict=True))
    assert merged.returncode == 0, merged.stdout.decode()
    expected = _list(dict(zip((A, B, C), both, strict=True)))
    assert merged.stdout.decode() == expected


# --- the command ------------------------------------------------------------


def test_the_command_refuses_a_larger_sum(tmp_path: Path) -> None:
    root = _tree(tmp_path, {"a.py": 2, "b.py": 4, "c.py": 1})
    allowlist = tmp_path / "list"
    allowlist.write_bytes(_list(ROWS).encode())
    before = allowlist.read_bytes()
    with pytest.raises(AllowlistError, match=r"from 6 to 7") as refusal:
        write_rows(allowlist, root)
    assert str(refusal.value).endswith(f"Above their rows: {B} (3 -> 4)")
    assert allowlist.read_bytes() == before


def test_the_command_writes_a_move(tmp_path: Path) -> None:
    root = _tree(tmp_path, {"a.py": 1, "b.py": 3, "c.py": 1, "d.py": 1})
    allowlist = tmp_path / "list"
    allowlist.write_bytes(_list(ROWS).encode())
    write_rows(allowlist, root)
    assert read_rows(allowlist) == Counter({**ROWS, A: 1, "backend/app/d.py": 1})


def test_the_command_keeps_the_row_of_a_deleted_file(tmp_path: Path) -> None:
    root = _tree(tmp_path, {"a.py": 2, "c.py": 1})
    allowlist = tmp_path / "list"
    allowlist.write_bytes(_list(ROWS).encode())
    write_rows(allowlist, root)
    assert f"\n{B} 0\n\n" in allowlist.read_text(encoding="utf-8")


def test_the_command_refuses_a_list_with_conflict_marks(tmp_path: Path) -> None:
    root = _tree(tmp_path, {"a.py": 1})
    allowlist = tmp_path / "list"
    marks = "<" * 7 + " HEAD\n", "=" * 7 + "\n", ">" * 7 + " theirs\n"
    text = _list(ROWS) + marks[0] + f"{A} 1\n" + marks[1] + f"{A} 2\n" + marks[2]
    allowlist.write_bytes(text.encode())
    with pytest.raises(AllowlistError, match="Take one side"):
        write_rows(allowlist, root)
    assert allowlist.read_bytes() == text.encode()


def test_the_command_refuses_a_list_that_is_no_text(tmp_path: Path) -> None:
    root = _tree(tmp_path, {"a.py": 1})
    allowlist = tmp_path / "list"
    allowlist.write_bytes(b"\xff\xfe")
    with pytest.raises(AllowlistError, match="Take one side"):
        write_rows(allowlist, root)
    assert allowlist.read_bytes() == b"\xff\xfe"


def test_the_command_writes_a_first_list_from_nothing(tmp_path: Path) -> None:
    root = _tree(tmp_path, {"a.py": 2, "b.py": 3, "c.py": 1})
    write_rows(tmp_path / "list", root)
    assert (tmp_path / "list").read_bytes() == _list(ROWS).encode()
