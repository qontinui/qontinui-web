#!/usr/bin/env python3
"""coord call-path gate: every (method, path) the backend sends to coord must be
in a committed lock that coord's own route catalog confirmed.

THE single home of this gate's logic. Plan:
``2026-12-23-web-coord-call-paths-have-no-contract-with-coords-route-table``.

qontinui-web calls coord by building URL strings, and nothing compared those
strings with coord's routes: ``POST /coord/devices/{id}/service-mint`` answered
404 for 5.5 months, unseen because every test mocked the method that sends it.

Two modes:

* ``check`` (the default, no network): the set enumerated from ``backend/app``
  must equal ``scripts/ci/coord_call_paths.tsv``, in both directions.
* ``refresh``: reads coord's catalog (``GET /coord/agent-doors``, or
  ``--catalog FILE``), matches every pair and rewrites the lock. It writes
  NOTHING while coord does not serve some pair, unless ``--pending`` declares it
  with an owner, a date and a reason. So a wrong path fails ``check`` (not in the
  lock) and cannot get into the lock unnoticed.

How a call is found
-------------------

By data flow, never by module path or a list of helper names, so moving a
sender does not blind the gate. A *sink* is an HTTP verb call (``.get(url)``,
``.request(method, url)``, ``.stream(...)``, ``websockets_connect(url)``). Its
URL is evaluated to every string it can be, and where that depends on a
parameter the parameter is replaced by the argument at each call site, until
nothing symbolic is left. A URL counts when it is built on a coord base:
``settings.COORD_URL`` / ``COORD_DEVICE_URL``, or anything derived from them.

What cannot be resolved is reported, never skipped:

* a sink whose path is not known statically needs a ``dynamic`` row;
* every expression that carries a coord base must feed an enumerated call.
  One that does not needs a ``dynamic`` row marked ``non_url``. Only uses that
  cannot be a request are exempt without a row: a truth test or comparison,
  text handed to a ``logger`` call or a raised exception, and ``len()`` /
  ``.startswith()``. A base inside any other call there is not exempt;
* a literal ``coord.qontinui.io`` in code (not a comment or docstring) needs a
  ``non_url`` row too.

Known limits, each a call the scan does not see or report:

* a coord URL built from neither a known base nor the literal host;
* ``svc.get(path)`` on a receiver of unknown type, when a program class has a
  sender with that verb name and ``path`` does not start with a literal ``/``:
  it cannot be told from ``dict.get``;
* a coord base read out of a dict or list that was passed to a function, a
  collection changed through a second name for it or emptied again, an attribute
  set through ``setattr`` or ``__dict__`` or by a model's own ``__init__(**data)``,
  and another module's variable assigned from outside (``module.NAME = ...``);
* a function used only as ``Annotated[..., Depends(fn)]``, and the name a
  ``case`` pattern binds;
* the other branch of a sender that calls itself, a value bound after a
  ``lambda`` that reads it, and a loop in a branch that may run zero times;
* a path given only to a class passed as a value (a factory), or to a method of
  an object of unknown type passed as a value;
* a function of a module held in a variable, or of an import that ``except
  ImportError`` replaces with something other than ``None``;
* a new caller of a helper whose path has a ``dynamic`` row: the row covers the
  helper, whoever calls it;
* the first of two definitions of one function in ``if``/``else`` or ``try``;
* a branch taken because a decorator, or a context manager other than
  ``suppress``, turned an exception into ``None``;
* a branch taken because the text ``"0"`` or ``"False"`` is true: those are read
  as the number and the flag.

Otherwise a value it cannot evaluate is taken every way it could go, each use on
its own. Write a method and a path that go together as two calls, or set both in
one ``if``/``else``, not in a table of pairs. The tests around a call of a shared
sender are not used (but for one on ``None``), so a function that picks between
two senders, or a sender that picks its verb by ``if body``, may get a pair nobody
sends: let the caller pick the sender, or pass the method on to one request.

A helper that returns a path must end every way out in ``return`` or ``raise``, or
its ``None`` counts; so does that of ``TABLE.get(key)``. An ``if`` around the use,
or before it an ``assert``, an ``if`` without ``else`` that leaves or an ``if``
that sets another value, rules it out by testing the result, not the key, for
truthiness, ``is None`` or ``is not None``.

One unquoted placeholder may stand for several route parameters (``owner/name``),
so a path that forgot one is accepted; the lock's ``coord route`` column shows
it. Request bodies and authentication are not checked.

The lock is tab-separated, one row per line, sorted: ``kind`` (``served`` |
``pending`` | ``dynamic``), ``method``, ``web template``, ``coord route``,
``mark``, ``owner``, ``date``, ``reason``; an empty column is ``-``. For a
``dynamic`` row the template column holds ``file::function::expression``, with
``#2``, ``#3`` for further occurrences in that function, and the method column
the methods sent there (``?`` if unknown, ``-`` for a ``non_url`` row).

Exit codes: 0 pass, 1 violation, 2 could not scan (see ``_gate_lib``).
"""

from __future__ import annotations

import argparse
import ast
import datetime
import difflib
import http.client
import itertools
import json
import math
import os
import re
import shlex
import string
import sys
import traceback
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import NoReturn

sys.path.insert(0, str(Path(__file__).resolve().parent))

from _gate_lib import (  # noqa: E402
    EXIT_VACUOUS,
    EXIT_VIOLATION,
    REPO_ROOT,
    err,
    note,
    require_nonempty,
)

COORD = "https://coord.qontinui.io"
COORD_HOST = "coord.qontinui.io"
USER_AGENT = "qontinui-web-coord-call-paths/1"
LOCK_FORMAT = "1"
COLUMNS = (
    "kind",
    "method",
    "web template",
    "coord route",
    "mark",
    "owner",
    "date",
    "reason",
)
KINDS = ("served", "pending", "dynamic")
LITERAL_PARAM = "literal_param"
NON_URL = "non_url"

BASE_SETTINGS = {"COORD_URL", "COORD_DEVICE_URL"}
VERBS = {"get", "post", "put", "patch", "delete", "head", "options"}
#: ``name(method, url)`` senders on an HTTP client.
METHOD_FIRST = {"request", "stream", "build_request"}
#: ``@router.get(...)``: FastAPI calls the function, and supplies its arguments.
ROUTE_DECORATORS = VERBS | {"api_route", "websocket"}
WEBSOCKET_MODULES = ("websockets", "websocket")
#: External calls whose result still holds a string passed to them.
PASS_THROUGH = {
    *("str", "cast", "URL", "urljoin", "quote", "quote_plus", "format", "join"),
    *("rstrip", "lstrip", "strip", "upper", "lower", "replace", "get"),
}
#: Calls whose result has the members of a collection written in the source.
DICT_VIEWS = {"items", "values", "keys"}
COLLECTORS = {"frozenset", "set", "tuple", "list", "sorted"}
#: Annotated types whose text cannot contain a ``/``.
SINGLE_SEGMENT_TYPES = ("UUID", "int", "uuid.UUID")
#: Methods that add members to a list, set or dict.
MUTATORS = {"append", "extend", "insert", "add", "update", "setdefault"}
#: More alternatives than this for one expression is reported as unresolved.
MAX_ALTS = 400
MAX_DEPTH = 25


class ScanError(Exception):
    """The gate could not run: exit 2, never a pass and never a violation."""


class TooManyError(ScanError):
    """More alternatives than ``MAX_ALTS`` for one call."""


# --------------------------------------------------------------------------
# Values: the strings an expression can be
# --------------------------------------------------------------------------


@dataclass(frozen=True)
class Site:
    """Where an expression is. ``key`` has no line number, so an unrelated edit
    above it does not invalidate a ``dynamic`` row."""

    file: str
    function: str
    expression: str
    line: int
    column: int = 0

    @property
    def key(self) -> str:
        return f"{self.file}::{self.function}::{self.expression}"

    @property
    def where(self) -> str:
        return f"{self.file}:{self.line}"


@dataclass(frozen=True)
class Lit:
    text: str


@dataclass(frozen=True)
class Base:
    """A coord base URL, with every expression it has passed through."""

    sites: frozenset[int]


@dataclass(frozen=True)
class Hole:
    """A value not known statically. ``single``: it cannot contain a ``/``."""

    single: bool
    origin: Site


@dataclass(frozen=True)
class Nothing(Hole):
    """``None``. A condition can decide on it; anywhere else it is a hole."""


@dataclass(frozen=True)
class Given(Hole):
    """A dict or list written out with members: not ``None``, and not empty."""


@dataclass(frozen=True)
class Branch(Hole):
    """Which way one ``if`` or ``case`` of ``func`` went, whatever it tests, so
    that values set in opposite branches are never combined."""

    func: Func


@dataclass(frozen=True)
class Param:
    """A function parameter, waiting for a call site."""

    func: Func
    name: str
    ops: tuple[str, ...] = ()
    #: As for ``Base``, when a coord base can arrive in this parameter.
    sites: frozenset[int] = frozenset()


Part = Lit | Base | Hole | Param
#: A coord base itself (``BASE``), an attribute name, a variable or parameter
#: of one function, or what a function returns.
type Carrier = str | tuple[Func, str] | Func
BASE = "<coord base>"


@dataclass(frozen=True)
class Cond:
    """``left in values`` (or not in, when ``positive`` is False)."""

    left: tuple[Part, ...]
    values: frozenset[str | None]
    positive: bool


@dataclass(frozen=True)
class Alt:
    parts: tuple[Part, ...]
    conds: frozenset[Cond] = frozenset()

    def text(self) -> str | None:
        """The string, when every part is known."""
        if all(isinstance(p, Lit) for p in self.parts):
            return "".join(p.text for p in self.parts if isinstance(p, Lit))
        return None

    @property
    def has_base(self) -> bool:
        return any(isinstance(p, Base) for p in self.parts)

    @property
    def is_none(self) -> bool:
        return len(self.parts) == 1 and isinstance(self.parts[0], Nothing)


def lit(text: str) -> Alt:
    return Alt((Lit(text),) if text else ())


def tidy(parts: Iterable[Part]) -> tuple[Part, ...]:
    out: list[Part] = []
    for part in parts:
        if isinstance(part, Lit):
            if not part.text:
                continue
            if out and isinstance(out[-1], Lit):
                out[-1] = Lit(out[-1].text + part.text)
                continue
        out.append(part)
    return tuple(out)


#: The values ``x or y`` passes over.
EMPTY: frozenset[str | None] = frozenset({"", None, "False", "0", "0.0"})
TAKEN: frozenset[str | None] = frozenset({"taken"})


def satisfiable(conds: Iterable[Cond]) -> bool:
    """False only when a condition is decidably false."""
    branches: dict[tuple[Part, ...], bool] = {}
    for cond in conds:
        if cond.values is TAKEN:
            if branches.setdefault(cond.left, cond.positive) != cond.positive:
                return False
            continue
        left = Alt(cond.left)
        value = left.text()
        given = len(cond.left) == 1 and isinstance(cond.left[0], Given)
        if value is None and not left.is_none and not given:
            continue
        if (not given and value in cond.values) != cond.positive:
            return False
    return True


def concat(groups: Iterable[list[Alt]], origin: Site) -> list[Alt]:
    """Every combination of one alternative per group, joined."""
    out = [Alt(())]
    for group in groups:
        merged = {
            Alt(tidy(a.parts + b.parts), a.conds | b.conds)
            for a, b in itertools.product(out, group)
            if satisfiable(a.conds | b.conds)
        }
        if len(merged) > MAX_ALTS:
            return [Alt((Hole(False, origin),))]
        out = list(merged)
    return out


def apply_op(op: str, parts: tuple[Part, ...]) -> tuple[Part, ...]:
    """Apply one string operation to a value, part by part."""
    name, _, arg = op.partition(":")
    out: list[Part] = []
    for index, part in enumerate(parts):
        if isinstance(part, Param):
            ends = {"lstrip": index == 0, "rstrip": index == len(parts) - 1}
            if name == "strip":
                ops = [f"{end}:{arg}" for end, here in ends.items() if here]
            else:
                ops = [op] if ends.get(name, True) else []
            out.append(replace(part, ops=(*part.ops, *ops)))
        elif isinstance(part, Hole):
            out.append(replace(part, single=part.single or op == "quote:"))
        elif isinstance(part, Lit):
            text = part.text
            if name in ("upper", "lower"):
                text = getattr(text, name)()
            elif name == "quote":
                text = urllib.parse.quote(text, safe=arg)
            elif name in ("rstrip", "strip") and index == len(parts) - 1:
                text = text.rstrip(arg or None)
            if name in ("lstrip", "strip") and index == 0:
                text = text.lstrip(arg or None)
            out.append(Lit(text))
        else:
            out.append(part)
    return tidy(out)


# --------------------------------------------------------------------------
# The program: modules, classes, functions
# --------------------------------------------------------------------------


@dataclass(eq=False)
class Class:
    name: str
    module: Module
    node: ast.ClassDef
    methods: dict[str, Func] = field(default_factory=dict)

    #: ``self.x = value`` anywhere in the class, and class-level ``x = value``.
    attrs: dict[str, list[tuple[ast.expr, Func]]] = field(default_factory=dict)
    annotations: dict[str, ast.expr] = field(default_factory=dict)


@dataclass(eq=False)
class Func:
    """A function, or a module's top level (``node`` is then an ``ast.Module``)."""

    qualname: str
    module: Module
    node: ast.AST
    owner: Class | None = None
    parent: Func | None = None
    params: list[str] = field(default_factory=list)
    keyword_only: set[str] = field(default_factory=set)
    defaults: dict[str, ast.expr] = field(default_factory=dict)
    annotations: dict[str, ast.expr] = field(default_factory=dict)
    vararg: bool = False
    is_property: bool = False
    is_static: bool = False
    is_route: bool = False
    returns: list[ast.expr] = field(default_factory=list)
    #: It has a bare ``return``, or may run off its end.
    returns_none: bool = False
    bindings: dict[str, list[Binding]] = field(default_factory=dict)
    functions: dict[str, Func] = field(default_factory=dict)
    #: name -> (module, the name in it, or None for the module itself)
    imports: dict[str, tuple[str, str | None]] = field(default_factory=dict)
    #: Names declared ``global`` / ``nonlocal`` here -> the scope that owns them.
    outer_names: dict[str, Func] = field(default_factory=dict)
    nodes: list[ast.AST] = field(default_factory=list)

    @property
    def is_module(self) -> bool:
        return isinstance(self.node, ast.Module)

    def owns(self, name: str) -> bool:
        return name in self.bindings or name in self.params

    @property
    def bound_params(self) -> list[str]:
        """Parameters a caller supplies: without ``self`` / ``cls``."""
        if self.owner and not self.is_static:
            return self.params[1:]
        return self.params


@dataclass(eq=False)
class Binding:
    node: ast.AST
    value: ast.expr | None
    #: Where ``value`` is evaluated: not the name's own scope after ``global``.
    scope: Func
    #: How ``value`` relates to the name: ``is`` it, or an ``item`` of it (a
    #: ``for`` target; ``index`` is its place in a tuple target).
    how: str = "is"
    index: int | None = None
    augmented: bool = False


@dataclass(eq=False)
class Module:
    name: str
    file: str
    tree: ast.Module
    is_package: bool
    top: Func = field(init=False)
    classes: dict[str, Class] = field(default_factory=dict)


