#!/usr/bin/env python3
"""Shared engine: move named top-level statements of one module into others.

Used by the ``Coord-Restructure:`` scripts of plan
``2026-10-04-web-plan-library-and-memory-endpoints-hold-their-service-logic``.
Each of those scripts is a :class:`SplitSpec` table plus a ``main``. Stdlib-only,
so a replay job can run it without the poetry environment, and it never runs
``ruff``: its output is lint- and format-clean as written.

What :func:`plan_split` does for one spec:

1. Parses the source and cuts every statement a target lists, with its
   decorators and the comment block above it, into its target module, in the
   original order. A name that is not listed stays in the source; with
   ``whole=True`` an unlisted name is a refusal instead, and the source file is
   replaced by the package ``__init__``.
   ``prepare`` edits run first, for a function that has to be split to be moved.
2. Computes each module's imports from its code's free names: copied from the
   source's own import statements, or taken from the target that now defines the
   name. Imports the remaining source no longer needs are dropped.
3. Refuses, writing nothing, when a listed name is missing, a name resolves
   nowhere, the targets would import each other in a cycle, a target would have
   to import from the source, a rewrite does not match exactly once, two imports
   bind one name, a function rebinds moved state with ``global``, a comment would
   be lost, a target file already exists while the source still defines a moved
   name, or a finished split has a target that no longer defines what it was given.

Known limit: free-name analysis is static (see ``ops_split``). The test suite,
mypy and the byte-identical OpenAPI snapshot are what prove a real move.
"""

from __future__ import annotations

import ast
import io
import os
import re
import sys
import tokenize
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path

if __package__ in (None, ""):  # run as a script
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from restructure import ops_split
from restructure.ops_split import SplitRefused

BACKEND_DIR = Path(__file__).resolve().parent.parent
LINE_LENGTH = 88


@dataclass(frozen=True)
class Target:
    """One module statements move into."""

    module: str  # dotted, e.g. ``app.services.memory_store.records``
    names: tuple[str, ...]
    docstring: str
    #: First lines of section banners (minus ``# ``) emitted below the imports.
    banners: tuple[str, ...] = ()


@dataclass(frozen=True)
class SplitSpec:
    """A whole restructure of one source module."""

    source: str  # dotted module
    targets: tuple[Target, ...]
    #: Replace the source with a package ``__init__`` re-exporting every name.
    whole: bool = False
    #: With ``whole``: ``False`` writes an ``__init__`` that is only its docstring,
    #: for a package whose callers import from its modules.
    reexport: bool = True
    init_docstring: str = ""
    #: ``(old, new)`` edits to the source text before anything is cut: the seam a
    #: move needs (a function split in two, a rename). Each ``old`` must occur
    #: exactly once.
    prepare: tuple[tuple[str, str], ...] = ()
    #: ``name -> ((old, new), ...)`` text edits inside one moved statement. Each
    #: ``old`` must occur exactly once.
    rewrites: Mapping[str, tuple[tuple[str, str], ...]] = field(default_factory=dict)
    #: ``name -> import line`` for names a rewrite introduces.
    extra_imports: Mapping[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class _Statement:
    names: tuple[str, ...]
    node: ast.stmt
    blank_before: int
    comment: str
    code: str
    gap: tuple[str, ...]  # the raw lines between the previous statement and this

    @property
    def is_block(self) -> bool:
        return isinstance(
            self.node, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef
        )


def free_names(source: str) -> set[str]:
    """``ops_split.free_names``, plus ``cast("X[Y]", ...)`` strings, less type params."""
    tree = ast.parse(source)
    names = ops_split.free_names(tree.body)
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id == "cast"
            and node.args
            and isinstance(node.args[0], ast.Constant)
            and isinstance(node.args[0].value, str)
        ):
            names |= ops_split.free_names(ast.parse(node.args[0].value).body)
    # ``def f[T]``: a type parameter is bound by its own definition.
    return names - {
        param.name
        for node in ast.walk(tree)
        for param in getattr(node, "type_params", ())
    }


