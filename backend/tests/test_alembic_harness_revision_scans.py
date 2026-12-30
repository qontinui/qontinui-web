"""Pins ``_alembic_harness.statement_shape`` and the E6 scan in ``_e6_mirror``.

``statement_shape`` is what a golden comparison of a revision's ``upgrade()`` or
``downgrade()`` reads, so it must refuse a statement it cannot render rather
than skip it. ``destructive_words_outside_downgrade`` claims to read at least
the region coord's alembic re-point (its E6 clause) reads, with a rule that
matches every token E6 matches; these cases pin both halves of that claim, that
prose E6 blanks is not read while a docstring E6 reads as code is, and that a
module E6 cannot lex has its prose read too. No database needed.
"""

from __future__ import annotations

import ast
import sys
from pathlib import Path

import pytest

from tests._alembic_harness import (
    ENTER_AUTOCOMMIT,
    LEAVE_AUTOCOMMIT,
    backfill_statements,
    drop_statements,
    executed_sql,
    statement_shape,
)
from tests._e6_mirror import (
    E6_FORMS,
    destructive_words_outside_downgrade,
    downgrade_body_lines,
    e6_lexes,
    synthetic_revision,
)

_SCAN = destructive_words_outside_downgrade


def _upgrade(body: str) -> ast.FunctionDef:
    """``def upgrade()`` with ``body`` (already indented) as its body."""
    tree = ast.parse(f"def upgrade() -> None:\n{body}")
    fn = tree.body[0]
    assert isinstance(fn, ast.FunctionDef)
    return fn


def test_statement_shape_renders_executes_and_autocommit_blocks_in_order() -> None:
    fn = _upgrade(
        '    """A docstring is skipped."""\n'
        "    op.execute(\"SET LOCAL lock_timeout = '3s'\")\n"
        "    with op.get_context().autocommit_block():\n"
        '        op.execute("SELECT   1")\n'
        "    with op.get_context().autocommit_block():\n"
        "        pass\n"
    )
    assert statement_shape(fn) == (
        "SET LOCAL lock_timeout = '3s'",
        ENTER_AUTOCOMMIT,
        "SELECT 1",
        LEAVE_AUTOCOMMIT,
        ENTER_AUTOCOMMIT,
        LEAVE_AUTOCOMMIT,
    )


@pytest.mark.parametrize(
    "line",
    [
        # The review of the session-liveness revision's shape test: an op other
        # than execute, appended after the last block, passed every check that
        # read op.execute calls only.
        'op.alter_column("t", "c", schema="coord", nullable=True)',
        "op.execute(SQL)",
        'op.execute("SELECT 1", execution_options=None)',
        "helper()",
        "sql = 'SELECT 1'",
        "with open('x') as f:\n        pass",
    ],
)
def test_statement_shape_refuses_any_other_statement(line: str) -> None:
    fn = _upgrade(f'    op.execute("SELECT 1")\n    {line}\n')
    with pytest.raises(AssertionError):
        statement_shape(fn)


def test_executed_sql_is_verbatim_and_refuses_what_it_cannot_read(
    tmp_path: Path,
) -> None:
    revision = tmp_path / "rev.py"
    revision.write_text(
        'def upgrade():\n    try:\n        op.execute("A  1\\n  B")\n'
        '    finally:\n        op.execute("RESET x")\n'
        "def downgrade():\n    op.execute(SQL)\n"
    )
    assert executed_sql(revision) == ["A  1\n  B", "RESET x"]
    with pytest.raises(AssertionError, match="not one string literal"):
        executed_sql(revision, function="downgrade")
    revision.write_text(
        "def upgrade():\n    with op.get_context().autocommit_block():\n"
        '        op.execute("A")\n'
    )
    assert executed_sql(revision) == ["A"]
    for other in (
        'op.alter_column("t", "c")',
        'op.get_bind().execute("B")',
        'op.get_context().bind.execute("B")',
    ):
        revision.write_text(f'def upgrade():\n    op.execute("A")\n    {other}\n')
        with pytest.raises(AssertionError, match="also calls"):
            executed_sql(revision)