def param_names(args: ast.arguments) -> list[ast.arg]:
    return [*args.posonlyargs, *args.args, *args.kwonlyargs]


class Builder(ast.NodeVisitor):
    """Index one module: scopes, bindings, classes, imports, parents."""

    def __init__(self, program: Program, module: Module) -> None:
        self.program = program
        self.module = module
        module.top = Func("<module>", module, module.tree)
        self.func = module.top
        self.cls: Class | None = None
        program.functions.append(module.top)

    def visit(self, node: ast.AST) -> None:
        self.program.scope_of[id(node)] = self.func
        self.func.nodes.append(node)
        for child in ast.iter_child_nodes(node):
            self.program.parent_of[id(child)] = node
        super().visit(node)

    # -- scopes ------------------------------------------------------------

    def _function(self, node: ast.FunctionDef | ast.AsyncFunctionDef) -> None:
        for expr in [*node.decorator_list, *node.args.defaults]:
            self.visit(expr)
        for default in node.args.kw_defaults:
            if default is not None:
                self.visit(default)
        outer, cls = self.func, self.cls
        prefix = "" if outer.is_module else outer.qualname + "."
        prefix = f"{cls.name}." if cls else prefix
        func = Func(prefix + node.name, self.module, node, cls, outer)
        args = node.args
        for arg in param_names(args):
            func.params.append(arg.arg)
            if arg.annotation is not None:
                func.annotations[arg.arg] = arg.annotation
        func.keyword_only = {a.arg for a in args.kwonlyargs}
        func.vararg = args.vararg is not None or args.kwarg is not None
        positional = [*args.posonlyargs, *args.args]
        if args.defaults:
            for arg, value in zip(
                positional[-len(args.defaults) :], args.defaults, strict=True
            ):
                func.defaults[arg.arg] = value
        for arg, kw_default in zip(args.kwonlyargs, args.kw_defaults, strict=True):
            if kw_default is not None:
                func.defaults[arg.arg] = kw_default
        for decorator in node.decorator_list:
            text = ast.unparse(decorator)
            func.is_property |= text.endswith("property")
            func.is_static |= text == "staticmethod"
            if isinstance(decorator, ast.Call):
                if isinstance(decorator.func, ast.Attribute):
                    func.is_route |= decorator.func.attr in ROUTE_DECORATORS
        if cls:
            cls.methods[node.name] = func
        else:
            outer.functions[node.name] = func
        self.program.functions.append(func)
        self.func, self.cls = func, None
        for statement in node.body:
            self.visit(statement)
        func.returns_none |= runs_on(node.body)
        self.func, self.cls = outer, cls

    visit_FunctionDef = _function
    visit_AsyncFunctionDef = _function

    def visit_ClassDef(self, node: ast.ClassDef) -> None:
        for expr in [*node.bases, *node.decorator_list]:
            self.visit(expr)
        outer = self.cls
        self.cls = Class(node.name, self.module, node)
        self.module.classes.setdefault(node.name, self.cls)
        for statement in node.body:
            self.visit(statement)
        self.cls = outer

    # -- bindings ----------------------------------------------------------

    def _bind(self, target: ast.expr, binding: Binding) -> None:
        if isinstance(target, ast.Name):
            if self.cls:
                self.cls.attrs.setdefault(target.id, [])
                if binding.value is not None:
                    self.cls.attrs[target.id].append((binding.value, self.func))
            else:
                holder = self.func.outer_names.get(target.id, self.func)
                holder.bindings.setdefault(target.id, []).append(binding)
        elif isinstance(target, ast.Attribute):
            # An unknown new value is recorded as the target itself, which
            # evaluates to a hole beside the attribute's other values.
            given: ast.expr = target
            if binding.value and binding.how == "is" and not binding.augmented:
                given = binding.value
            owner = self.func.owner
            if (
                owner
                and isinstance(target.value, ast.Name)
                and target.value.id == "self"
            ):
                owner.attrs.setdefault(target.attr, []).append((given, self.func))
            else:
                self.program.attribute_writes.append((target, given, self.func))
        elif isinstance(target, ast.Subscript):
            self.program.mutations.append((target.value, self.func))
        elif isinstance(target, ast.Tuple | ast.List):
            for index, item in enumerate(target.elts):
                value = binding.value
                how = binding.how
                place: int | None = index
                if how == "is":
                    if isinstance(value, ast.Tuple | ast.List) and len(
                        value.elts
                    ) == len(target.elts):
                        value, place = value.elts[index], None
                    else:
                        value, place = None, None
                self._bind(item, Binding(binding.node, value, self.func, how, place))

    def visit_Assign(self, node: ast.Assign) -> None:
        self.visit(node.value)
        for target in node.targets:
            self.visit(target)
            self._bind(target, Binding(node, node.value, self.func))

    def visit_AnnAssign(self, node: ast.AnnAssign) -> None:
        if node.value is not None:
            self.visit(node.value)
            self._bind(node.target, Binding(node, node.value, self.func))
        self.visit(node.target)
        if isinstance(node.target, ast.Name):
            holder = self.cls.annotations if self.cls else self.func.annotations
            holder.setdefault(node.target.id, node.annotation)
        elif isinstance(node.target, ast.Attribute) and self.func.owner:
            self.func.owner.annotations.setdefault(node.target.attr, node.annotation)

    def visit_AugAssign(self, node: ast.AugAssign) -> None:
        self.visit(node.target)
        self.visit(node.value)
        self._bind(node.target, Binding(node, node.value, self.func, augmented=True))

    def visit_NamedExpr(self, node: ast.NamedExpr) -> None:
        self.visit(node.value)
        self._bind(node.target, Binding(node, node.value, self.func))

    def _loop(self, node: ast.For | ast.AsyncFor | ast.comprehension) -> None:
        self._bind(node.target, Binding(node, node.iter, self.func, how="item"))
        self.generic_visit(node)

    visit_For = _loop
    visit_AsyncFor = _loop
    visit_comprehension = _loop

    def visit_withitem(self, node: ast.withitem) -> None:
        if node.optional_vars is not None:
            self._bind(node.optional_vars, Binding(node, None, self.func))
        self.generic_visit(node)

    def visit_ExceptHandler(self, node: ast.ExceptHandler) -> None:
        if node.name:
            self.func.bindings.setdefault(node.name, []).append(
                Binding(node, None, self.func)
            )
        self.generic_visit(node)

    def visit_Return(self, node: ast.Return) -> None:
        if node.value is None:
            self.func.returns_none = True
        else:
            self.func.returns.append(node.value)
        self.generic_visit(node)

    def visit_Global(self, node: ast.Global) -> None:
        for name in node.names:
            self.func.outer_names[name] = self.module.top

    def visit_Nonlocal(self, node: ast.Nonlocal) -> None:
        for name in node.names:
            holder = self.func.parent
            while holder and holder.parent and not holder.owns(name):
                holder = holder.parent
            self.func.outer_names[name] = holder or self.func

    def visit_Call(self, node: ast.Call) -> None:
        if isinstance(node.func, ast.Attribute) and node.func.attr in MUTATORS:
            self.program.mutations.append((node.func.value, self.func))
        self.generic_visit(node)

    # -- imports -----------------------------------------------------------

    def visit_Import(self, node: ast.Import) -> None:
        for alias in node.names:
            if alias.asname:
                self._import(alias.asname, alias.name, None)
            else:
                head = alias.name.split(".")[0]
                self._import(head, head, None)

    def _import(self, name: str, source: str, original: str | None) -> None:
        before = self.func.imports.setdefault(name, (source, original))
        if before != (source, original):
            sources = (before[0], source)
            self.program.double_imports.append((self.module.file, name, sources))

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        source = node.module or ""
        if node.level:
            package = self.module.name.split(".")
            drop = node.level - (1 if self.module.is_package else 0)
            package = package[: len(package) - drop] if drop else package
            source = ".".join([*package, source] if source else package)
        for alias in node.names:
            if alias.name == "*":
                self.program.star_imports.append((self.module.file, source))
                continue
            self._import(alias.asname or alias.name, source, alias.name)


def position(node: ast.AST) -> tuple[int, int]:
    return (getattr(node, "lineno", 0), getattr(node, "col_offset", 0))


def names(node: ast.expr, name: str) -> bool:
    """``node`` is the variable, or ``(variable := ...)``."""
    if isinstance(node, ast.NamedExpr):
        node = node.target
    return isinstance(node, ast.Name) and node.id == name


def end_position(node: ast.expr) -> tuple[int, int]:
    return (node.end_lineno or 0, node.end_col_offset or 0)


def runs_on(body: list[ast.stmt]) -> bool:
    """Whether what follows ``body`` may run: False only when it cannot."""
    last = body[-1]
    if isinstance(last, ast.Return | ast.Raise | ast.Continue | ast.Break):
        return False
    if isinstance(last, ast.If):
        return not last.orelse or runs_on(last.body) or runs_on(last.orelse)
    if isinstance(last, ast.With | ast.AsyncWith):
        return runs_on(last.body) or any(
            "suppress" in ast.unparse(item.context_expr) for item in last.items
        )
    if isinstance(last, ast.Try):
        if last.finalbody and not runs_on(last.finalbody):
            return False
        return runs_on(last.orelse or last.body) or any(
            runs_on(handler.body) for handler in last.handlers
        )
    if isinstance(last, ast.Match):
        final = last.cases[-1]
        rest = isinstance(final.pattern, ast.MatchAs) and final.pattern.pattern is None
        return (
            not rest
            or final.guard is not None
            or any(runs_on(case.body) for case in last.cases)
        )
    return True


def is_super(node: ast.expr) -> bool:
    return (
        isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
        and node.func.id == "super"
    )


@dataclass(eq=False)
class CallSite:
    """One call of a function; ``call`` is None for a reference that escapes."""

    call: ast.Call | None
    scope: Func
    node: ast.AST