def module_path(module: str, *, package: bool = False) -> Path:
    base = BACKEND_DIR.joinpath(*module.split("."))
    return base / "__init__.py" if package else base.with_suffix(".py")


def _bound(node: ast.stmt) -> tuple[str, ...]:
    if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
        return (node.name,)
    if isinstance(node, ast.Assign | ast.AnnAssign):
        targets = node.targets if isinstance(node, ast.Assign) else [node.target]
        return tuple(
            n.id
            for t in targets
            for n in ast.walk(t)
            # ``REG[KEY] = x`` reads both names and binds neither.
            if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store)
        )
    return ()


def _is_docstring(node: ast.stmt) -> bool:
    return isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant)


def _split_banners(comment: str) -> tuple[str, list[str]]:
    """Separate ``# ====`` section banners from a statement's own comment."""
    kept: list[str] = []
    banners: list[str] = []
    for block in re.split(r"\n\s*\n", comment.strip("\n")):
        rule = re.match(r"# [=\-]{20,}\n# \S", block)
        (banners if rule else kept).append(block)
    return "\n\n".join(b for b in kept if b.strip()), banners


def _parse(
    source: str, *, lift_banners: bool
) -> tuple[list[ast.stmt], list[_Statement], list[str]]:
    lines = source.split("\n")
    imports: list[ast.stmt] = []
    statements: list[_Statement] = []
    banners: list[str] = []
    end = 0
    guard: tuple[int, int] | None = None
    for index, node in enumerate(ast.parse(source).body):
        start = _start(node)
        before = end
        end = node.end_lineno or node.lineno
        if index == 0 and _is_docstring(node):
            continue
        if isinstance(node, ast.Import | ast.ImportFrom):
            imports.append(node)
            continue
        names = _bound(node)
        if _is_guard(node) and guard is None:
            guard = start, before
            continue
        if guard:  # an import-time check travels with the statement it precedes
            start, before = guard
            guard = None
        gap = "\n".join(lines[before : start - 1])
        if not names:
            # Kept attached to the statement above it (a constant's docstring).
            if _is_docstring(node) and statements:
                last = statements.pop()
                code = last.code + "\n" + "\n".join(lines[before:end])
                statements.append(
                    _Statement(
                        last.names,
                        last.node,
                        last.blank_before,
                        last.comment,
                        code,
                        last.gap,
                    )
                )
                continue
            raise SplitRefused(f"line {node.lineno}: unsupported top-level statement")
        comment = gap.lstrip("\n")
        if lift_banners:
            comment, found = _split_banners(gap)
            banners.extend(found)
        elif not comment.strip():
            comment = ""
        blank = len(gap) - len(gap.lstrip("\n")) + (0 if gap.strip() else 1)
        statements.append(
            _Statement(
                names,
                node,
                min(blank, 2),
                comment,
                "\n".join(lines[start - 1 : end]),
                tuple(lines[before : start - 1]),
            )
        )
    if guard or "\n".join(lines[end:]).strip():
        raise SplitRefused("trailing text after the last statement")
    return imports, statements, banners


def _start(node: ast.stmt) -> int:
    decorators: list[ast.expr] = getattr(node, "decorator_list", [])
    return min([node.lineno, *(d.lineno for d in decorators)])


def _is_guard(node: ast.stmt) -> bool:
    """``if <bad>: raise ...`` -- an import-time check that binds nothing."""
    return (
        isinstance(node, ast.If)
        and not node.orelse
        and all(isinstance(s, ast.Raise) for s in node.body)
    )


# --------------------------------------------------------------------------
# Imports
# --------------------------------------------------------------------------

_Alias = tuple[str, str | None, str | None]  # module, member, asname