@pytest.mark.parametrize(
    ("sql", "found"),
    [
        ("DROP INDEX i", True),
        ("COMMENT ON TABLE t IS 'x'; DROP INDEX i", True),
        ("COMMENT ON TABLE t IS 'it''s x'\n  ' and y'; DROP INDEX i", True),
        ("COMMENT ON TABLE t IS NULL; DROP INDEX i", True),
        ("DO $$ BEGIN EXECUTE 'DROP INDEX i'; END $$", True),
        ("COMMENT ON TABLE t IS 'we DROP; it''s ''DROP'' too'\n 'DROP'", False),
        ("  comment on column t.c is E'DROP me'", False),
        ("ALTER TABLE t ADD COLUMN dropped_at timestamptz", False),
    ],
)
def test_drop_statements_reads_all_but_comment_text(sql: str, found: bool) -> None:
    assert drop_statements([sql]) == ([sql] if found else [])


def test_backfill_statements_reads_past_a_comment() -> None:
    chained = "COMMENT ON TABLE t IS 'rows'; UPDATE t SET a = 1"
    prose = "COMMENT ON TABLE t IS 'UPDATE it by hand'"
    assert backfill_statements([chained, prose]) == [chained]


def test_the_scan_reads_every_form_e6_refuses() -> None:
    missed = [form for form in E6_FORMS if not _SCAN(synthetic_revision(form))]
    assert missed == [], f"forms E6 refuses that the scan lets through: {missed}"


def test_the_scan_reads_outside_upgrade_too() -> None:
    """E6 reads every line outside downgrade(): a module constant, a helper
    defined after downgrade(), and downgrade()'s own decorators."""
    constant = synthetic_revision(module_line='_SQL = "DROP TABLE coord.t"')
    assert _SCAN(constant)
    helper = synthetic_revision() + (
        '\n\ndef _helper() -> None:\n    op.execute("TRUNCATE coord.t")\n'
    )
    assert _SCAN(helper)
    decorated = synthetic_revision().replace(
        "def downgrade()", "@drop_table\ndef downgrade()"
    )
    assert _SCAN(decorated) == ["line 11: 'drop_table'"]


def test_the_scan_leaves_prose_and_the_downgrade_body_unread() -> None:
    """Both docstrings, a ``#`` comment and the downgrade() body all spell
    destructive SQL in ``synthetic_revision``; none of it is read. Nor is a
    flush-left ``#`` comment inside downgrade(), which does not end E6's skip.
    """
    assert _SCAN(synthetic_revision()) == []
    flush_left_comment = (
        "# a flush-left comment inside downgrade()\n"
        '    op.drop_table("u", schema="coord")\n'
    )
    assert _SCAN(synthetic_revision(downgrade_body=flush_left_comment)) == []


def test_a_flush_left_line_in_a_downgrade_string_ends_the_skip_as_in_e6() -> None:
    """E6 stops skipping at the first column-0 line that is not blank or a
    comment, even one inside a string, and reads everything after it."""
    body = (
        '    op.execute("""\n'
        "DROP TABLE coord.t\n"
        '""")\n'
        '    op.drop_table("u", schema="coord")\n'
    )
    source = synthetic_revision(downgrade_body=body)
    def_line = source.split("\n").index("def downgrade() -> None:") + 1
    assert downgrade_body_lines(source) == {def_line, def_line + 1}
    assert _SCAN(source) == [
        f"line {def_line + 1}: '\\nDROP TABLE coord.t\\n'",
        f"line {def_line + 4}: 'drop_table'",
    ]


@pytest.mark.parametrize("header", ["def  downgrade()", "async  def downgrade()"])
def test_a_downgrade_header_e6_does_not_recognise_skips_nothing(header: str) -> None:
    source = synthetic_revision().replace("def downgrade()", header)
    assert downgrade_body_lines(source) == frozenset()
    assert _SCAN(source) == ["line 12: 'drop_table'"]