class Program:
    """Every module under the scan root, parsed and cross-referenced."""

    def __init__(self, app_root: Path, repo_root: Path) -> None:
        self.modules: dict[str, Module] = {}
        self.functions: list[Func] = []
        self.scope_of: dict[int, Func] = {}
        self.parent_of: dict[int, ast.AST] = {}
        self.classes_seen: dict[tuple[ast.expr, Func], Class | None] = {}
        self.sites: dict[tuple[ast.AST, Func], Site] = {}
        self.bases_of: dict[Class, list[Class]] = {}
        self.derived: dict[Class, list[Class]] = {}
        #: ``receiver.attr = value``, and collections something is added to.
        self.attribute_writes: list[tuple[ast.Attribute, ast.expr, Func]] = []
        self.mutations: list[tuple[ast.expr, Func]] = []
        self.star_imports: list[tuple[str, str]] = []
        self.double_imports: list[tuple[str, str, tuple[str, str]]] = []
        self.files = 0
        for path in sorted(app_root.rglob("*.py")):
            file = path.relative_to(repo_root).as_posix()
            try:
                tree = ast.parse(path.read_text(encoding="utf-8"), filename=file)
            except (OSError, UnicodeDecodeError, SyntaxError) as exc:
                raise ScanError(f"cannot parse {file}: {exc}") from exc
            parts = list(path.relative_to(app_root.parent).with_suffix("").parts)
            is_package = parts[-1] == "__init__"
            if is_package:
                parts.pop()
            module = Module(".".join(parts), file, tree, is_package)
            self.modules[module.name] = module
            Builder(self, module).visit(tree)
            self.files += 1
        for file, source in self.star_imports:
            if source in self.modules:
                raise ScanError(
                    f"{file}: `from {source} import *` hides which senders it "
                    "uses. Import them by name."
                )
        for file, name, sources in self.double_imports:
            if any(source in self.modules for source in sources):
                raise ScanError(
                    f"{file}: `{name}` is imported from {' and '.join(sources)} in "
                    "one scope, which hides which one it is. Use two names."
                )
        for func in self.functions:
            for name in func.imports.keys() & func.bindings.keys():
                # ``except ImportError: name = None`` leaves the import.
                if all(
                    isinstance(b.value, ast.Constant) and b.value.value is None
                    for b in func.bindings[name]
                ):
                    del func.bindings[name]
        #: Methods by name, and attribute writes on receivers of unknown type.
        self.methods_named: dict[str, list[Func]] = {}
        for module in self.modules.values():
            for cls in module.classes.values():
                for name, method in cls.methods.items():
                    self.methods_named.setdefault(name, []).append(method)
        self.loose_writes: dict[str, list[tuple[ast.expr, Func]]] = {}
        self._place_attribute_writes()
        self.mutated = {self._variable(node, scope) for node, scope in self.mutations}

    def _place_attribute_writes(self) -> None:
        """File each ``receiver.attr = value`` under the receiver's class."""
        found = [self.class_of(t.value, scope) for t, _, scope in self.attribute_writes]
        for cls, (target, value, scope) in zip(
            found, self.attribute_writes, strict=True
        ):
            holder = cls.attrs if cls else self.loose_writes
            holder.setdefault(target.attr, []).append((value, scope))
        self.classes_seen.clear()  # The new values may name further classes.

    def _variable(self, node: ast.expr, scope: Func) -> tuple[Func | Class, str] | None:
        """The variable or class attribute an expression names."""
        found: object = None
        if isinstance(node, ast.Name):
            found = self.lookup(node.id, scope)
        elif isinstance(node, ast.Attribute):
            found = self.member(node, scope)
            cls = self.holder_class(node, scope)
            if found is None and cls:
                return self.declaring(cls, node.attr), node.attr
        return found if isinstance(found, tuple) else None

    def holder_class(self, node: ast.Attribute, scope: Func) -> Class | None:
        """The class behind ``Class.attr`` or ``instance.attr``."""
        if isinstance(node.value, ast.Name):
            found = self.lookup(node.value.id, scope)
            if isinstance(found, Class):
                return found
        return self.class_of(node.value, scope)

    def declaring(self, cls: Class, attr: str) -> Class:
        return next((c for c in self.bases(cls) if attr in c.attrs), cls)

    # -- navigation --------------------------------------------------------

    def ancestors(self, node: ast.AST) -> Iterator[tuple[ast.AST, ast.AST]]:
        """``(parent, child)`` pairs outwards, stopping at the function."""
        child = node
        while (parent := self.parent_of.get(id(child))) is not None:
            yield parent, child
            if isinstance(parent, ast.FunctionDef | ast.AsyncFunctionDef):
                return
            child = parent

    def site(self, node: ast.AST, scope: Func) -> Site:
        key = (node, scope)
        if key not in self.sites:
            text = " ".join(ast.unparse(node).split())
            self.sites[key] = Site(
                scope.module.file,
                scope.qualname,
                text,
                getattr(node, "lineno", 0),
                getattr(node, "col_offset", 0),
            )
        return self.sites[key]

    # -- names -------------------------------------------------------------

    def export(
        self, module_name: str, name: str, seen: frozenset[str] = frozenset()
    ) -> Module | Class | Func | tuple[Module, str] | None:
        """What ``from module_name import name`` yields, through re-exports."""
        module = self.modules.get(module_name)
        if module is None or module_name in seen:
            return None
        if name in module.top.functions:
            return module.top.functions[name]
        if name in module.classes:
            return module.classes[name]
        if name in module.top.bindings:
            return (module, name)
        if name in module.top.imports:
            return self._imported(module.top.imports[name], seen | {module_name})
        return self.modules.get(f"{module_name}.{name}")

    def _imported(
        self, given: tuple[str, str | None], seen: frozenset[str] = frozenset()
    ) -> Module | Class | Func | tuple[Module, str] | None:
        source, original = given
        if original is None:
            return self.modules.get(source)
        found = self.export(source, original, seen)
        return found or self.modules.get(f"{source}.{original}")

    def lookup(
        self, name: str, scope: Func
    ) -> Module | Class | Func | tuple[Func, str] | None:
        """Resolve a bare name; ``(scope, name)`` is a variable or parameter."""
        module = scope.module
        current: Func | None = scope
        while current is not None:
            if name in current.bindings or name in current.params:
                return (current, name)
            if name in current.functions:
                return current.functions[name]
            if name in current.imports and current is not module.top:
                found = self._imported(current.imports[name])
                break
            current = current.parent
        else:
            if name in module.classes:
                return module.classes[name]
            found = self.export(module.name, name)
        if isinstance(found, tuple):
            return (found[0].top, found[1])
        return found

    def imported_from(self, name: str, scope: Func) -> tuple[str, str | None] | None:
        """The external import behind a bare name, if it is one."""
        if isinstance(self.lookup(name, scope), tuple):
            return None
        current: Func | None = scope
        while current is not None:
            if name in current.imports:
                return current.imports[name]
            current = current.parent
        return scope.module.top.imports.get(name)

    # -- classes -----------------------------------------------------------

    def bases(self, cls: Class) -> list[Class]:
        """``cls`` and every program class it derives from."""
        if cls in self.bases_of:
            return self.bases_of[cls]
        out = self.bases_of[cls] = [cls]
        for current in out:
            for base in current.node.bases:
                found: object = None
                if isinstance(base, ast.Subscript):
                    base = base.value  # ``Base[T]``
                if isinstance(base, ast.Name):
                    found = self.lookup(base.id, current.module.top)
                elif isinstance(base, ast.Attribute):
                    found = self.member(base, current.module.top)
                if isinstance(found, Class) and found not in out:
                    out.append(found)
        return out

    def subclasses(self, cls: Class) -> list[Class]:
        """``cls`` and every program class that derives from it."""
        if not self.derived:
            for module in self.modules.values():
                for other in module.classes.values():
                    for base in self.bases(other):
                        self.derived.setdefault(base, []).append(other)
        return self.derived.get(cls, [cls])

    def related(self, cls: Class) -> list[Class]:
        """``cls``, its bases, and every class that derives from it."""
        return list(dict.fromkeys([*self.bases(cls), *self.subclasses(cls)]))

    def with_overrides(self, func: Func) -> list[Func]:
        """``func``, and the methods that override it in subclasses."""
        name = func.qualname.split(".")[-1]
        if func.owner is None or name == "__init__":
            return [func]
        found = [c.methods.get(name) for c in self.subclasses(func.owner)]
        return list(dict.fromkeys([func, *(f for f in found if f)]))

    def class_of_all(self, values: Iterable[tuple[ast.expr, Func]]) -> Class | None:
        """The class of a name given each of ``values``. One of unknown class
        makes it unknown; ``None`` is no receiver, so it does not count."""
        found = [
            self.class_of(value, scope)
            for value, scope in values
            if not (isinstance(value, ast.Constant) and value.value is None)
        ]
        known = [c for c in found if c]
        return self.single_class(known) if len(known) == len(found) else None

    def single_class(self, classes: Iterable[Class]) -> Class | None:
        """The class all of ``classes`` are, or None: unknown. A Protocol is
        unknown too, because any class with its methods may stand behind it."""
        found = list(dict.fromkeys(classes))
        for each in found:
            if all(each in self.bases(other) for other in found):
                bases = {ast.unparse(b) for b in each.node.bases}
                names = {b.split("[")[0].split(".")[-1] for b in bases}
                return None if "Protocol" in names else each
        return None

    def annotated_class(self, annotation: ast.expr, scope: Func) -> Class | None:
        """The program class an annotation names, through ``| None`` etc."""
        if isinstance(annotation, ast.Constant) and isinstance(annotation.value, str):
            try:
                annotation = ast.parse(annotation.value, mode="eval").body
            except SyntaxError:
                return None
        named: list[Class] = []
        for node in ast.walk(annotation):
            found: object = None
            if isinstance(node, ast.Name):
                found = self.lookup(node.id, scope)
            elif isinstance(node, ast.Attribute):
                found = self.member(node, scope)
            if isinstance(found, Class):
                named.append(found)
        return self.single_class(named)

    def class_of(self, node: ast.expr, scope: Func) -> Class | None:
        """The program class an expression is an instance of, if known."""
        key = (node, scope)
        if key not in self.classes_seen:
            # Set first: a value defined through itself has no known class.
            self.classes_seen[key] = None
            self.classes_seen[key] = self._class_of(node, scope)
        return self.classes_seen[key]

    def _class_of(self, node: ast.expr, scope: Func) -> Class | None:
        if isinstance(node, ast.Await):
            node = node.value
        if isinstance(node, ast.Name):
            if node.id in ("self", "cls"):
                current: Func | None = scope
                while current is not None:
                    if current.owner:
                        return current.owner
                    current = current.parent
            found = self.lookup(node.id, scope)
            if not isinstance(found, tuple):
                return None
            holder, name = found
            if name in holder.annotations:
                cls = self.annotated_class(holder.annotations[name], holder)
                if cls:
                    return cls
            bindings = holder.bindings.get(name, [])
            if name in holder.params or any(b.how != "is" for b in bindings):
                return None
            return self.class_of_all(
                (b.value, b.scope) for b in bindings if b.value is not None
            )
        if isinstance(node, ast.Call):
            target = self.callee(node.func, scope)
            if isinstance(target, Class):
                return target
            if isinstance(target, Func):
                returns = getattr(target.node, "returns", None)
                if returns is not None:
                    return self.annotated_class(returns, target.module.top)
            return None
        if isinstance(node, ast.Attribute):
            cls = self.class_of(node.value, scope)
            for each in self.bases(cls) if cls else []:
                if node.attr in each.annotations:
                    found_cls = self.annotated_class(
                        each.annotations[node.attr], each.module.top
                    )
                    if found_cls:
                        return found_cls
                if node.attr in each.attrs:
                    return self.class_of_all(each.attrs[node.attr])
        return None

    def member(
        self, node: ast.Attribute, scope: Func
    ) -> Module | Class | Func | tuple[Func, str] | None:
        """Resolve ``module.name`` / ``Class.name`` / ``instance.method``."""
        holder: object = None
        if is_super(node.value):
            for each in self.bases(scope.owner)[1:] if scope.owner else []:
                if node.attr in each.methods:
                    return each.methods[node.attr]
            return None
        if isinstance(node.value, ast.Name):
            holder = self.lookup(node.value.id, scope)
        elif isinstance(node.value, ast.Attribute):
            holder = self.member(node.value, scope)
        if isinstance(holder, Module):
            found = self.export(holder.name, node.attr)
            if isinstance(found, tuple):
                return (found[0].top, found[1])
            return found
        cls = holder if isinstance(holder, Class) else self.class_of(node.value, scope)
        for each in self.bases(cls) if cls else []:
            if node.attr in each.methods:
                return each.methods[node.attr]
        return None

    def callee(self, func: ast.expr, scope: Func) -> Class | Func | None:
        found: object = None
        if isinstance(func, ast.Call):
            if ast.unparse(func.func) == "type" and len(func.args) == 1:
                return self.class_of(func.args[0], scope)
        elif isinstance(func, ast.Name):
            if func.id == "cls":
                return self.class_of(func, scope)
            found = self.lookup(func.id, scope)
            if isinstance(found, tuple):
                holder, name = found
                values = holder.bindings.get(name, [])
                # An alias: ``send = _proxy_coord_get``.
                if name not in holder.params and len(values) == 1:
                    value = values[0].value
                    if isinstance(value, ast.Name) and value.id != name:
                        return self.callee(value, values[0].scope)
        elif isinstance(func, ast.Attribute):
            found = self.member(func, scope)
        return found if isinstance(found, Class | Func) else None


# --------------------------------------------------------------------------
# Evaluation and enumeration
# --------------------------------------------------------------------------


@dataclass(frozen=True)
class Record:
    """One request: its method and URL, with conditions that select it."""

    method: Alt
    url: Alt
    #: The sink, and where its path was given (a caller, for a shared sender).
    site: Site
    origin: Site

    @property
    def path_unknown(self) -> bool:
        """A parameter still stands where the path starts."""
        parts = self.url.parts
        after = next((i for i, p in enumerate(parts) if isinstance(p, Base)), -1) + 1
        return after < len(parts) and isinstance(parts[after], Param)

    def params(self) -> Iterator[Param]:
        for alt in (self.method, self.url):
            for part in alt.parts:
                if isinstance(part, Param):
                    yield part
            for cond in alt.conds:
                for part in cond.left:
                    if isinstance(part, Param):
                        yield part


@dataclass(frozen=True)
class Segment:
    text: str
    #: A placeholder that may stand for several path segments (``owner/name``).
    spans: bool = False

    @property
    def is_hole(self) -> bool:
        return "{}" in self.text

    @property
    def is_literal(self) -> bool:
        """Some of it is spelled out, so it can be misspelled."""
        return self.text != "{}"


@dataclass
class Scan:
    files: int = 0
    sites: int = 0
    #: (method, template) -> the segment shapes seen, and where.
    pairs: dict[tuple[str, str], dict[tuple[Segment, ...], Site]] = field(
        default_factory=dict
    )
    #: Sinks whose path is unknown, and base uses that feed no request, by the
    #: key a ``dynamic`` row carries.
    unresolved: dict[str, Site] = field(default_factory=dict)
    unaccounted: dict[str, Site] = field(default_factory=dict)
    #: The methods sent at each unresolved site, as its row states them.
    methods: dict[str, str] = field(default_factory=dict)