def _import_table(imports: list[ast.stmt]) -> dict[str, _Alias]:
    table: dict[str, _Alias] = {}

    def bind(name: str, alias: _Alias) -> None:
        # ``import a.b`` and ``import a.c`` both bind ``a``: one entry cannot
        # say which submodule the moved code needs.
        if table.setdefault(name, alias) != alias:
            raise SplitRefused(f"two imports bind {name}: {table[name]} and {alias}")

    for node in imports:
        if isinstance(node, ast.Import):
            for a in node.names:
                bind(a.asname or a.name.split(".")[0], (a.name, None, a.asname))
        elif isinstance(node, ast.ImportFrom) and node.module != "__future__":
            for a in node.names:
                bind(a.asname or a.name, (node.module or "", a.name, a.asname))
    return table


def _parse_import(line: str) -> tuple[str, _Alias]:
    ((name, alias),) = _import_table(ast.parse(line).body).items()
    return name, alias


def _member_key(member: str) -> tuple[int, str, str]:
    """ruff's isort ``order-by-type``: constants, classes, then the rest."""
    kind = (
        0 if len(member) > 1 and member.isupper() else 1 if member[:1].isupper() else 2
    )
    return kind, member.lower(), member


def render_imports(aliases: set[_Alias]) -> str:
    sections: dict[int, tuple[list[str], dict[str, list[tuple[str, str]]]]] = {}
    lone: dict[int, dict[str, list[str]]] = {}
    for module, member, asname in aliases:
        top = module.split(".")[0]
        rank = 0 if top in sys.stdlib_module_names else 2 if top == "app" else 1
        plain, froms = sections.setdefault(rank, ([], {}))
        if member is None:
            plain.append(f"import {module}" + (f" as {asname}" if asname else ""))
        elif asname and asname != member:
            # ruff keeps an aliased member on its own ``from`` line.
            lone.setdefault(rank, {}).setdefault(module, []).append(
                f"from {module} import {member} as {asname}"
            )
        else:
            froms.setdefault(module, []).append((member, member))
    out: list[str] = []
    for rank in sorted(sections):
        plain, froms = sections[rank]
        block = sorted(plain, key=str.lower)
        for module in sorted(set(froms) | set(lone.get(rank, {})), key=str.lower):
            entries: list[tuple[tuple[int, str, str], str]] = []
            if module in froms:
                members = sorted({m for m, _ in froms[module]}, key=_member_key)
                line = f"from {module} import {', '.join(members)}"
                if len(line) > LINE_LENGTH:
                    line = (
                        f"from {module} import (\n"
                        + "".join(f"    {m},\n" for m in members)
                        + ")"
                    )
                entries.append((_member_key(members[0]), line))
            for text in lone.get(rank, {}).get(module, []):
                entries.append(
                    (_member_key(text.split(" import ")[1].split()[0]), text)
                )
            block.extend(text for _, text in sorted(entries))
        out.append("\n".join(block))
    return "\n\n".join(out)


# --------------------------------------------------------------------------
# The split
# --------------------------------------------------------------------------


def _docstring(text: str) -> str:
    return f'"""{text.strip()}\n"""' if "\n" in text.strip() else f'"""{text}"""'


def _render_body(statements: list[_Statement], code: Mapping[int, str]) -> str:
    out = ""
    previous_block = False
    for i, st in enumerate(statements):
        text = (f"{st.comment}\n" if st.comment else "") + code[id(st)]
        if i:
            blanks = (
                2 if st.is_block or previous_block else min(max(st.blank_before, 0), 2)
            )
            out += "\n" * (blanks + 1)
        elif st.is_block or st.comment.startswith("# ---"):
            out += "\n"
        out += text
        previous_block = st.is_block
    return out


def _refuse_damaged(spec: SplitSpec, target_paths: Mapping[str, Path]) -> None:
    """Refuse a finished split whose files lost names: a no-op must mean intact."""
    wanted = {target_paths[t.module]: set(t.names) for t in spec.targets}
    if spec.whole and spec.reexport:
        wanted[module_path(spec.source, package=True)] = {
            n for t in spec.targets for n in t.names
        }
    for path, names in wanted.items():
        try:
            body = ast.parse(path.read_text(encoding="utf-8")).body
        except SyntaxError as exc:
            raise SplitRefused(f"{path} does not parse: {exc}") from exc
        have = {n for node in body for n in _bound(node)}
        have |= {
            a.asname or a.name
            for node in body
            if isinstance(node, ast.ImportFrom)
            for a in node.names
        }
        if names - have:
            raise SplitRefused(f"{path} no longer defines {sorted(names - have)}")


