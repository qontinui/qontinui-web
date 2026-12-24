"""What coord's alembic re-point would refuse in a revision, mirrored from coord.

coord re-points an added revision onto a newer main head by itself unless code
outside ``downgrade()`` is destructive (its E6 clause, in qontinui-coord
``crates/coord/src/alembic_repoint_plan.rs``). This module reads a revision the
way E6 does, so a test can keep one re-pointable. It changes when E6 changes.
"""

from __future__ import annotations

import ast
import io
import itertools
import re
import tokenize

#: E6 reads a module's docstrings as code once the module names any of these,
#: since one of them could be the SQL ``upgrade()`` executes (qontinui-coord
#: ``crates/coord/src/alembic_repoint_plan.rs`` ``DOCSTRING_READERS``); so does
#: [`destructive_words_outside_downgrade`].
DOCSTRING_READERS: tuple[str, ...] = ("__doc__", "getdoc", "cleandoc", "co_consts")

#: A word BEGINNING drop / delete / truncate. Every token form E6 lists begins
#: so; [`E6_FORMS`] holds one example of each. Not ``\b``: Python counts more
#: characters as part of a word than Rust's regex does.
DESTRUCTIVE_WORD = re.compile(
    r"(?<![A-Za-z0-9_])(?:drop|delete|truncate)", re.IGNORECASE
)

#: The text of a ``downgrade`` header E6 recognises: single spaces, no type
#: parameters.
_E6_DOWNGRADE_HEADER = re.compile(r"(?:async )?def downgrade\s*\(")


def downgrade_body_lines(source: str) -> frozenset[int]:
    """The 1-based lines coord's E6 skips as a ``downgrade()`` body.

    E6's own bound (``outside_downgrade`` in qontinui-coord
    ``crates/coord/src/alembic_repoint_plan.rs``): from a column-0 ``def
    downgrade(`` or ``async def downgrade(`` line to the next column-0 line that
    is neither blank nor a ``#`` comment. So a flush-left line inside a string
    in ``downgrade()`` ENDS the skip, and that line and everything after it are
    read. Where this differs from E6 it skips less, never more: the skip starts
    only at a real top-level ``downgrade`` whose line E6 recognises (E6 also
    starts at that text inside a string), and a flush-left line ends it even inside a docstring (E6 blanks
    docstrings first, so there it does not).
    """
    tree = ast.parse(source)
    lines = source.split("\n")
    skipped: set[int] = set()
    for node in tree.body:
        if (
            isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef)
            and node.name == "downgrade"
            and _E6_DOWNGRADE_HEADER.match(lines[node.lineno - 1])
        ):
            skipped.add(node.lineno)
            for number in range(node.lineno + 1, len(lines) + 1):
                line = lines[number - 1]
                # Rust's ``is_whitespace`` leaves out the four separators.
                blank = line[:1].isspace() and line[0] not in "\x1c\x1d\x1e\x1f"
                if line and not blank and not line.startswith("#"):
                    break
                skipped.add(number)
    return frozenset(skipped)


def _carried_text(node: ast.AST, docstrings: set[int]) -> list[str]:
    """The text ``node`` itself carries: a literal's value, or its names."""
    if isinstance(node, ast.Constant):
        if id(node) in docstrings:
            return []
        if isinstance(node.value, bytes):
            return [node.value.decode("latin-1")]
        return [node.value] if isinstance(node.value, str) else []
    # Every str a non-literal node holds is a name (``ast.parse`` keeps no type
    # comments): a Name's id, an attribute, an imported name, alias or module,
    # a def / class / argument / keyword name, a global, a match capture.
    texts: list[str] = []
    for field in node._fields:
        value = getattr(node, field, None)
        for item in value if isinstance(value, list) else [value]:
            if isinstance(item, str):
                texts.append(item)
    return texts


def _text_as_written(source: str, node: ast.Constant) -> str:
    """The source of a literal, adjacent parts unjoined, comments left out."""
    segment = ast.get_source_segment(source, node) or ""
    if not re.match(r"[A-Za-z]{0,2}['\"]", segment):
        return segment  # inside an f-string, where a ``#`` starts no comment
    segment = f"({segment})"
    try:
        tokens = list(tokenize.generate_tokens(io.StringIO(segment).readline))
    except (tokenize.TokenError, SyntaxError):
        return segment
    return " ".join(t.string for t in tokens if t.type != tokenize.COMMENT)


def _comment_lines(source: str) -> frozenset[int]:
    """The 1-based lines that end in a ``#`` comment."""
    try:
        return frozenset(
            token.start[0]
            for token in tokenize.generate_tokens(io.StringIO(source).readline)
            if token.type == tokenize.COMMENT
        )
    except (tokenize.TokenError, SyntaxError):
        return frozenset()