class Enumerator:
    def __init__(self, program: Program) -> None:
        self.program = program
        self.memo: dict[tuple[ast.expr, Func], list[Alt]] = {}
        self.active: set[tuple[ast.expr, Func]] = set()
        self.calls: dict[Func, list[CallSite]] = {}
        #: Method calls whose receiver type is unknown, by method name.
        self.loose_calls: dict[str, list[CallSite]] = {}
        self.consumed: set[int] = set()
        self.carriers: set[Carrier] = set()
        self.arrives: dict[tuple[Func, str], bool] = {}
        #: The ``+=`` bindings being evaluated: two in one loop read each other.
        self.adding: set[Binding] = set()
        self.case_tests: dict[ast.match_case, ast.expr] = {}
        self._index_calls()
        #: What a coord base could flow into.
        self.carriers = self._find_carriers()

    # -- call graph --------------------------------------------------------

    def _index_calls(self) -> None:
        program = self.program
        names = {f.qualname.split(".")[-1] for f in program.functions}
        for each_scope in program.functions:
            for alias, (_, original) in each_scope.imports.items():
                if original in names:
                    names.add(alias)
        for func in program.functions:
            for node in func.nodes:
                if isinstance(node, ast.Call):
                    target = program.callee(node.func, func)
                    if isinstance(target, Class):
                        for each in program.bases(target):
                            if "__init__" in each.methods:
                                target = each.methods["__init__"]
                                break
                    if isinstance(target, Func):
                        site = CallSite(node, func, node)
                        # ``super().f()`` runs that one method, no override.
                        called = node.func
                        fixed = isinstance(called, ast.Attribute) and is_super(
                            called.value
                        )
                        for each_target in (
                            [target] if fixed else program.with_overrides(target)
                        ):
                            self.calls.setdefault(each_target, []).append(site)
                    elif isinstance(node.func, ast.Attribute):
                        self.loose_calls.setdefault(node.func.attr, []).append(
                            CallSite(node, func, node)
                        )
                elif isinstance(node, ast.Name | ast.Attribute):
                    name = node.id if isinstance(node, ast.Name) else node.attr
                    if name not in names or not isinstance(node.ctx, ast.Load):
                        continue
                    parent = program.parent_of.get(id(node))
                    if isinstance(parent, ast.Call) and parent.func is node:
                        continue
                    found = program.callee(node, func)
                    if isinstance(found, Func) and not found.is_property:
                        self.calls.setdefault(found, []).append(
                            CallSite(None, func, node)
                        )

    # -- evaluating an expression ------------------------------------------

    def hole(self, node: ast.AST, scope: Func, single: bool = False) -> list[Alt]:
        return [Alt((Hole(single, self.program.site(node, scope)),))]

    def eval(self, node: ast.expr, scope: Func) -> list[Alt]:
        key = (node, scope)
        if key in self.memo:
            return self.memo[key]
        if key in self.active:
            return self.hole(node, scope)
        self.active.add(key)
        try:
            alts = self._eval(node, scope)
        finally:
            self.active.discard(key)
        # Which branch a called function took says nothing about this one.
        alts = unique(Alt(a.parts, frozenset(own(a.conds, scope))) for a in alts)
        if len(alts) > MAX_ALTS:
            alts = self.hole(node, scope)
        if isinstance(node, ast.Name | ast.Attribute | ast.Call):
            # Remember that the base went through this expression.
            here = frozenset({id(node)})
            alts = [Alt(self._passed(a.parts, here), a.conds) for a in alts]
        self.memo[key] = alts
        return alts

    def _carries(self, part: Part) -> bool:
        """A coord base, or a parameter one could arrive in."""
        return isinstance(part, Base) or (
            isinstance(part, Param) and (part.func, part.name) in self.carriers
        )

    def _passed(
        self, parts: tuple[Part, ...], sites: frozenset[int]
    ) -> tuple[Part, ...]:
        return tuple(
            replace(p, sites=p.sites | sites)
            if isinstance(p, Base | Param) and self._carries(p)
            else p
            for p in parts
        )

    def _eval(self, node: ast.expr, scope: Func) -> list[Alt]:
        origin = self.program.site(node, scope)
        if isinstance(node, ast.Constant):
            if node.value is None:
                return [Alt((Nothing(False, origin),))]
            if isinstance(node.value, bytes):
                return self.hole(node, scope)
            return [lit(str(node.value))]
        if isinstance(node, ast.JoinedStr):
            groups = []
            for value in node.values:
                if isinstance(value, ast.FormattedValue):
                    if value.format_spec is not None:
                        groups.append(self.hole(value.value, scope))
                    else:
                        groups.append(self._text(value.value, scope))
                else:
                    groups.append(self.eval(value, scope))
            return concat(groups, origin)
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
            return concat(
                [self._text(node.left, scope), self._text(node.right, scope)],
                origin,
            )
        if isinstance(node, ast.BoolOp):
            return self._bool_op(node, scope)
        if isinstance(node, ast.IfExp):
            return self._if_expression(node, scope)
        if isinstance(node, ast.Await | ast.NamedExpr):
            return self.eval(node.value, scope)
        if isinstance(node, ast.Name):
            return self._name(node, scope)
        if isinstance(node, ast.Attribute):
            return self._attribute(node, scope)
        if isinstance(node, ast.Subscript):
            return self._subscript(node, scope)
        if isinstance(node, ast.Call):
            return self._call(node, scope)
        members = (
            node.keys
            if isinstance(node, ast.Dict)
            else node.elts
            if isinstance(node, ast.List | ast.Tuple | ast.Set)
            else []
        )
        if any(m and not isinstance(m, ast.Starred) for m in members):
            return [Alt((Given(False, origin),))]
        return self.hole(node, scope)

    def _text(self, node: ast.expr, scope: Func) -> list[Alt]:
        """The values of ``node`` as text to join: ``None`` is never meant."""
        alts = [a for a in self.eval(node, scope) if not a.is_none]
        return alts or self.hole(node, scope)

    def _bool_op(self, node: ast.BoolOp, scope: Func) -> list[Alt]:
        """``x or y`` is ``y`` only when ``x`` is empty, which a caller of the
        function may decide."""
        if isinstance(node.op, ast.And):
            return unique(a for v in node.values for a in self.eval(v, scope))
        out: list[Alt] = []
        earlier: frozenset[Cond] = frozenset()
        for value in node.values[:-1]:
            alts = self.eval(value, scope)
            for alt in alts:
                if len(alt.parts) == 1 and isinstance(alt.parts[0], Param):
                    given = Cond(alt.parts, EMPTY, False)
                    out.append(Alt(alt.parts, alt.conds | earlier | {given}))
                    if len(alts) == 1:
                        earlier |= {replace(given, positive=True)}
                elif alt.parts and not alt.is_none:
                    out.append(Alt(alt.parts, alt.conds | earlier))
        last = self.eval(node.values[-1], scope)
        return unique([*out, *(Alt(a.parts, a.conds | earlier) for a in last)])

    def _if_expression(self, node: ast.IfExp, scope: Func) -> list[Alt]:
        out = []
        for branch, positive in ((node.body, True), (node.orelse, False)):
            conds = self.conditions(node.test, positive, scope)
            for alt in self.eval(branch, scope):
                if satisfiable(alt.conds | conds):
                    out.append(Alt(alt.parts, alt.conds | conds))
        return unique(out)

    def _name(self, node: ast.Name, scope: Func) -> list[Alt]:
        found = self.program.lookup(node.id, scope)
        if not isinstance(found, tuple) or self._lambda_parameter(node):
            return self.hole(node, scope)
        holder, name = found
        bindings = holder.bindings.get(name, [])
        reaching, open_ended = self._reaching(bindings, node, holder, scope)
        out: list[Alt] = []
        if open_ended and name in holder.params:
            conds = self._bound_when(None, reaching, node, holder, scope)
            out.append(Alt((Param(holder, name),), conds))
        for binding in reaching:
            conds = self._bound_when(binding, reaching, node, holder, scope)
            alts = self._binding(binding, name, node, holder)
            for alt in self._ruled(alts, binding, reaching, node, holder, scope):
                if satisfiable(alt.conds | conds):
                    out.append(Alt(alt.parts, alt.conds | conds))
        if not out and not reaching:
            return self.hole(node, scope)
        return unique(out)

    def _ruled(
        self,
        alts: list[Alt],
        binding: Binding,
        others: list[Binding],
        use: ast.Name,
        holder: Func,
        scope: Func,
    ) -> list[Alt]:
        """``alts`` without ``None``, if a test after ``binding`` rules it out."""
        if not any(a.is_none for a in alts):
            return alts
        tests = [
            *self._tests_at(use),
            *(step[1:] for step in self._skipped(binding, others, use, holder, scope)),
        ]
        if any(
            end_position(part) > position(binding.node)
            for test, positive in tests
            if test is not None
            for part in self._not_none(test, positive, use.id)
        ):
            return [a for a in alts if not a.is_none]
        return alts

    def _bound_when(
        self,
        binding: Binding | None,
        others: list[Binding],
        use: ast.AST,
        holder: Func,
        scope: Func,
    ) -> frozenset[Cond]:
        """The branches taken if ``use`` sees ``binding`` (None: the parameter):
        those around it, and not a later one that always binds the name anew."""
        if holder is not scope or not others:
            return frozenset()
        around = {id(p) for p, _ in self.program.ancestors(use)}
        out: frozenset[Cond] = frozenset()
        if binding is not None:
            for parent, child in self.program.ancestors(binding.node):
                if id(parent) not in around:
                    for step in self._arms(parent, child):
                        out |= self._outcome(*step, scope)
        for step in self._skipped(binding, others, use, holder, scope):
            out |= self._outcome(*step, scope)
        return out

    def _skipped(
        self,
        binding: Binding | None,
        others: list[Binding],
        use: ast.AST,
        holder: Func,
        scope: Func,
    ) -> Iterator[tuple[ast.AST, ast.expr | None, bool]]:
        """The later branches that bind the name anew, so were not taken if
        ``use`` sees ``binding``; as ``_arms`` gives them."""
        if holder is not scope:
            return
        around = {id(p) for p, _ in self.program.ancestors(use)}
        start = position(binding.node) if binding is not None else (0, 0)
        for other in others:
            arm = self.program.parent_of.get(id(other.node))
            branch = arm
            if isinstance(arm, ast.match_case):
                branch = self.program.parent_of.get(id(arm))
            if (
                arm is None
                or branch is None
                or id(branch) in around
                or not start < position(branch) < position(use)
                or not self._certain(branch, use)
            ):
                continue
            child = arm if arm is not branch else other.node
            for node, test, positive in self._arms(branch, child)[-1:]:
                if isinstance(node, ast.match_case):
                    test = None  # An earlier case may have taken the same value.
                yield node, test, not positive

    def _arms(
        self, parent: ast.AST, child: ast.AST
    ) -> list[tuple[ast.AST, ast.expr | None, bool]]:
        """What running ``child`` says about the branches of ``parent``: each
        one's node, its test if it is a plain one, and the outcome."""
        if isinstance(parent, ast.If | ast.IfExp) and child is not parent.test:
            body = parent.body
            inside = child is body or (isinstance(body, list) and child in body)
            return [(parent, parent.test, inside)]
        if isinstance(parent, ast.Match) and isinstance(child, ast.match_case):
            index = parent.cases.index(child)
            return [
                (case, self._case_test(parent, case), case is child)
                for case in parent.cases[: index + 1]
            ]
        return []

    def _case_test(self, match: ast.Match, case: ast.match_case) -> ast.expr | None:
        """``case "a" | "b":`` as the comparison it makes."""
        pattern = case.pattern
        options = pattern.patterns if isinstance(pattern, ast.MatchOr) else [pattern]
        values = [p.value for p in options if isinstance(p, ast.MatchValue)]
        if case.guard is not None or len(values) != len(options):
            return None
        if case not in self.case_tests:
            self.case_tests[case] = ast.Compare(
                match.subject, [ast.In()], [ast.Tuple(list(values), ast.Load())]
            )
        return self.case_tests[case]

    def _outcome(
        self, node: ast.AST, test: ast.expr | None, positive: bool, scope: Func
    ) -> frozenset[Cond]:
        out = self.conditions(test, positive, scope) if test else frozenset()
        if any(
            isinstance(p, ast.For | ast.AsyncFor | ast.While)
            for p, _ in self.program.ancestors(node)
        ):
            return out  # It may go the other way in the next round.
        if isinstance(node, ast.match_case):
            line, column = position(node.pattern)
        else:
            line, column = position(node)
        site = Site(scope.module.file, scope.qualname, "", line, column)
        return out | {Cond((Branch(False, site, scope),), TAKEN, positive)}

    def _not_none(
        self, test: ast.expr, positive: bool, name: str
    ) -> Iterator[ast.expr]:
        """The parts of ``test`` that say, by this outcome, that the variable is
        not ``None``."""
        if isinstance(test, ast.UnaryOp) and isinstance(test.op, ast.Not):
            yield from self._not_none(test.operand, not positive, name)
        elif isinstance(test, ast.BoolOp):
            if isinstance(test.op, ast.And) == positive:
                for value in test.values:
                    yield from self._not_none(value, positive, name)
        elif isinstance(test, ast.Compare) and len(test.ops) == 1:
            right = test.comparators[0]
            if (
                names(test.left, name)
                and isinstance(right, ast.Constant)
                and right.value is None
                and isinstance(test.ops[0], ast.IsNot if positive else ast.Is)
            ):
                yield test
        elif positive and names(test, name):
            yield test

    def _lambda_parameter(self, node: ast.Name) -> bool:
        return any(
            isinstance(p, ast.Lambda)
            and node.id in {a.arg for a in param_names(p.args)}
            for p, _ in self.program.ancestors(node)
        )

    def _reaching(
        self, bindings: list[Binding], use: ast.AST, holder: Func, scope: Func
    ) -> tuple[list[Binding], bool]:
        """The bindings a use can see, and whether none of them is certain."""
        if holder is not scope:
            # A closure or module variable: any binding may have run.
            return bindings, True
        chain = {id(use)} | {id(p) for p, _ in self.program.ancestors(use)}
        loops = {
            id(p)
            for p, _ in self.program.ancestors(use)
            if isinstance(p, ast.For | ast.AsyncFor | ast.While)
        }
        reaching: list[Binding] = []
        open_ended = True
        for binding in bindings:
            node = binding.node
            if isinstance(node, ast.comprehension):
                parent = self.program.parent_of.get(id(node))
                if id(parent) in chain:
                    return [binding], False
                continue
            if id(node) in chain and not isinstance(
                node, ast.For | ast.AsyncFor | ast.NamedExpr
            ):
                # ``x = f(x)``: the right side reads the earlier value.
                looped = any(id(p) in loops for p, _ in self.program.ancestors(node))
                if looped:
                    reaching.append(binding)
                continue
            if position(node) > position(use):
                if any(id(p) in loops for p, _ in self.program.ancestors(node)):
                    reaching.append(binding)
                continue
            if self._certain(node, use):
                reaching, open_ended = [], False
            reaching.append(binding)
        return reaching, open_ended

    def _certain(self, binding: ast.AST, use: ast.AST) -> bool:
        """The binding always runs before the use: its block encloses the use."""
        if isinstance(binding, ast.For | ast.AsyncFor):
            return any(p is binding for p, _ in self.program.ancestors(use))
        block = self._block(binding)
        return block is not None and any(
            self._block(child) == block
            for child in [use, *(p for p, _ in self.program.ancestors(use))]
        )

    def _block(self, node: ast.AST) -> tuple[int, str] | None:
        """Which statement list ``node`` sits directly in."""
        parent = self.program.parent_of.get(id(node))
        if parent is None or not isinstance(node, ast.stmt):
            return None
        for name, value in ast.iter_fields(parent):
            if isinstance(value, list) and any(item is node for item in value):
                return (id(parent), name)
        return None

    def _binding(
        self, binding: Binding, name: str, use: ast.Name, holder: Func
    ) -> list[Alt]:
        if binding.value is None:
            return self.hole(use, holder)
        if binding.augmented:
            assert isinstance(binding.node, ast.AugAssign)
            if not isinstance(binding.node.op, ast.Add) or binding.scope != holder:
                return self.hole(use, holder)
            if binding in self.adding:
                return []  # A further round: the hole added below stands for it.
            self.adding.add(binding)
            try:
                before = self._before(binding, name, holder)
            finally:
                self.adding.discard(binding)
            groups = [before, self.eval(binding.value, holder)]
            origin = self.program.site(use, holder)
            once = concat(groups, origin)
            if any(
                isinstance(p, ast.For | ast.AsyncFor | ast.While)
                for p, _ in self.program.ancestors(binding.node)
            ):
                # Each further round adds more.
                return once + concat([once, self.hole(use, holder)], origin)
            return once
        if binding.how == "item":
            values = self._items(binding.value, binding.scope)
            if values is None:
                return self.hole(use, holder)
            out: list[Alt] = []
            for value, scope in values:
                if binding.index is not None:
                    if (
                        not isinstance(value, ast.Tuple | ast.List)
                        or len(value.elts) <= binding.index
                    ):
                        return self.hole(use, holder)
                    value = value.elts[binding.index]
                out.extend(self.eval(value, scope))
            return out
        return self.eval(binding.value, binding.scope)

    def _before(self, binding: Binding, name: str, holder: Func) -> list[Alt]:
        """The value of ``name`` just before ``name += ...``."""
        target = binding.node.target  # type: ignore[attr-defined]
        earlier = [
            b for b in holder.bindings.get(name, []) if b.node is not binding.node
        ]
        reaching, open_ended = self._reaching(earlier, target, holder, holder)
        out: list[Alt] = []
        if open_ended and name in holder.params:
            out.append(Alt((Param(holder, name),)))
        for each in reaching:
            alts = self._binding(each, name, target, holder)
            out.extend(self._ruled(alts, each, reaching, target, holder, holder))
        return unique(out) or self.hole(target, holder)

    # -- collections known statically --------------------------------------

    def _definition(self, node: ast.expr, scope: Func) -> tuple[ast.expr, Func] | None:
        """Follow a name to the single expression that defines it."""
        for _ in range(6):
            found: object = None
            if isinstance(node, ast.Name):
                found = self.program.lookup(node.id, scope)
            elif isinstance(node, ast.Attribute):
                found = self.program.member(node, scope)
                if found is None:
                    cls = self.program.holder_class(node, scope)
                    if cls:
                        related = self.program.related(cls)
                        given = [
                            *(v for c in related for v in c.attrs.get(node.attr, [])),
                            *self.program.loose_writes.get(node.attr, []),
                        ]
                        changed = any(
                            (c, node.attr) in self.program.mutated for c in related
                        )
                        settable = any(self._is_field(c, node.attr) for c in related)
                        if len(given) == 1 and not changed and not settable:
                            node, scope = given[0]
                            continue
                    return None
            else:
                return node, scope
            if not isinstance(found, tuple):
                return None
            holder, name = found
            values = holder.bindings.get(name, [])
            if name in holder.params or len(values) != 1:
                return None
            if found in self.program.mutated:
                return None
            binding = values[0]
            if binding.value is None or binding.how != "is" or binding.augmented:
                return None
            node, scope = binding.value, binding.scope
        return None

    def _items(self, node: ast.expr, scope: Func) -> list[tuple[ast.expr, Func]] | None:
        """The members of a collection written out in the source."""
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr in DICT_VIEWS
            and not node.args
        ):
            found = self._definition(node.func.value, scope)
            if found is None or not isinstance(found[0], ast.Dict):
                return None
            table, owner = found
            assert isinstance(table, ast.Dict)
            if any(k is None for k in table.keys):
                return None
            keys = [k for k in table.keys if k is not None]
            if node.func.attr == "keys":
                return [(k, owner) for k in keys]
            if node.func.attr == "values":
                return [(v, owner) for v in table.values]
            return [
                (ast.Tuple([k, v], ast.Load()), owner)
                for k, v in zip(keys, table.values, strict=True)
            ]
        found = self._definition(node, scope)
        if found is None:
            return None
        node, scope = found
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id in COLLECTORS
            and len(node.args) == 1
        ):
            return self._items(node.args[0], scope)
        if isinstance(node, ast.Dict) and all(k is not None for k in node.keys):
            return [(k, scope) for k in node.keys if k is not None]
        if isinstance(node, ast.Tuple | ast.List | ast.Set):
            if any(isinstance(e, ast.Starred) for e in node.elts):
                return None
            return [(e, scope) for e in node.elts]
        return None

    def _strings(self, node: ast.expr, scope: Func) -> frozenset[str | None] | None:
        items = self._items(node, scope)
        if items is None:
            return None
        out: set[str | None] = set()
        for value, owner in items:
            alts = self.eval(value, owner)
            if len(alts) != 1:
                return None
            text = alts[0].text()
            if text is None and not alts[0].is_none:
                return None
            out.add(text)
        return frozenset(out)

    def _table(
        self,
        table: ast.expr,
        key: ast.expr,
        scope: Func,
    ) -> list[Alt] | None:
        """``TABLE[key]`` for a dict written out in the source."""
        found = self._definition(table, scope)
        if found is None or not isinstance(found[0], ast.Dict):
            return None
        node, owner = found
        assert isinstance(node, ast.Dict)
        if any(k is None for k in node.keys):
            return None
        wanted = {alt.text() for alt in self.eval(key, scope)}
        out: list[Alt] = []
        for each_key, value in zip(node.keys, node.values, strict=True):
            assert each_key is not None
            names = {alt.text() for alt in self.eval(each_key, owner)}
            if None in wanted or None in names or wanted & names:
                out.extend(self.eval(value, owner))
        return unique(out)

    def _has_key(self, table: ast.expr, get: ast.Call, scope: Func) -> bool:
        """Every value of the key of ``table.get(key)`` is in the table."""
        found = self._definition(table, scope)
        assert found is not None and isinstance(found[0], ast.Dict)
        keys = {
            alt.text()
            for key in found[0].keys
            if key is not None
            for alt in self.eval(key, found[1])
        }
        wanted = {alt.text() for alt in self.eval(get.args[0], scope)}
        return None not in keys | wanted and wanted <= keys

    # -- attributes, subscripts, calls -------------------------------------

    def _attribute(self, node: ast.Attribute, scope: Func) -> list[Alt]:
        if node.attr in BASE_SETTINGS:
            return [Alt((Base(frozenset()),))]
        found = self.program.member(node, scope)
        if isinstance(found, tuple):
            holder, name = found
            out = [
                a
                for b in holder.bindings.get(name, [])
                for a in self._binding(b, name, ast.Name(name, ast.Load()), holder)
            ]
            return unique(out) or self.hole(node, scope)
        if isinstance(found, Func):
            if not found.is_property:
                return self.hole(node, scope)
            return self._returned_by(self.program.with_overrides(found))
        cls = self.program.holder_class(node, scope)
        if cls:
            on_class = isinstance(node.value, ast.Name) and isinstance(
                self.program.lookup(node.value.id, scope), Class
            )
            out = self._attribute_values(cls, node, scope, on_class)
            if out:
                return out
        elif node.attr in self.carriers:
            # The receiver's type is unknown, but some class keeps a coord base
            # under this name.
            based = unique(
                a
                for module in self.program.modules.values()
                for each in module.classes.values()
                for value, owner in each.attrs.get(node.attr, [])
                for a in self.eval(value, owner)
                if self._may_be_coord(a)
            )
            if based:
                return based
        elif named := self._loose_methods(node.attr, is_property=True):
            return self._returned_by(named)
        if node.attr == "value":
            inner = self.eval(node.value, scope)
            if all(not isinstance(p, Hole) for a in inner for p in a.parts):
                return inner
        return self.hole(node, scope)

    def _attribute_values(
        self, cls: Class, node: ast.Attribute, scope: Func, on_class: bool
    ) -> list[Alt]:
        """Every value ``node.attr`` is given on ``cls`` and related classes."""
        program = self.program
        related = program.related(cls)
        given = [v for each in related for v in each.attrs.get(node.attr, [])]
        if not given and not any(self._is_field(c, node.attr) for c in related):
            return []
        given += program.loose_writes.get(node.attr, [])
        out = [a for value, owner in given for a in self.eval(value, owner)]
        if on_class or any("__init__" in each.methods for each in program.bases(cls)):
            return unique(out)
        for each in related:
            if not self._is_field(each, node.attr):
                continue
            annotation = each.annotations[node.attr]
            # A field of a dataclass or model: the caller may pass any value.
            allowed = self._annotation_alts(annotation, each.module.top)
            if allowed:
                out += allowed
                continue
            single = ast.unparse(annotation) in SINGLE_SEGMENT_TYPES
            out += self.hole(node, scope, single)
        return unique(out)

    def _is_field(self, cls: Class, attr: str) -> bool:
        """A field of a dataclass or model, which its caller may set."""
        annotation = cls.annotations.get(attr)
        return (
            annotation is not None
            and "ClassVar" not in ast.unparse(annotation)
            and bool(cls.node.decorator_list or cls.node.bases)
            and not any("__init__" in c.methods for c in self.program.bases(cls))
        )

    def _loose_methods(self, name: str, is_property: bool) -> list[Func]:
        """Methods of that name returning a coord base, whatever the class."""
        return [
            f
            for f in self.program.methods_named.get(name, [])
            if f.is_property == is_property and f in self.carriers
        ]

    def _returned_by(self, funcs: list[Func]) -> list[Alt]:
        return unique(a for func in funcs for a in self._returned(func))

    def _subscript(self, node: ast.Subscript, scope: Func) -> list[Alt]:
        if isinstance(node.slice, ast.Slice):
            # ``base[len("https://"):]`` is still the base.
            alts = self._text(node.value, scope)
            if all(a.has_base for a in alts):
                return alts
            return self.hole(node, scope)
        return self._table(node.value, node.slice, scope) or self.hole(node, scope)

    def _returned(self, func: Func) -> list[Alt]:
        out = [a for r in func.returns for a in self.eval(r, func)]
        if out and func.returns_none:
            out.append(self._none(func.node, func, f"None from {func.qualname}"))
        return unique(out)

    def _none(self, node: ast.AST, scope: Func, name: str = "") -> Alt:
        site = self.program.site(node, scope)
        return Alt((Nothing(False, replace(site, expression=name or site.expression)),))

    def _call(self, node: ast.Call, scope: Func) -> list[Alt]:
        targets = self._targets(node, scope)
        if targets:
            site = CallSite(node, scope, node)
            out = [
                a
                for target in targets
                for alt in self._returned(target)
                for a in self._substitute(alt, target, site)
            ]
            return unique(out) or self.hole(node, scope)
        name = self._external_name(node.func, scope)
        result = self._string_function(node, name, scope)
        if result is None and isinstance(node.func, ast.Attribute):
            result = self._method(node, node.func, scope)
        return result if result is not None else self.hole(node, scope)

    def _targets(self, node: ast.Call, scope: Func) -> list[Func]:
        """The program functions a call may run."""
        target = self.program.callee(node.func, scope)
        if isinstance(target, Func):
            if isinstance(node.func, ast.Attribute) and not is_super(node.func.value):
                return self.program.with_overrides(target)
            return [target]
        if target is None and isinstance(node.func, ast.Attribute):
            if self.program.class_of(node.func.value, scope) is None:
                return self._loose_methods(node.func.attr, is_property=False)
        return []

    def _external_name(self, func: ast.expr, scope: Func) -> str:
        if isinstance(func, ast.Attribute):
            return func.attr
        if not isinstance(func, ast.Name):
            return ""
        imported = self.program.imported_from(func.id, scope)
        return (imported and imported[1]) or func.id

    def _string_function(
        self, node: ast.Call, name: str, scope: Func
    ) -> list[Alt] | None:
        """A library function whose result is built from its arguments."""
        if name in ("quote", "quote_plus") and node.args:
            return self._quote(node, name, scope)
        if name == "urljoin" and len(node.args) == 2:
            return self._join(node, scope)
        if name in ("URL", "str") and node.args:
            return self.eval(node.args[0], scope)
        if name == "cast" and len(node.args) == 2:
            return self.eval(node.args[1], scope)
        if name == "getattr" and len(node.args) >= 2:
            attr = node.args[1]
            if isinstance(attr, ast.Constant) and attr.value in BASE_SETTINGS:
                return [Alt((Base(frozenset()),))]
        return None

    def _join(self, node: ast.Call, scope: Func) -> list[Alt]:
        return concat(
            [
                [
                    Alt(apply_op("rstrip:/", a.parts), a.conds)
                    for a in self.eval(node.args[0], scope)
                ],
                [lit("/")],
                [
                    Alt(apply_op("lstrip:/", a.parts), a.conds)
                    for a in self.eval(node.args[1], scope)
                ],
            ],
            self.program.site(node, scope),
        )

    def _quote(self, node: ast.Call, name: str, scope: Func) -> list[Alt]:
        safe: str | None = "/" if name == "quote" else ""
        given = [k.value for k in node.keywords if k.arg == "safe"] + node.args[1:2]
        if given:
            value = given[0]
            safe = str(value.value) if isinstance(value, ast.Constant) else "/"
        return [
            Alt(apply_op(f"quote:{safe}", a.parts), a.conds)
            for a in self.eval(node.args[0], scope)
        ] or self.hole(node, scope)

    def _method(
        self, node: ast.Call, func: ast.Attribute, scope: Func
    ) -> list[Alt] | None:
        name = func.attr
        if name == "format":
            return self._format(node, func, scope)
        if name in ("rstrip", "lstrip", "strip", "upper", "lower"):
            arg = ""
            if node.args:
                given = node.args[0]
                if not isinstance(given, ast.Constant):
                    return None
                arg = str(given.value)
            return [
                Alt(apply_op(f"{name}:{arg}", a.parts), a.conds)
                for a in self.eval(func.value, scope)
            ]
        if name == "replace" and len(node.args) >= 2:
            # ``base.replace("http", "ws", 1)``: the scheme changes, not the coord.
            alts = self._text(func.value, scope)
            pair = [a.value for a in node.args[:2] if isinstance(a, ast.Constant)]
            if len(pair) == 2 and all(a.has_base for a in alts):
                if str(pair[0]).startswith("http"):
                    return alts
            return None
        if name == "get" and node.args:
            values = self._table(func.value, node.args[0], scope)
            if values is not None:
                for default in node.args[1:2]:
                    values = [*values, *self.eval(default, scope)]
                if len(node.args) == 1 and not self._has_key(func.value, node, scope):
                    values = [*values, self._none(node, scope)]
                return unique(values)
        if name == "join" and len(node.args) == 1:
            items = self._items(node.args[0], scope)
            if items:
                groups: list[list[Alt]] = []
                for index, (value, owner) in enumerate(items):
                    if index:
                        groups.append(self.eval(func.value, scope))
                    groups.append(self.eval(value, owner))
                return concat(groups, self.program.site(node, scope))
        return None

    def _format(
        self, node: ast.Call, func: ast.Attribute, scope: Func
    ) -> list[Alt] | None:
        keywords = {k.arg: k.value for k in node.keywords}
        if None in keywords or any(isinstance(a, ast.Starred) for a in node.args):
            return None
        out: list[Alt] = []
        for template in self.eval(func.value, scope):
            text = template.text()
            if text is None:
                return None
            groups: list[list[Alt]] = []
            position = 0
            try:
                pieces = list(string.Formatter().parse(text))
            except ValueError:
                return None
            for literal, name, spec, _ in pieces:
                groups.append([lit(literal)])
                if name is None:
                    continue
                value: ast.expr | None = None
                if name == "" or name.isdigit():
                    index = int(name) if name else position
                    position += 1
                    value = node.args[index] if index < len(node.args) else None
                else:
                    value = keywords.get(name)
                if value is None or spec:
                    return None
                groups.append(self._text(value, scope))
            out.extend(concat(groups, self.program.site(node, scope)))
        return unique(out)

    # -- parameters --------------------------------------------------------

    def _argument(self, func: Func, name: str, site: CallSite) -> list[Alt]:
        """What ``func``'s parameter ``name`` is at one call site."""
        call = site.call
        if call is None:
            return self._unbound(func, name, site)
        for keyword in call.keywords:
            if keyword.arg == name:
                return self.eval(keyword.value, site.scope)
        positional = [p for p in func.bound_params if p not in func.keyword_only]
        if name in positional:
            index = positional.index(name)
            before = call.args[: index + 1]
            if any(isinstance(a, ast.Starred) for a in before):
                return self.hole(call, site.scope)
            if index < len(call.args):
                return self.eval(call.args[index], site.scope)
        if any(k.arg is None for k in call.keywords):
            return self.hole(call, site.scope)
        if name in func.defaults:
            return self.eval(func.defaults[name], func.module.top)
        return self.hole(call, site.scope)

    def _unbound(self, func: Func, name: str, site: CallSite | None) -> list[Alt]:
        """A parameter nobody in the program supplies: FastAPI does, or a
        caller that only holds a reference. Its annotation may list values."""
        annotation = func.annotations.get(name)
        single = False
        if annotation is not None:
            values = self._annotation_alts(annotation, func)
            if values:
                return values
            single = ast.unparse(annotation) in SINGLE_SEGMENT_TYPES
        if site is not None:
            return self.hole(site.node, site.scope, single)
        origin = Site(
            func.module.file, func.qualname, name, getattr(func.node, "lineno", 0)
        )
        return [Alt((Hole(single, origin),))]

    def _annotation_alts(self, annotation: ast.expr, scope: Func) -> list[Alt]:
        """The values the annotation lists, if it lists them all."""
        values = self._annotation_values(annotation, scope)
        nothing = Alt((Nothing(False, self.program.site(annotation, scope)),))
        return [
            nothing if v is None else lit(v)
            for v in sorted(values or (), key=lambda v: (v is None, v or ""))
        ]

    def _annotation_values(
        self, annotation: ast.expr, scope: Func
    ) -> frozenset[str | None] | None:
        """What a ``Literal[...]`` or string-enum annotation allows, through
        ``X | None``, ``Optional`` and ``Annotated``; None: any value."""
        if isinstance(annotation, ast.Constant) and annotation.value is None:
            return frozenset({None})
        if isinstance(annotation, ast.BinOp) and isinstance(annotation.op, ast.BitOr):
            return self._any_of([annotation.left, annotation.right], scope)
        if isinstance(annotation, ast.Subscript):
            kind = ast.unparse(annotation.value).split(".")[-1]
            inner = annotation.slice
            items = inner.elts if isinstance(inner, ast.Tuple) else [inner]
            if kind == "Literal":
                values = [i.value if isinstance(i, ast.Constant) else i for i in items]
                if any(isinstance(v, ast.expr) for v in values):
                    return None
                return frozenset(None if v is None else str(v) for v in values)
            if kind == "Annotated":
                return self._annotation_values(items[0], scope)
            if kind == "Optional":
                return self._any_of([*items, ast.Constant(None)], scope)
            if kind == "Union":
                return self._any_of(items, scope)
        if isinstance(annotation, ast.Name):
            found = self.program.lookup(annotation.id, scope)
            if isinstance(found, tuple):
                definition = self._definition(annotation, scope)
                if definition and not isinstance(definition[0], ast.Name):
                    return self._annotation_values(*definition)
            if isinstance(found, Class) and any(
                # Any other enum's member prints as ``Class.member``.
                ast.unparse(b).split(".")[-1] == "StrEnum"
                for b in found.node.bases
            ):
                members = [v for given in found.attrs.values() for v, _ in given]
                if not all(isinstance(v, ast.Constant) for v in members):
                    return None  # ``auto()``: the value is not written here.
                return frozenset(
                    str(v.value) for v in members if isinstance(v, ast.Constant)
                )
        return None

    def _any_of(
        self, options: list[ast.expr], scope: Func
    ) -> frozenset[str | None] | None:
        out: frozenset[str | None] = frozenset()
        for option in options:
            values = self._annotation_values(option, scope)
            if values is None:
                return None
            out |= values
        return out

    def _substitute(self, alt: Alt, func: Func, site: CallSite | None) -> list[Alt]:
        nowhere = Site("", "", "", 0)
        record = Record(lit(""), alt, nowhere, nowhere)
        try:
            return unique(r.url for r in self._bind_call(record, func, site))
        except TooManyError:
            # As in ``eval``: unknown, so a request built on it is reported.
            node = site.node if site else func.node
            return self.hole(node, site.scope if site else func)

    def _bind_call(
        self, record: Record, func: Func, site: CallSite | None
    ) -> list[Record]:
        """Replace every parameter of ``func`` in ``record``, consistently."""
        names = sorted({p.name for p in record.params() if p.func is func})
        if not names:
            return [record]
        choices = []
        for name in names:
            alts = (
                self._unbound(func, name, None)
                if site is None
                else self._argument(func, name, site)
            )
            choices.append(alts)
        origin = record.origin
        if site is not None and record.path_unknown:
            origin = self.program.site(site.node, site.scope)
        out: list[Record] = []
        if math.prod(map(len, choices)) > MAX_ALTS:
            raise TooManyError(
                f"{func.module.file}: a call of {func.qualname} has more than "
                f"{MAX_ALTS} possible paths; dropping some would hide calls."
            )
        for combo in itertools.product(*choices):
            values = dict(zip(names, combo, strict=True))
            extra = frozenset(c for a in combo for c in a.conds)

            def fill(
                parts: tuple[Part, ...], values: dict[str, Alt] = values
            ) -> tuple[Part, ...]:
                filled: list[Part] = []
                for part in parts:
                    if isinstance(part, Param) and part.func is func:
                        inner = values[part.name].parts
                        for op in part.ops:
                            inner = apply_op(op, inner)
                        filled.extend(self._passed(inner, part.sites))
                    else:
                        filled.append(part)
                return tidy(filled)

            def conds(alt: Alt) -> frozenset[Cond]:
                return frozenset(replace(c, left=fill(c.left)) for c in alt.conds)

            method = Alt(fill(record.method.parts), conds(record.method))
            url = Alt(fill(record.url.parts), conds(record.url) | extra)
            if satisfiable(method.conds | url.conds):
                out.append(Record(method, url, record.site, origin))
        return out

    # -- conditions --------------------------------------------------------

    def conditions(
        self, test: ast.expr, positive: bool, scope: Func, depth: int = 0
    ) -> frozenset[Cond]:
        """The string comparisons a branch test is certain to establish."""
        if depth > 4:
            return frozenset()
        if isinstance(test, ast.UnaryOp) and isinstance(test.op, ast.Not):
            return self.conditions(test.operand, not positive, scope, depth + 1)
        if isinstance(test, ast.BoolOp):
            if isinstance(test.op, ast.And) == positive:
                return frozenset().union(
                    *(
                        self.conditions(v, positive, scope, depth + 1)
                        for v in test.values
                    )
                )
            return frozenset()
        if isinstance(test, ast.Name):
            found = self._definition(test, scope)
            if found and isinstance(found[0], ast.Compare | ast.UnaryOp | ast.BoolOp):
                return self.conditions(found[0], positive, found[1], depth + 1)
            value = self.eval(test, scope)
            if len(value) == 1 and not value[0].conds and not value[0].has_base:
                return frozenset({Cond(value[0].parts, EMPTY, not positive)})
            return frozenset()
        if not isinstance(test, ast.Compare) or len(test.ops) != 1:
            return frozenset()
        operator, right = test.ops[0], test.comparators[0]
        values: frozenset[str | None] | None = None
        if isinstance(operator, ast.Eq | ast.NotEq | ast.Is | ast.IsNot):
            if isinstance(right, ast.Constant):
                if right.value is None or isinstance(right.value, str):
                    values = frozenset({right.value})
        elif isinstance(operator, ast.In | ast.NotIn):
            values = self._strings(right, scope)
        if values is None:
            return frozenset()
        left = self.eval(test.left, scope)
        if len(left) != 1 or left[0].conds or left[0].has_base:
            return frozenset()
        if isinstance(operator, ast.NotEq | ast.NotIn | ast.IsNot):
            positive = not positive
        return frozenset({Cond(left[0].parts, values, positive)})

    def conditions_at(self, node: ast.AST, scope: Func) -> frozenset[Cond]:
        """Conditions that hold wherever ``node`` runs."""
        return frozenset().union(
            *(
                self.conditions(t, positive, scope)
                for t, positive in self._tests_at(node)
            )
        )

    def _tests_at(self, node: ast.AST) -> Iterator[tuple[ast.expr, bool]]:
        """The branch tests ``node`` runs under, with their outcomes: enclosing
        ``if``s, and earlier guards and ``assert``s in the same block."""
        for parent, child in self.program.ancestors(node):
            for _, test, positive in self._arms(parent, child):
                if test is not None:
                    yield test, positive
            block = self._block(child)
            if block is None:
                continue
            for statement in getattr(parent, block[1]):
                if statement is child:
                    break
                if isinstance(statement, ast.Assert):
                    yield statement.test, True
                if (
                    isinstance(statement, ast.If)
                    and not statement.orelse
                    and isinstance(
                        statement.body[-1],
                        ast.Raise | ast.Return | ast.Continue | ast.Break,
                    )
                ):
                    yield statement.test, False

    # -- sinks -------------------------------------------------------------

    def _senders(self, func: ast.expr, scope: Func) -> list[tuple[str, Alt | None]]:
        """How a called expression sends: ``(shape, method)``. The shape is
        ``url`` (the URL comes first) or ``method`` (the method does)."""
        if isinstance(func, ast.Attribute):
            if func.attr in VERBS:
                return [("url", lit(func.attr.upper()))]
            if func.attr in METHOD_FIRST:
                return [("method", None)]
            if func.attr == "connect" and isinstance(func.value, ast.Name):
                imported = self.program.imported_from(func.value.id, scope)
                if imported and imported[0].split(".")[0] in WEBSOCKET_MODULES:
                    return [("url", lit("GET"))]
            return []
        if isinstance(func, ast.IfExp):
            out = []
            for branch, positive in ((func.body, True), (func.orelse, False)):
                conds = self.conditions(func.test, positive, scope)
                for shape, method in self._senders(branch, scope):
                    if method is not None:
                        method = Alt(method.parts, method.conds | conds)
                    out.append((shape, method))
            return out
        if isinstance(func, ast.Call):
            if (
                isinstance(func.func, ast.Name)
                and func.func.id == "getattr"
                and len(func.args) >= 2
            ):
                return [
                    ("url", Alt(apply_op("upper:", a.parts), a.conds))
                    for a in self.eval(func.args[1], scope)
                ]
            return []
        if isinstance(func, ast.Name):
            imported = self.program.imported_from(func.id, scope)
            if imported and imported[1]:
                source = imported[0].split(".")[0]
                if source in WEBSOCKET_MODULES and "connect" in imported[1]:
                    return [("url", lit("GET"))]
                if source in ("httpx", "requests"):
                    if imported[1] in VERBS:
                        return [("url", lit(imported[1].upper()))]
                    if imported[1] in METHOD_FIRST:
                        return [("method", None)]
            found = self.program.lookup(func.id, scope)
            if isinstance(found, tuple):
                holder, name = found
                out = []
                bindings = holder.bindings.get(name, [])
                for binding in bindings:
                    conds = self._bound_when(binding, bindings, func, holder, scope)
                    value = binding.value
                    if value is not None and not (
                        isinstance(value, ast.Name) and value.id == name
                    ):
                        if isinstance(value, ast.Attribute | ast.IfExp | ast.Call):
                            for shape, method in self._senders(value, binding.scope):
                                if method is not None:
                                    method = Alt(method.parts, method.conds | conds)
                                out.append((shape, method))
                return out
        return []

    def _sinks(self) -> Iterator[Record]:
        for func in self.program.functions:
            for node in func.nodes:
                if not isinstance(node, ast.Call):
                    continue
                if isinstance(self.program.callee(node.func, func), Func):
                    continue
                senders = self._senders(node.func, func)
                if not senders or self._is_decorator(node):
                    continue
                keywords = {k.arg: k.value for k in node.keywords}
                here = self.conditions_at(node, func)
                for shape, method in senders:
                    index = 0 if shape == "url" else 1
                    url = keywords.get("url") or keywords.get("uri")
                    if url is None and len(node.args) > index:
                        url = node.args[index]
                    if url is None:
                        continue
                    methods = [method] if method is not None else []
                    if shape == "method":
                        given = keywords.get("method") or (
                            node.args[0] if node.args else None
                        )
                        if given is None:
                            continue
                        methods = [
                            Alt(apply_op("upper:", a.parts), a.conds)
                            for a in self.eval(given, func)
                        ]
                    site = self.program.site(url, func)
                    site = replace(site, line=node.lineno)
                    for one, target in itertools.product(methods, self.eval(url, func)):
                        if self._may_be_coord(target) and satisfiable(
                            one.conds | target.conds | here
                        ):
                            yield Record(
                                one, Alt(target.parts, target.conds | here), site, site
                            )

    def _may_be_coord(self, url: Alt) -> bool:
        return any(self._carries(p) for p in url.parts)

    def _is_decorator(self, node: ast.Call) -> bool:
        parent = self.program.parent_of.get(id(node))
        return isinstance(parent, ast.FunctionDef | ast.AsyncFunctionDef) and node in (
            parent.decorator_list
        )

    def _call_sites(self, func: Func, by_path: bool = True) -> list[CallSite | None]:
        out: list[CallSite | None] = list(self.calls.get(func, []))
        name = func.qualname.split(".")[-1]
        if func.owner and name != "__init__":
            # Calls on a receiver whose type is unknown. A verb name such as
            # ``get`` is also every dict's, so there the argument must look
            # like a path before the call counts.
            for site in self.loose_calls.get(name, []):
                verb = name in VERBS | METHOD_FIRST | {"items", "values"}
                if self._fits(func, site) and (
                    not (by_path and verb) or self._path_like(func, site)
                ):
                    out.append(site)
        if func.is_route or not out:
            out.append(None)
        return out

    def _fits(self, func: Func, site: CallSite) -> bool:
        """The call's arguments are ones ``func`` accepts."""
        assert site.call is not None
        args, keywords = site.call.args, {k.arg for k in site.call.keywords}
        if func.vararg or None in keywords:
            return True
        positional = [p for p in func.bound_params if p not in func.keyword_only]
        given = {str(k) for k in keywords} | set(positional[: len(args)])
        if any(isinstance(a, ast.Starred) for a in args):
            return keywords <= set(func.bound_params)
        needed = set(func.bound_params) - set(func.defaults)
        return len(args) <= len(positional) and needed <= given <= set(
            func.bound_params
        )

    def _path_like(self, func: Func, site: CallSite) -> bool:
        assert site.call is not None
        if self._is_decorator(site.call):
            return False
        return any(
            alt.parts
            and isinstance(alt.parts[0], Lit)
            and alt.parts[0].text.startswith("/")
            for arg in [*site.call.args, *(k.value for k in site.call.keywords)]
            for alt in self.eval(arg, site.scope)
        )

    def requests(self) -> Iterator[Record]:
        """Every request with a coord base, with all parameters replaced."""
        # Pure pass-through sinks (``client.get(url)`` with ``url`` a parameter)
        # are followed too: the base may only appear at a caller.
        queue = [(record, 0) for record in self._sinks()]
        seen = {r for r, _ in queue}
        while queue:
            record, depth = queue.pop()
            # Followed from here on: it ends as a pair, as an unresolved site,
            # or on a branch that no caller can reach.
            for part in record.url.parts:
                if isinstance(part, Base | Param):
                    self.consumed |= part.sites
            pending = next(record.params(), None)
            if pending is None:
                if record.url.has_base:
                    yield record
                continue
            sites: list[CallSite | None] = (
                [None] if depth > MAX_DEPTH else self._call_sites(pending.func)
            )
            for site in sites:
                for bound in self._bind_call(record, pending.func, site):
                    if not self._may_be_coord(bound.url):
                        continue
                    if bound not in seen:
                        seen.add(bound)
                        queue.append((bound, depth + 1))

    # -- the scan ----------------------------------------------------------

    def scan(self) -> Scan:
        result = Scan(files=self.program.files)
        sinks: set[tuple[str, int, str]] = set()
        #: A dict of shapes for its order: the same one comes up many times.
        found: dict[tuple[str, Site], dict[tuple[Segment, ...], None]] = {}
        unknown_sites: dict[Site, set[str]] = {}
        for record in self.requests():
            sinks.add((record.site.file, record.site.line, record.site.expression))
            method = record.method.text()
            shape = segments(record.url, record.site)
            if method is None or isinstance(shape, Site):
                site = shape if isinstance(shape, Site) else unknown(record.method)
                sent = unknown_sites.setdefault(site or record.site, set())
                sent.add(method.upper() if method else "?")
                continue
            found.setdefault((method.upper(), record.origin), {})[shape] = None
        for (method, origin), shapes in found.items():
            for shape in shapes:
                if any(empty_fallback(shape, other) for other in shapes):
                    continue
                template = "/" + "/".join(s.text for s in shape)
                pair = result.pairs.setdefault((method, template), {})
                pair.setdefault(shape, origin)
        result.sites = len(sinks)
        result.unresolved = keyed(unknown_sites)
        for key, site in result.unresolved.items():
            result.methods[key] = ",".join(sorted(unknown_sites[site]))
        result.unaccounted = keyed(self._unaccounted())
        return result

    def _has_coord(self, value: Alt) -> bool:
        """A coord base is in the value, or a caller puts one there."""
        return value.has_base or any(
            self._arrives(p) for p in value.parts if isinstance(p, Param)
        )

    def _arrives(self, param: Param) -> bool:
        """Some caller, however far out, passes a coord base in ``param``.
        ``carriers`` alone is too wide for this: it follows attribute names."""
        start = (param.func, param.name)
        queue, seen = [start], {start}
        while queue and start not in self.arrives:
            func, name = queue.pop()
            if (func, name) not in self.carriers:
                continue
            for site in self._call_sites(func):
                if site is None or site.call is None:
                    continue
                for alt in self._argument(func, name, site):
                    if alt.has_base:
                        self.arrives[start] = True
                    for part in alt.parts:
                        if isinstance(part, Param):
                            key = (part.func, part.name)
                            if self.arrives.get(key):
                                self.arrives[start] = True
                            elif key not in seen:
                                seen.add(key)
                                queue.append(key)
        if start not in self.arrives:
            # Nothing it depends on receives one either.
            self.arrives.update(dict.fromkeys(seen, False))
        return self.arrives[start]

    def _unaccounted(self) -> Iterator[Site]:
        for func in self.program.functions:
            for node in func.nodes:
                if isinstance(node, ast.Constant):
                    if (
                        isinstance(node.value, str)
                        and COORD_HOST in node.value
                        and not self._is_docstring(node)
                    ):
                        yield self.program.site(node, func)
                    continue
                if not isinstance(node, ast.Name | ast.Attribute | ast.Call):
                    continue
                if isinstance(node, ast.Name | ast.Attribute) and not isinstance(
                    node.ctx, ast.Load
                ):
                    continue
                if id(node) in self.consumed or self._sources(node, func).isdisjoint(
                    self.carriers
                ):
                    continue
                if not any(map(self._has_coord, self.eval(node, func))):
                    continue
                if self._harmless(node) or self._inside_reported(node, func):
                    continue
                yield self.program.site(node, func)

    def _sources(self, node: ast.AST, scope: Func) -> set[Carrier]:
        """What the value of ``node`` could be built from. A superset of what
        ``eval`` passes a base through, computed without evaluating."""
        if isinstance(node, ast.Name):
            found = self.program.lookup(node.id, scope)
            return {found} if isinstance(found, tuple | Func) else set()
        if isinstance(node, ast.Attribute):
            if node.attr in BASE_SETTINGS:
                return {BASE}
            found = self.program.member(node, scope)
            out: set[Carrier] = {node.attr}
            if isinstance(found, tuple | Func):
                out.add(found)
            elif found is None and self.program.class_of(node.value, scope) is None:
                named = self.program.methods_named.get(node.attr, [])
                out |= {f for f in named if f.is_property}
            if node.attr == "value":
                out |= self._sources(node.value, scope)
            return out
        if isinstance(node, ast.Call):
            target = self.program.callee(node.func, scope)
            if isinstance(target, Func):
                return {target}
            parts: list[ast.expr] = []
            name = node.func
            loose: set[Carrier] = set()
            if target is None and isinstance(name, ast.Attribute):
                if self.program.class_of(name.value, scope) is None:
                    loose |= set(self.program.methods_named.get(name.attr, []))
            if isinstance(name, ast.Attribute) and name.attr in DICT_VIEWS:
                parts = [name.value]
            elif isinstance(name, ast.Name) and name.id in COLLECTORS:
                parts = node.args
            elif isinstance(name, ast.Attribute) and name.attr in PASS_THROUGH:
                parts = [name.value, *node.args, *(k.value for k in node.keywords)]
            elif isinstance(name, ast.Name) and name.id == "getattr":
                attr = node.args[1] if len(node.args) > 1 else None
                if isinstance(attr, ast.Constant) and attr.value in BASE_SETTINGS:
                    return {BASE}
            elif isinstance(name, ast.Name) and target is None:
                imported = self.program.imported_from(name.id, scope)
                if (imported and imported[1] or name.id) in PASS_THROUGH:
                    parts = node.args
            return loose.union(*(self._sources(part, scope) for part in parts))
        if isinstance(node, ast.Compare):
            return set()
        return set().union(
            *(self._sources(child, scope) for child in ast.iter_child_nodes(node))
        )

    def _find_carriers(self) -> set[Carrier]:
        """Everything a coord base could flow into, to a fixpoint."""
        flows: list[tuple[Carrier, set[Carrier]]] = []

        def flow(target: Carrier, value: ast.expr, scope: Func) -> None:
            sources = self._sources(value, scope)
            if sources:
                flows.append((target, sources))

        for func in self.program.functions:
            for name, bindings in func.bindings.items():
                for binding in bindings:
                    if binding.value is not None:
                        flow((func, name), binding.value, binding.scope)
            for value in func.returns:
                flow(func, value, func)
            for name, value in func.defaults.items():
                flow((func, name), value, func.module.top)
            for site in self._call_sites(func, by_path=False):
                if site is None or site.call is None:
                    continue
                positional = [
                    p for p in func.bound_params if p not in func.keyword_only
                ]
                for name, arg in zip(positional, site.call.args, strict=False):
                    flow((func, name), arg, site.scope)
                for keyword in site.call.keywords:
                    if keyword.arg in func.params:
                        flow((func, keyword.arg), keyword.value, site.scope)
        for module in self.program.modules.values():
            for cls in module.classes.values():
                for name, values in cls.attrs.items():
                    for value, scope in values:
                        flow(name, value, scope)
        carriers: set[Carrier] = {BASE}
        changed = True
        while changed:
            changed = False
            for target, sources in flows:
                if target not in carriers and not sources.isdisjoint(carriers):
                    carriers.add(target)
                    changed = True
        return carriers

    def _is_docstring(self, node: ast.Constant) -> bool:
        return isinstance(self.program.parent_of.get(id(node)), ast.Expr)

    def _inside_reported(self, node: ast.AST, scope: Func) -> bool:
        """An inner part of a larger expression is reported (or consumed) once,
        as the largest one that still carries the base."""
        for parent, _ in self.program.ancestors(node):
            if isinstance(parent, ast.stmt):
                return False
            if isinstance(parent, ast.Name | ast.Attribute | ast.Call):
                if any(map(self._has_coord, self.eval(parent, scope))):
                    return True
        return False

    def _harmless(self, node: ast.AST) -> bool:
        """The use cannot be a request (see the module docstring). Any call the
        base goes into on the way out, other than these, might send it."""
        for parent, child in self.program.ancestors(node):
            if isinstance(parent, ast.Call):
                verdict = self._harmless_call(parent, child)
                if verdict is not None:
                    return verdict
            elif isinstance(parent, ast.Compare | ast.Raise | ast.Assert):
                return True
            elif isinstance(parent, ast.UnaryOp) and isinstance(parent.op, ast.Not):
                return True
            elif isinstance(parent, ast.If | ast.IfExp | ast.While):
                if child is parent.test:
                    return True
            if isinstance(parent, ast.stmt):
                return False
        return False

    def _harmless_call(self, call: ast.Call, child: ast.AST) -> bool | None:
        """Whether a call the base goes into is harmless; None: look further out."""
        name = call.func
        if isinstance(self.program.parent_of.get(id(call)), ast.Raise):
            return True
        if isinstance(name, ast.Name):
            if name.id in ("len", "bool"):
                return True
            return None if name.id in PASS_THROUGH else False
        if not isinstance(name, ast.Attribute):
            return False
        if child is name:
            if name.attr in ("startswith", "endswith"):
                return True
        elif ast.unparse(name.value).split(".")[-1] in ("logger", "log", "logging"):
            return True
        elif name.attr == "get" and child not in call.args[1:]:
            return False  # Not a dict's default: some client's URL.
        return None if name.attr in PASS_THROUGH | {"split"} else False