def _refuse_lost_comments(
    source: str, statements: list[_Statement], *, whole: bool
) -> None:
    """The header is re-rendered, so a comment inside it would vanish."""
    body = ast.parse(source).body
    header: list[ast.stmt] = [
        n for n in body if isinstance(n, ast.Import | ast.ImportFrom)
    ]
    if whole and not header and body and _is_docstring(body[0]):
        header = body[:1]
    if not header:
        return
    first, last = header[0].lineno, header[-1].end_lineno or header[-1].lineno
    if whole:  # nothing above the imports is kept either, bar the docstring
        first = 1
    for token in tokenize.generate_tokens(io.StringIO(source).readline):
        if token.type == tokenize.COMMENT and first <= token.start[0] <= last:
            raise SplitRefused(
                "a comment sits inside the source's import block or header: "
                f"line {token.start[0]}"
            )
    if whole and any(st.comment for st in statements if st.names == ("logger",)):
        raise SplitRefused("a comment above the logger has no destination")


def _refuse_split_state(statements: list[_Statement], home: Mapping[str, str]) -> None:
    """``global X`` across a move: every importer of X keeps its old binding."""
    moved = [st.node for st in statements if set(st.names) & set(home)]
    state = ops_split.global_rebinds([st.node for st in statements]) & set(home)
    state |= ops_split.global_rebinds(moved)
    if state:
        raise SplitRefused(f"'global' rebinds state this move splits: {sorted(state)}")


def _missing_packages(target_paths: Mapping[str, Path]) -> dict[Path, str | None]:
    """An empty ``__init__.py`` for each directory the split creates.

    An existing directory without one (``app``) is a namespace package on purpose.
    """
    made: dict[Path, str | None] = {}
    for path in target_paths.values():
        for folder in path.parents:
            if folder == BACKEND_DIR:
                break
            # A leftover ``__pycache__`` does not make a directory a package.
            if not folder.exists() or {p.name for p in folder.iterdir()} <= {
                "__pycache__"
            }:
                made[folder / "__init__.py"] = ""
    return made