def _blanked_by_e6(source: str, lines: list[str], stmt: ast.Expr) -> bool:
    """Whether E6 blanks the string statement ``stmt`` as prose.

    E6's lexer (``python_code_text`` in qontinui-coord
    ``crates/coord/src/alembic_repoint_plan.rs``) blanks a string-literal
    statement only at bracket depth 0, right after a statement boundary, with
    nothing after it but a newline or a comment, and never across a backslash
    continuation. So it reads a docstring as CODE when the docstring is
    parenthesised, follows the ``:`` of a one-line ``def``, is followed by a
    ``;``, or has literals a backslash joins; the AST calls each of those a
    docstring all the same.
    """
    value = stmt.value
    end_lineno = stmt.end_lineno or stmt.lineno
    first = lines[stmt.lineno - 1].encode()
    last = lines[end_lineno - 1].encode()
    if (stmt.lineno, stmt.col_offset) != (value.lineno, value.col_offset):
        return False  # parenthesised: the statement opens before its literal
    if first[: stmt.col_offset].strip():
        return False  # not first on its line: after a ``:`` or a ``;``
    before = lines[stmt.lineno - 2].rstrip("\r") if stmt.lineno > 1 else ""
    if before.endswith("\\") and stmt.lineno - 1 not in _comment_lines(source):
        return False  # a backslash continues the line before into it
    after = last[stmt.end_col_offset or 0 :].strip()
    if after and not after.startswith(b"#"):
        return False  # a ``;`` (or anything but a comment) follows it
    segment = ast.get_source_segment(source, stmt) or ""
    try:
        literals = [
            token
            for token in tokenize.generate_tokens(io.StringIO(segment).readline)
            if token.type == tokenize.STRING
        ]
    except (tokenize.TokenError, SyntaxError):
        return False
    # Adjacent literals on one line are one E6 statement; across a backslash
    # continuation they are not.
    return all(a.end[0] == b.start[0] for a, b in itertools.pairwise(literals))


#: Every prefix Python accepts before a string literal (``STRING_PREFIXES``,
#: ``alembic_repoint_plan.rs:955`` at 970ee008).
_STRING_PREFIXES = frozenset(
    ("r", "u", "f", "b", "t", "br", "rb", "fr", "rf", "tr", "rt")
)
_WORD = re.compile(rb"[A-Za-z0-9_\x80-\xff]+")


def _string_literal_end(source: bytes, quote_at: int) -> int | None:
    """The end of the literal opening at ``quote_at``, or None when unterminated.

    Ports ``string_literal_end`` (``alembic_repoint_plan.rs:1172-1202`` at
    970ee008): a backslash takes the next character with it, in a raw string too,
    and a newline ends a one-line literal unterminated.
    """
    quote = source[quote_at : quote_at + 1]
    triple = source[quote_at : quote_at + 3] == quote * 3
    at = quote_at + (3 if triple else 1)
    while at < len(source):
        char = source[at : at + 1]
        if char == b"\\":
            at += 3 if source[at + 1 : at + 3] == b"\r\n" else 2
        elif char in b"\r\n" and not triple:
            return None
        elif char == quote and not triple:
            return at + 1
        elif char == quote and source[at : at + 3] == quote * 3:
            return at + 3
        else:
            at += 1
    return None


def _format_fields_balance(literal: bytes) -> bool:
    """Whether an f- or t-string's ``{...}`` fields close, with no quote in one.

    Ports ``format_fields_balance`` (``alembic_repoint_plan.rs:1139-1170`` at
    970ee008): ``{{`` and ``}}`` are escapes only outside a field.
    """
    depth = at = 0
    while at < len(literal):
        char = literal[at : at + 1]
        if char in b"{}" and depth == 0 and literal[at : at + 2] == char * 2:
            at += 2
            continue
        if char in b"\"'" and depth > 0:
            return False
        depth += (char == b"{") - (char == b"}")
        if depth < 0:
            return False
        at += 1
    return depth == 0


def e6_lexes(source: str) -> bool:
    """Whether coord's E6 lexer can lex ``source``.

    Ports the arms where ``python_code_text`` (``alembic_repoint_plan.rs:989-1115``
    at 970ee008) returns ``None``: an unterminated literal, a ``\\`` outside a
    literal that continues no line, unbalanced brackets, and an f- or t-string
    whose fields fail [`_format_fields_balance`]. Python accepts some of these:
    PEP 701 lets a replacement field hold the enclosing quote.
    """
    text = source.encode()
    depth = at = 0
    while at < len(text):
        char = text[at : at + 1]
        word = _WORD.match(text, at)
        if char == b"#":
            while at < len(text) and text[at : at + 1] not in (b"\r", b"\n"):
                at += 1
        elif char == b"\\":
            if text[at + 1 : at + 2] not in (b"\r", b"\n"):
                return False
            at += 3 if text[at + 1 : at + 3] == b"\r\n" else 2
        elif word or char in b"\"'":
            prefix = ""
            if word:
                at = word.end()
                prefix = word.group().decode("utf-8", "replace").lower()
                if (
                    text[at : at + 1] not in (b'"', b"'")
                    or prefix not in _STRING_PREFIXES
                ):
                    continue
            end = _string_literal_end(text, at)
            if end is None:
                return False
            if {"f", "t"} & set(prefix) and not _format_fields_balance(text[at:end]):
                return False
            at = end
        else:
            depth += (char in b"([{") - (char in b")]}")
            if depth < 0:
                return False
            at += 1
    return depth == 0