def test_a_word_hidden_by_joining_adjacent_literals_is_read() -> None:
    assert _SCAN(synthetic_revision('op.execute("ADD c int" "DROP TABLE x")'))


def test_a_comment_between_adjacent_literals_is_not_read() -> None:
    line = (
        'op.execute(\n        "ADD c int "  # not a DROP TABLE\n        "NULL"\n    )'
    )
    assert _SCAN(synthetic_revision(line)) == []


def test_a_word_after_a_character_rust_does_not_count_as_a_letter_is_read() -> None:
    assert _SCAN(synthetic_revision('op.execute("\u00b2DROP TABLE x")'))


def test_a_flush_left_separator_character_ends_the_skip_as_in_e6() -> None:
    body = '    op.execute("""\n\x1c\nDROP TABLE t\n""")\n'
    assert _SCAN(synthetic_revision(downgrade_body=body))


def test_a_comment_ending_in_a_backslash_continues_nothing() -> None:
    assert _SCAN('# path C:\\\n"""DROP TABLE x"""\n') == []
    assert _SCAN('def f():  # C:\\\n    """DROP TABLE x"""\n') == []


def test_a_hash_inside_a_string_starts_no_comment() -> None:
    assert _SCAN('def f(a="""\n#"""): \\\n    """DROP TABLE x"""\n')
    assert _SCAN('a = 1\nx = (f"{a}# int" "DROP TABLE x"\n "y")\n')


def test_a_module_naming_a_docstring_reader_has_its_docstrings_read() -> None:
    """A module that names ``__doc__`` could execute a docstring, so E6 reads
    its docstrings as code, and so does the scan."""
    source = synthetic_revision("op.execute(upgrade.__doc__)")
    assert len(_SCAN(source)) == 2


#: Docstrings, as the AST calls them, that E6's lexer does NOT blank: it blanks
#: a string statement only at bracket depth 0, after a statement boundary, with
#: nothing but a newline or a comment after it, and not across a backslash.
_DOCSTRINGS_E6_READS_AS_CODE = {
    "parenthesised": 'def upgrade() -> None:\n    ("""DROP TABLE coord.t""")\n',
    "parenthesised over lines": (
        'def upgrade() -> None:\n    (\n        "DROP TABLE coord.t"\n    )\n'
    ),
    "after the colon of a one-line def": (
        'def upgrade() -> None: """DROP TABLE coord.t"""\n'
    ),
    "followed by a semicolon": (
        'def upgrade() -> None:\n    """DROP TABLE coord.t"""; pass\n'
    ),
    "after a backslash continuation": (
        'def upgrade() -> None:\\\n    "DROP TABLE coord.t"\n'
    ),
    "literals a backslash joins": (
        'def upgrade() -> None:\n    "DROP TABLE " \\\n    "coord.t"\n'
    ),
}

#: Docstrings E6 does blank, which the scan leaves unread too.
_DOCSTRINGS_E6_BLANKS = {
    "plain": 'def upgrade() -> None:\n    """DROP TABLE coord.t"""\n',
    "a comment after it": (
        'def upgrade() -> None:\n    """DROP TABLE coord.t"""  # prose\n'
    ),
    "adjacent literals on one line": (
        'def upgrade() -> None:\n    "DROP TABLE " "coord.t"\n'
    ),
    "a raw prefix": 'def upgrade() -> None:\n    r"""DROP TABLE coord.t"""\n',
}


@pytest.mark.parametrize(
    "source",
    list(_DOCSTRINGS_E6_READS_AS_CODE.values()),
    ids=list(_DOCSTRINGS_E6_READS_AS_CODE),
)
def test_a_docstring_e6_reads_as_code_is_read(source: str) -> None:
    found = _SCAN(source)
    assert found, "E6 reads this docstring as code; the scan must read it too"
    assert all("DROP TABLE" in hit for hit in found), found