def plan_split(spec: SplitSpec) -> dict[Path, str | None]:
    """New contents per path (``None`` deletes it); empty when already applied."""
    source_path = module_path(spec.source)
    target_paths = {t.module: module_path(t.module) for t in spec.targets}
    if spec.whole and not source_path.exists():
        missing = [str(p) for p in target_paths.values() if not p.exists()]
        if missing or not module_path(spec.source, package=True).exists():
            raise SplitRefused(f"source is gone but targets are missing: {missing}")
        _refuse_damaged(spec, target_paths)
        return {}
    # Bytes: ``read_text`` would translate the line endings checked for below.
    source = source_path.read_bytes().decode("utf-8")
    if "\r" in source:
        raise SplitRefused("source holds a carriage return")
    imports, statements, banners = _parse(source, lift_banners=spec.whole)
    defined = {n for st in statements for n in st.names}
    home: dict[str, str] = {}
    for target in spec.targets:
        for name in target.names:
            if name in home:
                raise SplitRefused(f"{name} is listed twice")
            home[name] = target.module
    present = defined & set(home)
    if not present and all(p.exists() for p in target_paths.values()):
        _refuse_damaged(spec, target_paths)
        read = free_names("\n\n".join(st.code for st in statements)) & set(home)
        if not statements or read - set(_import_table(imports)):
            raise SplitRefused(f"{source_path} lost code or an import of a moved name")
        return {}
    if spec.prepare:
        original = source
        for old, new in spec.prepare:
            if source.count(old) != 1:
                raise SplitRefused(
                    f"prepare edit matches {source.count(old)}x: {old[:60]!r}"
                )
            source = source.replace(old, new)
        imports, statements, banners = _parse(source, lift_banners=spec.whole)
        defined = {n for st in statements for n in st.names}
    else:
        original = source
    if set(home) - defined:
        raise SplitRefused(f"not defined in the source: {sorted(set(home) - defined)}")
    for st in statements:
        if len({home.get(n) for n in st.names}) > 1:
            raise SplitRefused(f"one statement binds names that part: {st.names}")
    existing = [str(p) for p in target_paths.values() if p.exists()]
    if existing:
        raise SplitRefused(f"target already exists: {existing}")
    _refuse_lost_comments(source, statements, whole=spec.whole)
    _refuse_split_state(statements, home)
    # A module logger is per-module state-free plumbing: every module that uses
    # it gets its own, so it is never listed.
    logger = [st for st in statements if st.names == ("logger",)]
    unlisted = defined - set(home) - {"logger"}
    if spec.whole and unlisted:
        raise SplitRefused(f"no destination for: {sorted(unlisted)}")
    if not spec.whole and not defined - set(home):
        # An emptied source is how a second run recognises lost code.
        raise SplitRefused("every statement would move: use whole=True")
    if not spec.whole and all(
        isinstance(n, ast.ImportFrom) and n.module == "__future__" for n in imports
    ):
        raise SplitRefused("a partial split needs an import block to rewrite")

    code: dict[int, str] = {}
    pending = dict(spec.rewrites)
    for st in statements:
        text = st.code
        for name in st.names:
            for old, new in pending.pop(name, ()):
                if text.count(old) != 1:
                    raise SplitRefused(f"{name}: rewrite matches {text.count(old)}x")
                text = text.replace(old, new)
        code[id(st)] = text
    if pending:
        raise SplitRefused(f"rewrites for unknown names: {sorted(pending)}")

    table = _import_table(imports)
    extra = dict(_parse_import(line) for line in spec.extra_imports.values())
    future = any(
        isinstance(n, ast.ImportFrom) and n.module == "__future__" for n in imports
    )
    edges: dict[str, set[str]] = {}

    def needs(module: str, own: list[_Statement]) -> tuple[set[_Alias], bool]:
        local = {n for st in own for n in st.names}
        free = free_names("\n\n".join(code[id(st)] for st in own))
        aliases: set[_Alias] = set()
        for name in sorted(free - local - {"logger"}):
            if name in home:
                aliases.add((home[name], name, None))
                edges.setdefault(module, set()).add(home[name])
            elif name in table:
                aliases.add(table[name])
            elif name in extra:
                aliases.add(extra[name])
            elif name in defined:
                raise SplitRefused(f"{module} would import {name} from the source")
            else:
                raise SplitRefused(f"{module}: {name} resolves nowhere")
        if "logger" in free and logger and module != spec.source:
            aliases |= {table[n] for n in free_names(logger[0].code) if n in table}
        return aliases, "logger" in free

    writes = _missing_packages(target_paths)
    used_banners: set[str] = set()
    for target in spec.targets:
        own = [st for st in statements if set(st.names) & set(target.names)]
        aliases, wants_logger = needs(target.module, own)
        parts = [_docstring(target.docstring)]
        if future:
            parts.append("from __future__ import annotations")
        if aliases:
            parts.append(render_imports(aliases))
        if wants_logger and logger:
            parts.append(logger[0].code)
        for title in target.banners:
            found = [b for b in banners if b.split("\n")[1] == f"# {title}"]
            if len(found) != 1:
                raise SplitRefused(f"banner {title!r} matches {len(found)}x")
            used_banners.add(found[0])
            parts.append(found[0])
        parts.append(_render_body(own, code))
        writes[target_paths[target.module]] = "\n\n".join(parts).rstrip("\n") + "\n"
    _refuse_cycles(edges)

    if spec.whole:
        lost = [b.split("\n")[1] for b in banners if b not in used_banners]
        if lost:
            raise SplitRefused(f"banners with no destination: {lost}")
        exports = sorted(home)
        parts = [_docstring(spec.init_docstring)]
        if spec.reexport:
            parts += [
                render_imports({(home[n], n, None) for n in exports}),
                "__all__ = [\n" + "".join(f'    "{n}",\n' for n in exports) + "]",
            ]
        writes[module_path(spec.source, package=True)] = "\n\n".join(parts) + "\n"
        writes[source_path] = None
    else:
        writes[source_path] = _render_remaining(
            source, original, statements, home, code, table, needs, spec.source
        )
    return writes