def destructive_words_outside_downgrade(source: str) -> list[str]:
    """What coord's alembic re-point (its E6 clause) could refuse in a revision's
    ``source``, read more strictly than E6 reads it, as ``line N: <text>``.

    The rule: any word BEGINNING ``drop`` / ``delete`` / ``truncate``, in a name
    (so a bare ``drop_table(...)``, ``sa.schema.DropTable(...)`` or
    ``sa.delete(...)`` is caught) or in a string or bytes literal that is not a
    docstring E6 also blanks (so is a token spelled inside a ``COMMENT ON``
    body). Every token form E6 lists begins so.

    The region: every line outside [`downgrade_body_lines`], E6's own bound read
    at least as widely. ``#`` comments never reach the AST. A docstring is
    prose only where E6 blanks it too (see [`_blanked_by_e6`]), and none is
    once the module names one of [`DOCSTRING_READERS`], as in E6.

    When E6's lexer cannot lex the module (see [`e6_lexes`]), E6 scans the raw
    region, docstrings and ``#`` comments included. So does this scan: it then
    also reports every raw line there that matches, except one already reported
    as a token's first line. A multi-line string can so appear more than once.
    """
    tree = ast.parse(source)
    lines = source.split("\n")
    docstrings: set[int] = set()
    if not any(reader in source for reader in DOCSTRING_READERS):
        for holder in ast.walk(tree):
            if not isinstance(
                holder,
                ast.Module | ast.ClassDef | ast.FunctionDef | ast.AsyncFunctionDef,
            ):
                continue
            head = holder.body[0] if holder.body else None
            if (
                isinstance(head, ast.Expr)
                and isinstance(head.value, ast.Constant)
                and isinstance(head.value.value, str)
                and _blanked_by_e6(source, lines, head)
            ):
                docstrings.add(id(head.value))
    skipped = downgrade_body_lines(source)
    found: list[str] = []
    named: set[int | None] = set()
    for node in ast.walk(tree):
        first = getattr(node, "lineno", None)
        if isinstance(first, int):
            last = getattr(node, "end_lineno", None) or first
            if all(number in skipped for number in range(first, last + 1)):
                continue
        for text_ in _carried_text(node, docstrings):
            if DESTRUCTIVE_WORD.search(text_):
                found.append(f"line {first}: {text_!r}")
                named.add(first)
            elif isinstance(node, ast.Constant) and DESTRUCTIVE_WORD.search(
                _text_as_written(source, node)
            ):
                # Joining adjacent literals hid the word ("int" "DROP"); E6
                # reads them as written.
                found.append(f"line {first}: {text_!r}")
                named.add(first)
    if not e6_lexes(source):
        found += [
            f"line {number}: {line}"
            for number, line in enumerate(lines, 1)
            if number not in skipped
            and number not in named
            and DESTRUCTIVE_WORD.search(line)
        ]
    return found


#: One example of each token form coord's E6 refuses (``DESTRUCTIVE_TOKENS`` in
#: qontinui-coord ``crates/coord/src/alembic_repoint_plan.rs``), as one line of
#: ``upgrade()``.
E6_FORMS: tuple[str, ...] = (
    'op.drop_table("t", schema="coord")',
    'batch_op.drop_column("c")',
    'drop_table("t")',
    "sa.schema.DropTable(t)",
    "DropIndex(ix)",
    'op.execute("DROP MATERIALIZED VIEW coord.v")',
    'op.execute("DROP TABLE coord.t")',
    'op.execute("ALTER TABLE coord.t ALTER COLUMN c DROP DEFAULT")',
    'op.execute("TRUNCATE coord.t")',
    'op.execute("DELETE FROM coord.t")',
    "op.execute(sa.delete(t))",
    "t.delete()",
)


def synthetic_revision(
    upgrade_line: str = "pass",
    *,
    module_line: str = "",
    downgrade_body: str = '    op.drop_table("t", schema="coord")\n',
) -> str:
    """A revision with ``upgrade_line`` as one line of ``upgrade()``, whose prose
    (both docstrings, a ``#`` comment) and default ``downgrade()`` body spell
    destructive SQL that E6 does not read."""
    return (
        '"""DROP TABLE coord.t, in the module docstring."""\n'
        "from alembic import op\n"
        f"{module_line}\n"
        "\n"
        "def upgrade() -> None:\n"
        '    """DELETE FROM coord.t, in a function docstring."""\n'
        "    # TRUNCATE coord.t, in a comment.\n"
        f"    {upgrade_line}\n"
        "\n"
        "\n"
        "def downgrade() -> None:\n"
        f"{downgrade_body}"
    )