def keyed(sites: Iterable[Site]) -> dict[str, Site]:
    """Sites by row key; a repeated one gets ``#2``, ``#3``, in source order."""
    out: dict[str, Site] = {}
    ordered = sorted(set(sites), key=lambda s: (s.key, s.line, s.column))
    for _, group in itertools.groupby(ordered, key=lambda s: s.key):
        for number, site in enumerate(group, start=1):
            out[site.key + (f"#{number}" if number > 1 else "")] = site
    return out


def unique(alts: Iterable[Alt]) -> list[Alt]:
    return list(dict.fromkeys(alts))


def own(conds: Iterable[Cond], func: Func) -> Iterator[Cond]:
    """``conds`` without the branch outcomes of functions other than ``func``."""
    for cond in conds:
        first = cond.left[0] if cond.left else None
        if not isinstance(first, Branch) or first.func is func:
            yield cond


def unknown(alt: Alt) -> Site | None:
    return next((p.origin for p in alt.parts if isinstance(p, Hole)), None)


def segments(url: Alt, site: Site) -> tuple[Segment, ...] | Site:
    """The path of a resolved URL, or the site that leaves it unknown: ``site``
    itself when what it sends to is no coord URL."""
    index = next(i for i, p in enumerate(url.parts) if isinstance(p, Base))
    out = [""]
    multi = [False]
    for part in url.parts[index + 1 :]:
        if isinstance(part, Lit):
            text = re.split(r"[?#]", part.text, maxsplit=1)[0]
            if "{" in text:
                return site  # ``.format()`` was forgotten.
            for position, piece in enumerate(text.split("/")):
                if position:
                    out.append("")
                    multi.append(False)
                out[-1] += piece
            if len(text) != len(part.text):
                break
        elif isinstance(part, Hole):
            if len(out) == 1:
                # Nothing before it starts a path: the path itself is unknown.
                return part.origin
            if not out[-1].endswith("{}"):
                out[-1] += "{}"
            multi[-1] |= not part.single
        elif isinstance(part, Base):
            return site
    if out[0]:
        return site  # No ``/`` after the base, so this changes the host.
    path = [Segment(t, m and t == "{}") for t, m in zip(out, multi, strict=True)][1:]
    if not any(not s.is_hole and s.text for s in path):
        found = unknown(url)
        if found is not None:
            return found
    return tuple(path)