def _render_remaining(
    source: str,
    original: str,
    statements: list[_Statement],
    home: Mapping[str, str],
    code: Mapping[int, str],
    table: Mapping[str, _Alias],
    needs: Callable[[str, list[_Statement]], tuple[set[_Alias], bool]],
    module: str,
) -> str:
    """The source with moved statements cut and its import block recomputed."""
    lines = source.split("\n")
    kept = [st for st in statements if not set(st.names) & set(home)]
    aliases, _ = needs(module, kept)
    # An import nothing read before the move is there for its side effect or
    # for importers of this module; the move does not decide about it.
    read_before = free_names(
        "\n\n".join(st.code for st in _parse(original, lift_banners=False)[1])
    )
    aliases |= {a for n, a in table.items() if n not in read_before}
    real = [
        n
        for n in ast.parse(source).body
        if isinstance(n, ast.Import | ast.ImportFrom)
        and not (isinstance(n, ast.ImportFrom) and n.module == "__future__")
    ]
    first = real[0].lineno
    out = "\n".join(lines[: first - 1]) + "\n" + render_imports(aliases)
    previous: _Statement | None = None
    for st in kept:
        index = statements.index(st)
        if index == 0 or statements[index - 1] is previous:
            gap = list(st.gap)  # nothing was cut here: spacing stays as it was
        else:
            gap = "\n".join(st.gap).lstrip("\n").split("\n") if any(st.gap) else []
            block = st.is_block or (previous is None or previous.is_block)
            gap = [""] * (2 if block else max(st.blank_before, 1)) + gap
        out += "\n" + "\n".join([*gap, code[id(st)]])
        previous = st
    return out + "\n"


def _refuse_cycles(edges: Mapping[str, set[str]]) -> None:
    done: set[str] = set()

    def walk(module: str, trail: tuple[str, ...]) -> None:
        if module in trail:
            raise SplitRefused(f"import cycle: {' -> '.join([*trail, module])}")
        if module in done:
            return
        for dep in sorted(edges.get(module, ())):
            walk(dep, (*trail, module))
        done.add(module)

    for module in sorted(edges):
        walk(module, ())


def apply(writes: Mapping[Path, str | None]) -> None:
    """Write every file, or restore the originals if any step fails."""
    before = {p: p.read_bytes() if p.exists() else None for p in writes}
    try:
        for path, text in writes.items():
            if text is None:
                path.unlink()
                continue
            path.parent.mkdir(parents=True, exist_ok=True)
            staged = path.with_name(path.name + ".split-tmp")
            staged.write_bytes(text.encode("utf-8"))
            os.replace(staged, path)
    except BaseException:
        for path, data in before.items():
            path.with_name(path.name + ".split-tmp").unlink(missing_ok=True)
            if data is None:
                path.unlink(missing_ok=True)
            else:
                path.write_bytes(data)
        raise


def run(spec: SplitSpec) -> int:
    """CLI body shared by the split scripts."""
    try:
        writes = plan_split(spec)
    except SplitRefused as exc:
        print(f"REFUSED {spec.source}: {exc}", file=sys.stderr)
        return 1
    if not writes:
        print(f"no-op: {spec.source} is already split")
        return 0
    apply(writes)
    for path, text in writes.items():
        size = "deleted" if text is None else f"{text.count(chr(10))} lines"
        print(f"{path.relative_to(BACKEND_DIR).as_posix()}: {size}")
    return 0