@pytest.mark.parametrize(
    "source", list(_DOCSTRINGS_E6_BLANKS.values()), ids=list(_DOCSTRINGS_E6_BLANKS)
)
def test_a_docstring_e6_blanks_stays_unread(source: str) -> None:
    assert _SCAN(source) == []


#: What a scan of [`synthetic_revision`]'s prose reports once E6 cannot lex it:
#: both docstrings and the comment, and nothing from the downgrade() body.
_PROSE_HITS = [
    'line 1: """DROP TABLE coord.t, in the module docstring."""',
    'line 6:     """DELETE FROM coord.t, in a function docstring."""',
    "line 7:     # TRUNCATE coord.t, in a comment.",
]


def test_a_module_e6_cannot_lex_has_its_prose_scanned() -> None:
    """An f-string quoting inside a replacement field makes E6's lexer give up
    and read the raw text, so E6 refuses the module for its prose."""
    source = synthetic_revision("op.execute(f\"SELECT {row['id']}\")")
    assert _SCAN(source) == _PROSE_HITS


@pytest.mark.parametrize(
    "line",
    [
        pytest.param(
            "op.execute(f'SELECT {\n        x\n    }')", id="field over lines"
        ),
        pytest.param('op.execute(f"SELECT {f"{x}"}")', id="nested same quote"),
        pytest.param('op.execute(f"SELECT {x:\'>9}")', id="quote in a format spec"),
        pytest.param("op.execute(rf\"SELECT {row['id']}\")", id="rf"),
        pytest.param("op.execute(Rf\"SELECT {row['id']}\")", id="Rf"),
        pytest.param("op.execute(fR\"SELECT {row['id']}\")", id="fR"),
        pytest.param(
            "op.execute(t\"SELECT {row['id']}\")",
            id="t-string",
            marks=pytest.mark.skipif(
                sys.version_info < (3, 14), reason="t-strings are Python 3.14+"
            ),
        ),
    ],
)
def test_python_e6_cannot_lex_has_its_prose_scanned(line: str) -> None:
    source = synthetic_revision(line)
    assert not e6_lexes(source)
    assert _SCAN(source) == _PROSE_HITS


@pytest.mark.parametrize(
    "line",
    [
        pytest.param('op.execute(f"SELECT {{ }} {x:{w}}")', id="escapes, nested spec"),
        pytest.param('op.execute(rb"\\"")', id="a raw string keeps its escaped quote"),
        pytest.param('op.execute("a" \\\n        "b")', id="line continuation"),
        pytest.param('x = "{ \' ("', id="brackets and quotes in a plain string"),
    ],
)
def test_python_e6_can_lex_keeps_its_prose_unread(line: str) -> None:
    source = synthetic_revision(line)
    assert e6_lexes(source)
    assert _SCAN(source) == []


def test_a_line_the_syntax_tree_names_is_reported_once() -> None:
    source = synthetic_revision("op.drop_table(f\"{row['id']}\")")
    assert [hit.split(":")[0] for hit in _SCAN(source)] == [
        "line 8",
        "line 1",
        "line 6",
        "line 7",
    ]


@pytest.mark.parametrize(
    "statement",
    [
        # coord's e6_scans_the_whole_text_when_it_does_not_lex vectors.
        'X = "open',
        "X = '''open",
        "X = (1,",
        "X = 1 \\ 2",
        "X = 1)",
        'X = f"{" + y',
        # coord's "a PEP 701 nested quote hides code inside an f-string field".
        'X = f"""{"""\n"""+(op.execute(\'DROP TABLE legacy\') or \'\')+"""\n"""}"""',
    ],
)
def test_e6_lexes_refuses_what_coord_refuses(statement: str) -> None:
    assert not e6_lexes(f'"""drop table x"""\n{statement}\ndef upgrade():\n    pass\n')


def test_e6_lexes_accepts_coords_own_sample() -> None:
    """The source of coord's python_code_text_keeps_lines_and_code_in_place."""
    assert e6_lexes('"""doc\nline"""\nX = \'k\'  # c\r\ndef f():\n    \'\u00e9\'\n')