def empty_fallback(path: tuple[Segment, ...], other: tuple[Segment, ...]) -> bool:
    """``path`` is ``other`` with an empty middle segment for a placeholder: the
    ``""`` of ``value or ""``, which no route could serve."""
    return (
        path != other
        and len(path) == len(other)
        and all(
            a == b or (not a.text and b.is_hole)
            for a, b in zip(path[:-1], other[:-1], strict=True)
        )
        and path[-1] == other[-1]
    )


# --------------------------------------------------------------------------
# Matching against coord's routes
# --------------------------------------------------------------------------


@dataclass(frozen=True)
class Match:
    route: str
    literals: int
    literal_param: bool
    spans: int


def match_route(path: tuple[Segment, ...], route: str) -> Match | None:
    """Match one web path against one axum route pattern (plan D5)."""
    target = route.removeprefix("/").split("/")
    path = path or (Segment("", False),)  # The bare base asks for ``/``.

    def walk(i: int, j: int) -> tuple[bool, int] | None:
        """``(needs the literal_param mark, extra segments spanned)``."""
        if i == len(path) and j == len(target):
            return (False, 0)
        if i == len(path) or j == len(target):
            return None
        mine, theirs = path[i], target[j]
        if theirs.startswith("*"):
            if j != len(target) - 1:
                return None
            return (any(s.is_literal for s in path[i:]), len(path) - i - 1)
        if not theirs.startswith(":"):
            if mine.is_hole or mine.text != theirs:
                return None
            return walk(i + 1, j + 1)
        best = walk(i + 1, j + 1)
        if best is not None:
            best = (best[0] or mine.is_literal, best[1])
        if mine.spans:
            stop = j + 1
            while stop < len(target) and target[stop].startswith(":"):
                stop += 1
                rest = walk(i + 1, stop)
                if rest is not None:
                    wider = (rest[0], rest[1] + stop - j - 1)
                    best = min(best, wider) if best is not None else wider
        return best

    found = walk(0, 0)
    if found is None:
        return None
    literals = sum(1 for t in target if not t.startswith((":", "*")))
    return Match(route, literals, found[0], found[1])


Catalog = dict[str, list[str]]  # method -> route patterns


def best_match(
    method: str, path: tuple[Segment, ...], catalog: Catalog
) -> Match | None:
    """The matching route with the most literal segments."""
    routes = catalog.get("GET" if method == "HEAD" else method, [])
    found = [m for route in routes if (m := match_route(path, route)) is not None]
    return max(found, key=lambda m: (m.literals, -m.spans), default=None)


def plain(template: str) -> tuple[Segment, ...]:
    return tuple(Segment(t, t == "{}") for t in template[1:].split("/"))


def verbs_serving(path: tuple[Segment, ...], catalog: Catalog) -> list[str]:
    out = []
    for method in sorted(catalog):
        found = best_match(method, path, catalog)
        if found is not None and not found.literal_param:
            out.append(f"{method} {found.route}")
    return out


def prefix_twin(path: tuple[Segment, ...]) -> tuple[Segment, ...]:
    """The same path with its leading ``/coord`` removed, or added."""
    if path and path[0].text == "coord":
        return path[1:]
    return (Segment("coord"), *path)


def nearest(method: str, template: str, catalog: Catalog) -> list[str]:
    """Routes to suggest: a wrong prefix or verb first, then similar names."""
    path = plain(template)
    out = verbs_serving(prefix_twin(path), catalog) + verbs_serving(path, catalog)
    names = {
        re.sub(r"[:*][^/]+", "{}", route): f"{verb} {route}"
        for verb, routes in sorted(catalog.items())
        for route in routes
        if verb == method
    }
    for name in difflib.get_close_matches(template, names, n=3, cutoff=0.6):
        out.append(names[name])
    return list(dict.fromkeys(out))[:4]


# --------------------------------------------------------------------------
# The lock
# --------------------------------------------------------------------------


@dataclass(frozen=True, order=True)
class Row:
    kind: str
    method: str
    template: str
    route: str = "-"
    mark: str = "-"
    owner: str = "-"
    date: str = "-"
    reason: str = "-"

    def declares(self, site: Row) -> bool:
        """This ``dynamic`` row was given for that site as it is now."""
        return (self.method, self.mark) == (site.method, site.mark)

    def render(self) -> str:
        return "\t".join(
            (
                self.kind,
                self.method,
                self.template,
                self.route,
                self.mark,
                self.owner,
                self.date,
                self.reason,
            )
        )


def read_lock(path: Path) -> list[Row]:
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except FileNotFoundError as exc:
        raise ScanError(
            f"no lock at {path}. Write it with `python "
            "scripts/ci/check_coord_call_paths.py refresh`."
        ) from exc
    except (OSError, UnicodeDecodeError) as exc:
        raise ScanError(f"cannot read the lock {path}: {exc}") from exc
    if f"# format: {LOCK_FORMAT}" not in lines[:5]:
        raise ScanError(f"{path} does not say `# format: {LOCK_FORMAT}`.")
    rows = []
    for number, line in enumerate(lines, start=1):
        if not line or line.startswith("#"):
            continue
        cells = line.split("\t")
        if len(cells) != len(COLUMNS) or cells[0] not in KINDS:
            raise ScanError(
                f"{path}:{number} is not a lock row ({len(cells)} columns, "
                f"expected {len(COLUMNS)}: {', '.join(COLUMNS)})."
            )
        rows.append(Row(*cells))
    return rows


def write_lock(path: Path, rows: Iterable[Row], build_sha: str) -> None:
    text = "\n".join(
        [
            "# Every coord (method, path) backend/app calls. Written by "
            "scripts/ci/check_coord_call_paths.py refresh; do not hand-edit.",
            f"# format: {LOCK_FORMAT}",
            f"# coord build: {build_sha}",
            "# " + "\t".join(COLUMNS),
            *(row.render() for row in sorted(set(rows))),
        ]
    )
    # Encoded first and moved into place, so a failure leaves the old lock.
    data = (text + "\n").encode()
    partial = path.with_name(path.name + ".tmp")
    try:
        partial.write_bytes(data)
        os.replace(partial, path)
    finally:
        partial.unlink(missing_ok=True)


# --------------------------------------------------------------------------
# check
# --------------------------------------------------------------------------


REFRESH = "python scripts/ci/check_coord_call_paths.py refresh"


def row_problem(row: Row, shapes: Iterable[tuple[Segment, ...]]) -> str | None:
    """Why a locked pair is wrong on its own terms, without a catalog."""
    if row.kind == "pending":
        if "-" in (row.owner, row.date, row.reason):
            return "a pending row needs an owner, a date and a reason"
        return None
    for shape in shapes:
        found = match_route(shape, row.route)
        if found is None:
            return f"its coord route `{row.route}` does not match it"
        if found.literal_param and (row.mark != LITERAL_PARAM or row.reason == "-"):
            return (
                f"a literal segment only matches a parameter of `{row.route}`, "
                f"so it needs the `{LITERAL_PARAM}` mark and a reason "
                "(--accept-literal)"
            )
    return None


def check(scan: Scan, rows: list[Row]) -> list[str]:
    problems = []
    locked: dict[tuple[str, str], Row] = {}
    declared: dict[str, Row] = {}
    for row in rows:
        if row.kind == "dynamic":
            declared[row.template] = row
            if row.reason == "-":
                problems.append(f"dynamic row {row.template} has no reason")
        elif (row.method, row.template) in locked:
            problems.append(f"{row.method} {row.template} is locked twice")
        else:
            locked[(row.method, row.template)] = row
    for pair, shapes in sorted(scan.pairs.items()):
        where = next(iter(shapes.values())).where
        if pair not in locked:
            problems.append(
                f"{pair[0]} {pair[1]} ({where}) is not in the lock. Run "
                f"`{REFRESH}`: it locks the path if coord serves it."
            )
            continue
        reason = row_problem(locked[pair], shapes)
        if reason:
            problems.append(f"{pair[0]} {pair[1]} ({where}): {reason}")
    for pair in sorted(set(locked) - set(scan.pairs)):
        problems.append(
            f"{pair[0]} {pair[1]} is in the lock but nothing calls it. Run `{REFRESH}`."
        )
    for expected, message in dynamic_rows(scan):
        row_found = declared.get(expected.template)
        if row_found is None or not row_found.declares(expected):
            problems.append(message)
    for key in sorted(set(declared) - set(scan.unresolved) - set(scan.unaccounted)):
        problems.append(f"dynamic row {key} matches no site. Run `{REFRESH}`.")
    return problems


def dynamic_rows(scan: Scan) -> Iterator[tuple[Row, str]]:
    """The ``dynamic`` row each unexplained site needs, and what to say if the
    lock lacks it."""
    for key, site in sorted(scan.unresolved.items()):
        methods = scan.methods[key]
        yield (
            Row("dynamic", methods, key),
            f"the path or method of a coord call ({methods}) depends on "
            f"`{site.expression}` ({site.where}), which cannot be resolved. Make "
            "it resolvable, or declare it: refresh --dynamic "
            f"{shlex.quote(key)} '<reason>'",
        )
    for key, site in sorted(scan.unaccounted.items()):
        yield (
            Row("dynamic", "-", key, mark=NON_URL),
            f"`{site.expression}` ({site.where}) uses a coord URL in a form that "
            "feeds no request this gate recognises. If it is not a request, "
            f"declare it: refresh --non-url {shlex.quote(key)} '<reason>'",
        )


# --------------------------------------------------------------------------
# refresh
# --------------------------------------------------------------------------


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """urllib would send the bearer on to whatever host a redirect names."""

    def redirect_request(self, *_: object, **__: object) -> None:
        return None


OPENER = urllib.request.build_opener(_NoRedirect)


def fetch_json(url: str, bearer: str | None) -> dict[str, object]:
    # Cloudflare refuses urllib's default User-Agent.
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    if bearer:
        headers["Authorization"] = f"Bearer {bearer}"
    request = urllib.request.Request(url, headers=headers)  # noqa: S310
    try:
        with OPENER.open(request, timeout=60) as response:
            body = json.load(response)
    except urllib.error.HTTPError as exc:
        raise ScanError(f"GET {url} answered HTTP {exc.code}") from exc
    except (OSError, ValueError, http.client.HTTPException) as exc:
        raise ScanError(f"GET {url} failed: {type(exc).__name__}") from exc
    if not isinstance(body, dict):
        raise ScanError(f"GET {url} did not answer a JSON object")
    return body


def read_bearer() -> str:
    token = os.environ.get("COORD_DEVICE_JWT", "").strip()
    if token:
        return token
    path = Path.home() / ".qontinui" / "coord-device-jwt"
    try:
        token = path.read_text(encoding="utf-8").strip()
    except OSError:
        token = ""
    if not token:
        raise ScanError(
            "no coord credential: set COORD_DEVICE_JWT or write "
            "~/.qontinui/coord-device-jwt, or pass --catalog FILE."
        )
    return token


def parse_catalog(body: object) -> Catalog:
    """Refuses a catalog that is empty or shorter than it says it is."""
    doors = body.get("doors") if isinstance(body, dict) else None
    if not isinstance(body, dict) or not isinstance(doors, list) or not doors:
        raise ScanError("coord's route catalog is empty or has no `doors` list.")
    if body.get("total") != len(doors):
        raise ScanError(
            f"coord's route catalog is partial: total={body.get('total')!r}, "
            f"received {len(doors)}."
        )
    catalog: Catalog = {}
    for door in doors:
        if not isinstance(door, dict):
            raise ScanError("coord's route catalog holds a row that is no object.")
        method, path = door.get("method"), door.get("path")
        if not isinstance(method, str) or not isinstance(path, str):
            raise ScanError(f"coord's route catalog holds an unreadable row: {door}")
        catalog.setdefault(method.upper(), []).append(path)
    return catalog


def load_catalog(args: argparse.Namespace) -> tuple[Catalog, str]:
    if args.catalog is not None:
        try:
            body = json.loads(args.catalog.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise ScanError(f"cannot read --catalog {args.catalog}: {exc}") from exc
        sha = body.get("build_sha") if isinstance(body, dict) else None
        return parse_catalog(body), str(sha or "unknown (--catalog)")
    catalog = parse_catalog(fetch_json(f"{COORD}/coord/agent-doors", read_bearer()))
    sha = fetch_json(f"{COORD}/health", None).get("build_sha")
    if not isinstance(sha, str) or not sha:
        raise ScanError(f"GET {COORD}/health carries no build_sha.")
    return catalog, sha


def pending_refusal(
    method: str, template: str, path: tuple[Segment, ...], catalog: Catalog
) -> str | None:
    """Why a pair may not be declared pending (plan D3)."""
    twin = verbs_serving(prefix_twin(path), catalog)
    if twin:
        return (
            f"{method} {template} may not be pending: coord serves "
            f"{', '.join(twin)}. The path has a wrong or missing /coord prefix."
        )
    others = verbs_serving(path, catalog)
    if others:
        return (
            f"{method} {template} may not be pending: coord already serves "
            f"{', '.join(others)}. A new verb on a path coord serves lands in "
            "coord first."
        )
    return None


@dataclass
class Declarations:
    pending: dict[tuple[str, str], Row] = field(default_factory=dict)
    literals: dict[str, str] = field(default_factory=dict)
    #: Row key -> (mark, reason).
    dynamic: dict[str, tuple[str, str]] = field(default_factory=dict)


def one_line(text: str, what: str) -> str:
    text = text.strip()
    if text == "-" or "\t" in text or len(text.splitlines()) != 1:
        raise ScanError(f"{what} must be non-empty text on one line.")
    return text


def declarations(args: argparse.Namespace) -> Declarations:
    out = Declarations()
    for method, template, owner, date, reason in args.pending:
        try:
            normal = datetime.date.fromisoformat(date).isoformat()
        except ValueError:
            normal = ""
        if date != normal:
            raise ScanError(f"--pending date {date!r} is not YYYY-MM-DD.")
        out.pending[(method.upper(), template)] = Row(
            "pending",
            method.upper(),
            template,
            owner=one_line(owner, "--pending owner"),
            date=date,
            reason=one_line(reason, "--pending reason"),
        )
    for template, reason in args.accept_literal:
        out.literals[template] = one_line(reason, "--accept-literal reason")
    for mark, given in (("-", args.dynamic), (NON_URL, args.non_url)):
        for key, reason in given:
            out.dynamic[key] = (mark, one_line(reason, "reason"))
    return out


class RefusedError(Exception):
    """A pair that may not be locked as it stands, with what to do about it."""


def served_row(
    pair: tuple[str, str],
    where: str,
    matches: list[Match],
    before: Row | None,
    given: Declarations,
) -> Row:
    """The row of a pair coord serves in every shape it takes."""
    method, template = pair
    routes = sorted({m.route for m in matches})
    if pair in given.pending:
        raise RefusedError(
            f"{method} {template} ({where}) may not be pending: coord serves "
            f"{routes[0]}."
        )
    if len(routes) > 1:
        raise RefusedError(
            f"{method} {template} ({where}) reaches several coord routes: "
            f"{', '.join(routes)}."
        )
    row = Row("served", method, template, routes[0])
    if not any(m.literal_param for m in matches):
        return row
    reason = given.literals.get(template)
    if reason is None and before and before.mark == LITERAL_PARAM:
        if before.route == row.route:
            reason = before.reason
    if reason is None:
        raise RefusedError(
            f"{method} {template} ({where}): only the parameter in {row.route} "
            "accepts it, so a misspelling would look served. If it is right, pass "
            f"--accept-literal {shlex.quote(template)} '<reason>'"
        )
    return replace(row, mark=LITERAL_PARAM, reason=reason)


def unserved_row(
    pair: tuple[str, str],
    shapes: dict[tuple[Segment, ...], Site],
    before: Row | None,
    given: Declarations,
    catalog: Catalog,
) -> Row:
    """The ``pending`` row of a pair coord does not serve, if it may have one."""
    method, template = pair
    declared = given.pending.get(pair)
    if declared is not None:
        for shape in shapes:
            problem = pending_refusal(method, template, shape, catalog)
            if problem:
                raise RefusedError(problem)
        return declared
    if before and before.kind == "pending":
        # Declared earlier. Another verb appearing since does not undo it, but
        # the wrong-prefix shape is never a coord route still to come.
        if not any(verbs_serving(prefix_twin(shape), catalog) for shape in shapes):
            return before
    close = nearest(method, template, catalog)
    raise RefusedError(
        f"{method} {template} ({next(iter(shapes.values())).where}): coord does "
        f"not serve it. Nearest: {'; '.join(close) if close else 'none'}"
    )


def unused_declarations(scan: Scan, given: Declarations) -> list[str]:
    """Declarations that name nothing the scan found: a typo, or stale."""
    templates = {template for _, template in scan.pairs}
    sites = set(scan.unresolved) | set(scan.unaccounted)
    return [
        *(
            f"--pending {method} {template}: nothing calls it"
            for method, template in sorted(set(given.pending) - set(scan.pairs))
        ),
        *(
            f"--accept-literal {template}: nothing calls it"
            for template in sorted(set(given.literals) - templates)
        ),
        *(
            f"declared {key}, but no such site exists"
            for key in sorted(set(given.dynamic) - sites)
        ),
    ]


def refresh(
    scan: Scan, old: list[Row], given: Declarations, catalog: Catalog
) -> tuple[list[Row], list[str]]:
    """The new rows, and every refusal. Nothing is written if there is one."""
    rows: list[Row] = []
    refusals = unused_declarations(scan, given)
    old_pairs = {(r.method, r.template): r for r in old if r.kind != "dynamic"}
    old_dynamic = {r.template: r for r in old if r.kind == "dynamic"}
    for pair, shapes in sorted(scan.pairs.items()):
        before = old_pairs.get(pair)
        found = [best_match(pair[0], shape, catalog) for shape in shapes]
        matches = [m for m in found if m is not None]
        try:
            if len(matches) == len(found):
                where = next(iter(shapes.values())).where
                rows.append(served_row(pair, where, matches, before, given))
            else:
                rows.append(unserved_row(pair, shapes, before, given, catalog))
        except RefusedError as refusal:
            refusals.append(str(refusal))
    for expected, message in dynamic_rows(scan):
        mark, reason = given.dynamic.get(expected.template, ("", ""))
        kept = old_dynamic.get(expected.template)
        if mark == expected.mark:
            rows.append(replace(expected, reason=reason))
        elif not mark and kept and kept.declares(expected):
            rows.append(kept)
        else:
            refusals.append(message)
    return rows, refusals


# --------------------------------------------------------------------------
# Command line
# --------------------------------------------------------------------------


def parser() -> argparse.ArgumentParser:
    top = argparse.ArgumentParser(
        description="Check every coord path backend/app calls against the lock."
    )
    top.add_argument("--root", type=Path, default=REPO_ROOT, help=argparse.SUPPRESS)
    modes = top.add_subparsers(dest="mode")
    modes.add_parser("check", help="compare with the lock (default; no network)")
    sub = modes.add_parser("refresh", help="rewrite the lock from coord's catalog")
    sub.add_argument("--catalog", type=Path, help="a saved GET /coord/agent-doors")
    sub.add_argument(
        "--accept-literal",
        nargs=2,
        action="append",
        default=[],
        metavar=("TEMPLATE", "REASON"),
        help="a literal segment that only a coord parameter accepts is intended",
    )
    sub.add_argument(
        "--pending",
        nargs=5,
        action="append",
        default=[],
        metavar=("METHOD", "TEMPLATE", "OWNER", "DATE", "REASON"),
        help="coord does not serve the pair yet; OWNER is a plan or owner/repo#n",
    )
    sub.add_argument(
        "--dynamic",
        nargs=2,
        action="append",
        default=[],
        metavar=("SITE", "REASON"),
        help="a call whose path is only known at run time",
    )
    sub.add_argument(
        "--non-url",
        nargs=2,
        action="append",
        default=[],
        metavar=("SITE", "REASON"),
        help="a use of a coord base that is not a request",
    )
    return top


def summary(scan: Scan, pending: int, dynamic: int) -> str:
    return (
        f"coord call paths: {scan.files} files scanned, {scan.sites} call sites, "
        f"{len(scan.pairs)} pairs, {pending} pending, {dynamic} dynamic"
    )


def run(args: argparse.Namespace) -> int:
    app = args.root / "backend" / "app"
    lock = args.root / "scripts" / "ci" / "coord_call_paths.tsv"
    program = Program(app, args.root)
    require_nonempty(program.files, "Python files", str(app))
    scan = Enumerator(program).scan()
    seen = len(scan.pairs) + len(scan.unresolved) + len(scan.unaccounted)
    require_nonempty(seen, "coord calls", str(app))

    if args.mode != "refresh":
        note(summary(scan, 0, len(scan.unresolved) + len(scan.unaccounted)))
        rows = read_lock(lock)
        pending = sum(r.kind == "pending" for r in rows)
        note(f"lock: {len(rows)} rows, {pending} pending")
        problems = check(scan, rows)
        for problem in problems:
            err(problem)
        if problems:
            err(f"{len(problems)} problem(s) between backend/app and {lock.name}.")
            return EXIT_VIOLATION
        note("every coord call is in the lock.")
        return 0

    given = declarations(args)
    old = read_lock(lock) if lock.exists() else []
    catalog, sha = load_catalog(args)
    rows, refusals = refresh(scan, old, given, catalog)
    note(
        summary(
            scan,
            sum(r.kind == "pending" for r in rows),
            len(scan.unresolved) + len(scan.unaccounted),
        )
    )
    note(f"coord build {sha}, {sum(map(len, catalog.values()))} routes")
    for refusal in refusals:
        err(refusal)
    if refusals:
        err(f"{len(refusals)} refusal(s); {lock.name} was not written.")
        return EXIT_VIOLATION
    write_lock(lock, rows, sha)
    note(f"wrote {len(rows)} rows to {lock}")
    return 0


def main(argv: list[str] | None = None) -> NoReturn:
    try:
        sys.exit(run(parser().parse_args(argv)))
    except ScanError as exc:
        err(str(exc))
        sys.exit(EXIT_VACUOUS)
    except Exception as exc:
        # Python's own exit code for a crash is 1, which here means a violation.
        traceback.print_exc()
        err(f"could not run: {type(exc).__name__}")
        sys.exit(EXIT_VACUOUS)


if __name__ == "__main__":
    main()
