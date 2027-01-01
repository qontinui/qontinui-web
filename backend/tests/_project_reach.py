"""Walk every backend route to the project tables and access checks it reaches.

The walk starts at a route's handler and its dependency callables and follows the
live function objects. It reads their source for names and types, so it works on the
app as imported and never sends a request.

What it reports is reach: code that can run, not code that always runs.

Run it on one route, also of another checkout::

    python -m tests._project_reach --backend <dir> --route "GET /api/v1/projects/"
    python -m tests._project_reach --backend . --json out.json

Exit codes: 0, no route in question touches project data without a check; 1, at
least one does; 2, the walk could not answer (bad arguments, unknown route).
"""

from __future__ import annotations

import argparse
import ast
import builtins
import collections
import collections.abc
import dataclasses
import functools
import importlib
import inspect
import json
import os
import re
import sys
import time
import types
import typing
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from pathlib import Path
from typing import Any

# --------------------------------------------------------------------------- #
# Registry
# --------------------------------------------------------------------------- #

_ENDPOINTS = "app.api.v1.endpoints."
_PERMISSION_SERVICE = "app.services.permissions.permission_service.PermissionService."

#: Functions that refuse a user without access to the project. Matched by identity.
PROJECT_CHECKS: tuple[str, ...] = (
    "app.services.permissions.project_access.can_user_access_project",
    "app.services.permissions.project_access.get_user_permission_level",
    "app.services.permissions.project_access.get_user_accessible_projects",
    _PERMISSION_SERVICE + "can_user_access_project",
    _PERMISSION_SERVICE + "get_user_permission_level",
    _PERMISSION_SERVICE + "get_user_accessible_projects",
    "app.utils.authorization.verify_project_access",
    "app.utils.authorization.is_project_owner",
    "app.utils.permission_utils.check_project_permission",
    "app.crud.project.get_owned_project",
    _ENDPOINTS + "ai_prompts.verify_project_access",
    _ENDPOINTS + "code_packages.verify_project_access",
    _ENDPOINTS + "collaboration.verify_project_permission",
    _ENDPOINTS + "conflicts.verify_project_permission",
    _ENDPOINTS + "custom_functions.verify_project_access",
    _ENDPOINTS + "element_annotations._check_project_access",
    _ENDPOINTS + "integration_testing.verify_project_access",
    _ENDPOINTS + "rag_builder.check_project_access",
    _ENDPOINTS + "rag_dashboard.check_project_access",
)

#: Dependency callables that perform the check themselves. Only these make a route
#: ``structural``. Every entry needs a behaviour test, like the list above.
STRUCTURAL_CHECKS: tuple[str, ...] = (
    "app.api.project_deps.readable_project_id",
    "app.api.project_deps.writable_project_id",
)

#: Tables with a ``project_id`` but no foreign-key path to ``project.projects``.
#: True: its rows are project data. A table missing here is an error.
DECLARED_OWNERSHIP: dict[str, bool] = {
    "coord.device_connections": True,
    "project.unified_workflows": True,
}

ROOT_TABLE = "project.projects"

#: Packages whose functions are followed. Anything else ends the walk.
PACKAGES: tuple[str, ...] = ("app", "qontinui_cloud_control")

#: Modules whose dependencies only establish who the caller is.
SIGN_IN_MODULES: tuple[str, ...] = ("app.api.deps", "app.auth", "fastapi_users")

#: Plain Starlette routes that are allowed: the OpenAPI document and its pages.
DOCS_ENDPOINTS: frozenset[str] = frozenset(
    {"openapi", "swagger_ui_html", "swagger_ui_redirect", "redoc_html"}
)


class ReachError(Exception):
    """The walk met something it must not guess about."""


def ensure_offline_env() -> None:
    """Defaults that let ``app.main`` import without a database or Redis."""
    for key, value in {
        "DATABASE_URL": "postgresql://user:pass@localhost:5432/db",
        "ENVIRONMENT": "development",
        "SECRET_KEY": "project-reach-dummy-secret-key-minimum-32-characters",
        "TESTING": "1",
        "REDIS_ENABLED": "false",
    }.items():
        os.environ.setdefault(key, value)


def resolve_dotted(path: str) -> types.FunctionType:
    """The function a dotted path names. Anything else is an error."""
    parts = path.split(".")
    for split in range(len(parts) - 1, 0, -1):
        name = ".".join(parts[:split])
        try:
            target: Any = importlib.import_module(name)
        except ModuleNotFoundError as error:
            if error.name and (name == error.name or name.startswith(error.name + ".")):
                continue
            raise
        for part in parts[split:]:
            target = inspect.getattr_static(target, part, None)
        if isinstance(target, staticmethod | classmethod):
            target = target.__func__
        if isinstance(target, types.FunctionType):
            return target
        break
    raise ReachError(f"{path} does not name a function")


def dotted(fn: Any) -> str:
    return f"{getattr(fn, '__module__', '?')}:{getattr(fn, '__qualname__', repr(fn))}"


# --------------------------------------------------------------------------- #
# Routes
# --------------------------------------------------------------------------- #


@dataclasses.dataclass(frozen=True)
class Operation:
    method: str
    path: str
    endpoint: Any
    dependant: Any

    @property
    def key(self) -> str:
        return f"{self.method} {self.path}"


def enumerate_operations(routes: Iterable[Any], prefix: str = "") -> list[Operation]:
    """Every HTTP operation and socket, through mounts. Unknown types are errors."""
    from fastapi.routing import APIRoute, APIWebSocketRoute
    from starlette.routing import Mount, Route
    from starlette.staticfiles import StaticFiles

    found: list[Operation] = []
    for route in routes:
        if isinstance(route, APIRoute):
            for method in sorted((route.methods - {"HEAD"}) or route.methods):
                found.append(
                    Operation(
                        method, prefix + route.path, route.endpoint, route.dependant
                    )
                )
        elif isinstance(route, APIWebSocketRoute):
            found.append(
                Operation(
                    "WEBSOCKET", prefix + route.path, route.endpoint, route.dependant
                )
            )
        elif isinstance(route, Mount):
            if isinstance(route.app, StaticFiles):
                continue
            inner = getattr(route.app, "routes", None)
            if inner is None:
                raise ReachError(f"mount {prefix}{route.path} has no route list")
            found.extend(enumerate_operations(inner, prefix + route.path))
        elif type(route) is Route and route.name in DOCS_ENDPOINTS:
            continue
        else:
            raise ReachError(
                f"route type {type(route).__name__} at "
                f"{prefix}{getattr(route, 'path', '?')} is not known to the walk"
            )
    return found


def dependency_calls(dependant: Any) -> list[Any]:
    """Every callable in the dependency tree, in order, without the handler."""
    calls = []
    for child in dependant.dependencies:
        if child.call is not None:
            calls.append(child.call)
        calls.extend(dependency_calls(child))
    return calls


def takes_project_id(dependant: Any) -> bool:
    """True when a parameter, or a field of a body model, is the project's id."""
    names = {"project_id", "projectId"}

    def in_type(tp: Any, seen: set[int]) -> bool:
        if id(tp) in seen:
            return False
        seen.add(id(tp))
        fields = tp.__dict__.get("__pydantic_fields__") if isinstance(tp, type) else {}
        for name, field in (fields or {}).items():
            if name in names or field.alias in names or in_type(field.annotation, seen):
                return True
        return any(in_type(arg, seen) for arg in typing.get_args(tp))

    params = (
        dependant.path_params
        + dependant.query_params
        + dependant.header_params
        + dependant.cookie_params
        + dependant.body_params
    )
    for param in params:
        if param.name in names or param.alias in names:
            return True
        if in_type(param.field_info.annotation, set()):
            return True
    return any(takes_project_id(child) for child in dependant.dependencies)


# --------------------------------------------------------------------------- #
# Tables
# --------------------------------------------------------------------------- #


@dataclasses.dataclass
class Tables:
    owned: frozenset[str]
    derived: frozenset[str]
    undeclared: tuple[str, ...]
    stale_declarations: tuple[str, ...]
    total: int
    #: Every mapped class, with the owned tables it maps (often none).
    models: dict[type, tuple[str, ...]]

    def __post_init__(self) -> None:
        bare = collections.defaultdict(set)
        for name in self.owned:
            bare[name.rsplit(".", 1)[-1].lower()].add(name)
        self._bare = dict(bare)
        self._full = {name.lower(): name for name in self.owned}
        names = "|".join(sorted(map(re.escape, self._bare), key=len, reverse=True))
        ident = rf'(?:"?(?P<schema>[a-z_]\w*)"?\s*\.\s*)?"?(?P<table>{names})"?'
        self._after_keyword = re.compile(
            rf"\b(?:FROM|JOIN|INTO|UPDATE|ONLY|USING|TABLE)\s+{ident}(?![\w.])", re.I
        )
        self._qualified = re.compile(
            rf'\b(?P<schema>[a-z_]\w*)"?\."?(?P<table>{names})"?(?!\w)', re.I
        )

    def in_sql(self, text: str) -> set[str]:
        """Owned tables named in a string: after a SQL keyword, or with a schema."""
        found: set[str] = set()
        if not self._bare:
            return found
        for match in self._after_keyword.finditer(text):
            schema, table = match["schema"], match["table"].lower()
            if schema is None:
                found |= self._bare[table]
            elif (full := f"{schema}.{table}".lower()) in self._full:
                found.add(self._full[full])
        for match in self._qualified.finditer(text):
            full = f"{match['schema']}.{match['table']}".lower()
            if full in self._full:
                found.add(self._full[full])
        return found


def owned_tables(
    base: Any, declared: Mapping[str, bool], root: str = ROOT_TABLE
) -> Tables:
    """The root table, every table with a foreign-key path to it, and the declared."""
    tables = base.metadata.tables
    if root not in tables:
        raise ReachError(f"{root} is not in the metadata")
    parents = {
        name: {fk.target_fullname.rsplit(".", 1)[0] for fk in table.foreign_keys}
        for name, table in tables.items()
    }
    derived = {root}
    while grown := {n for n, up in parents.items() if up & derived} - derived:
        derived |= grown
    loose = {n for n, t in tables.items() if "project_id" in t.c} - derived
    owned = derived | {n for n in loose if declared.get(n)}
    models: dict[type, tuple[str, ...]] = {}
    for mapper in base.registry.mappers:
        names = {getattr(t, "fullname", "") for t in mapper.tables}
        models[mapper.class_] = tuple(sorted(names & owned))
    return Tables(
        owned=frozenset(owned),
        derived=frozenset(derived),
        undeclared=tuple(sorted(loose - set(declared))),
        stale_declarations=tuple(sorted(set(declared) - loose)),
        total=len(tables),
        models=models,
    )


# --------------------------------------------------------------------------- #
# Values: what an expression can be
# --------------------------------------------------------------------------- #


class Obj:
    """A live object."""

    __slots__ = ("o",)

    def __init__(self, o: Any) -> None:
        self.o = o

    def __hash__(self) -> int:
        return hash((Obj, id(self.o)))

    def __eq__(self, other: object) -> bool:
        return isinstance(other, Obj) and other.o is self.o


@dataclasses.dataclass(frozen=True)
class Inst:
    """An instance of a class, or of a subclass unless ``exact``."""

    cls: type
    exact: bool = False


@dataclasses.dataclass(frozen=True)
class Fn:
    """An app function, and for a method the class it is called on."""

    fn: types.FunctionType
    on: type | None = None
    #: One of several classes the receiver may have. Enough to reach a table, not
    #: enough to count a check.
    maybe: bool = False


@dataclasses.dataclass(frozen=True)
class Super:
    """``super()`` in a method of ``owner`` called on ``on``."""

    on: type
    owner: type


@dataclasses.dataclass(frozen=True)
class Cont:
    """A container, or an iterator, of these values."""

    items: frozenset[Any]


@dataclasses.dataclass(frozen=True)
class Rows:
    """A statement, a result or a row of these models."""

    models: frozenset[type]


@dataclasses.dataclass(frozen=True)
class Col:
    """A mapped attribute, read on the class or on a row."""

    model: type
    name: str
    on_class: bool


@dataclasses.dataclass(frozen=True)
class Local:
    """A function defined inside the function being read."""

    node: Any


class _Mark:
    def __init__(self, name: str) -> None:
        self.name = name

    def __repr__(self) -> str:
        return self.name


UNKNOWN = _Mark("UNKNOWN")
#: Text or a number written in the source.
STATIC = _Mark("STATIC")
#: Something from a library that is not loaded, so it cannot hold app objects.
LIBRARY = _Mark("LIBRARY")

Value = frozenset[Any]
NONE: Value = frozenset()
DUNNO: Value = frozenset({UNKNOWN})
TEXT: Value = frozenset({STATIC})

_FUNCS = (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)
_LIVE_CONTAINERS = (dict, list, tuple, set, frozenset)


def union(values: Iterable[Value]) -> Value:
    return frozenset().union(*values)


def contain(items: Value) -> Value:
    """A container of these values. Nesting is bounded, so evaluation ends."""
    inner = union(v.items for v in items if isinstance(v, Cont))
    deeper = union(v.items for v in inner if isinstance(v, Cont))
    return frozenset({Cont(DUNNO if any(map(_is_cont, deeper)) else items)})


def _is_cont(v: Any) -> bool:
    return isinstance(v, Cont)


def guesses(values: Value) -> Value:
    """The same values, each function only one of several candidates."""
    return frozenset(
        dataclasses.replace(v, maybe=True) if isinstance(v, Fn) else v for v in values
    )


def _kind_of(v: Any) -> Any:
    """Equal for two values on which a name means the same."""
    if isinstance(v, Inst):
        return v.cls
    if isinstance(v, Obj) and not isinstance(v.o, type | types.ModuleType):
        return type(v.o)
    return v


def _is_vague(values: Value) -> bool:
    """A container of something the annotation does not name."""
    return any(isinstance(v, Cont) and UNKNOWN in v.items for v in values)


def _may_hold(v: Any) -> bool:
    """It can be a container, so a call on it may hand out a member."""
    if isinstance(v, Inst):
        return issubclass(v.cls, collections.abc.Collection)
    if isinstance(v, Obj):
        return isinstance(v.o, collections.abc.Collection)
    return v is UNKNOWN or isinstance(v, Cont)


def ordered(values: Value) -> list[Any]:
    """In a stable order, so that two walks of one app agree."""
    return sorted(values, key=_describe) if len(values) > 1 else list(values)


def _describe(v: Any) -> str:
    if isinstance(v, Obj):
        o = v.o
        if isinstance(o, type) or type(o) is types.FunctionType:
            return f"Obj {dotted(o)}"
        return f"Obj {type(o).__name__}"
    if isinstance(v, Rows):
        return "Rows " + " ".join(sorted(dotted(m) for m in v.models))
    if isinstance(v, Inst):
        return f"Inst {dotted(v.cls)}"
    if isinstance(v, Fn):
        return f"Fn {dotted(v.fn)} {dotted(v.on)}"
    return type(v).__name__


def layers(o: Any) -> Iterator[Any]:
    """The object and what it wraps. Never asks a proxy for an attribute."""
    for _ in range(25):
        yield o
        kind = type(o)
        if kind in (functools.partial, functools.cached_property):
            o = o.func
        elif kind in (staticmethod, classmethod, types.MethodType):
            o = o.__func__
        elif kind is property:
            o = o.fget
        elif kind in (types.FunctionType, functools._lru_cache_wrapper):
            o = o.__dict__.get("__wrapped__")
        else:
            return
        if o is None:
            return


def functions_of(o: Any) -> list[types.FunctionType]:
    return [x for x in layers(o) if type(x) is types.FunctionType]


# --------------------------------------------------------------------------- #
# Source
# --------------------------------------------------------------------------- #


class SourceIndex:
    """Function nodes by file, line and name."""

    def __init__(self) -> None:
        self._files: dict[str, dict[tuple[int, str], Any]] = {}
        self._twice: set[tuple[str, int, str]] = set()
        self._typing_only: dict[str, dict[str, tuple[str, str]]] = {}
        self._set_globals: dict[str, dict[str, list[tuple[Any, Any]]]] = {}

    def _load(self, filename: str) -> dict[tuple[int, str], Any]:
        if filename in self._files:
            return self._files[filename]
        index: dict[tuple[int, str], Any] = {}
        typing_only: dict[str, tuple[str, str]] = {}
        set_globals: dict[str, list[tuple[Any, Any]]] = collections.defaultdict(list)
        self._files[filename] = index
        self._typing_only[filename] = typing_only
        self._set_globals[filename] = set_globals
        try:
            tree = ast.parse(Path(filename).read_bytes())
        except (OSError, SyntaxError, ValueError):
            return index
        for node in ast.walk(tree):
            if isinstance(node, _FUNCS):
                name = getattr(node, "name", "<lambda>")
                lines = {d.lineno for d in getattr(node, "decorator_list", ())}
                for line in {node.lineno} | lines:
                    if index.setdefault((line, name), node) is not node:
                        self._twice.add((filename, line, name))
                self._note_global_setters(node, set_globals)
            elif isinstance(node, ast.If) and "TYPE_CHECKING" in ast.dump(node.test):
                for stmt in node.body:
                    if isinstance(stmt, ast.ImportFrom) and stmt.module:
                        for alias in stmt.names:
                            typing_only[alias.asname or alias.name] = (
                                stmt.module,
                                alias.name,
                            )
        return index

    @staticmethod
    def _note_global_setters(
        node: Any, found: dict[str, list[tuple[Any, Any]]]
    ) -> None:
        shared = {
            n for s in ast.walk(node) if isinstance(s, ast.Global) for n in s.names
        }
        for stmt in ast.walk(node) if shared else ():
            if isinstance(stmt, ast.Assign | ast.AnnAssign) and stmt.value:
                targets = (
                    stmt.targets if isinstance(stmt, ast.Assign) else [stmt.target]
                )
                for target in targets:
                    if isinstance(target, ast.Name) and target.id in shared:
                        found[target.id].append((node, stmt.value))

    def node(self, fn: types.FunctionType) -> Any:
        """The function's source. None when there is none."""
        code = fn.__code__
        line, name = code.co_firstlineno, code.co_name
        found = self._load(code.co_filename).get((line, name))
        if (code.co_filename, line, name) in self._twice:
            raise ReachError(
                f"two functions called {name} start on one line: {_location(fn)}"
            )
        return found

    def typing_only(self, fn: types.FunctionType) -> dict[str, Any]:
        """Names a module imports only for its annotations."""
        filename = fn.__code__.co_filename
        self._load(filename)
        found = {}
        for name, (module, attr) in self._typing_only[filename].items():
            loaded = sys.modules.get(module)
            if loaded is not None and attr in vars(loaded):
                found[name] = vars(loaded)[attr]
        return found

    def global_setters(self, filename: str, name: str) -> list[tuple[Any, Any]]:
        self._load(filename)
        return self._set_globals[filename].get(name, [])


def _bound_names(node: Any) -> Iterator[str]:
    if isinstance(node, ast.Name):
        yield node.id
    elif isinstance(node, ast.Tuple | ast.List):
        for item in node.elts:
            yield from _bound_names(item)
    elif isinstance(node, ast.Starred):
        yield from _bound_names(node.value)


def own_statements(node: Any) -> Iterator[Any]:
    """Every node of a function's body, without nested functions' own bodies."""
    stack = list(node.body) if isinstance(node.body, list) else [node.body]
    while stack:
        item = stack.pop()
        yield item
        if isinstance(item, _FUNCS):
            stack.extend(getattr(item, "decorator_list", ()))
            stack.extend(item.args.defaults)
            stack.extend(d for d in item.args.kw_defaults if d is not None)
        elif isinstance(item, ast.AnnAssign):
            stack.extend(x for x in (item.target, item.value) if x is not None)
        else:
            stack.extend(ast.iter_child_nodes(item))


class Scope:
    """The names one function binds, as expressions still to be evaluated."""

    def __init__(self, node: Any, parent: Scope | None) -> None:
        self.node = node
        self.parent = parent
        self.bindings: dict[str, list[tuple[str, Any]]] = collections.defaultdict(list)
        self.globals: set[str] = set()
        args = node.args
        for position, arg in enumerate(args.posonlyargs + args.args):
            self.bindings[arg.arg].append(("param", (arg, position)))
        for arg in args.kwonlyargs:
            self.bindings[arg.arg].append(("param", (arg, -1)))
        for arg in (args.vararg, args.kwarg):
            if arg is not None:
                self.bindings[arg.arg].append(("unknown", None))
        for item in own_statements(node):
            self._bind(item)

    def _target(self, target: Any, kind: str, value: Any) -> None:
        if isinstance(target, ast.Name):
            self.bindings[target.id].append((kind, value))
        elif isinstance(target, ast.Tuple | ast.List):
            matched = (
                kind == "value"
                and isinstance(value, ast.Tuple | ast.List)
                and len(value.elts) == len(target.elts)
            )
            for i, item in enumerate(target.elts):
                if matched:
                    self._target(item, "value", value.elts[i])
                else:
                    for name in _bound_names(item):
                        self.bindings[name].append(("part", (kind, value)))

    def _bind(self, item: Any) -> None:
        if isinstance(item, ast.Assign):
            for target in item.targets:
                self._target(target, "value", item.value)
        elif isinstance(item, ast.AnnAssign):
            self._target(item.target, "annotated", (item.annotation, item.value))
        elif isinstance(item, ast.AugAssign | ast.NamedExpr):
            self._target(item.target, "value", item.value)
        elif isinstance(item, ast.For | ast.AsyncFor | ast.comprehension):
            self._target(item.target, "each", item.iter)
        elif isinstance(item, ast.withitem) and item.optional_vars is not None:
            self._target(item.optional_vars, "entered", item.context_expr)
        elif isinstance(item, ast.ExceptHandler) and item.name:
            self.bindings[item.name].append(("raised", item.type))
        elif isinstance(item, ast.FunctionDef | ast.AsyncFunctionDef):
            self.bindings[item.name].append(("function", item))
        elif isinstance(item, ast.ClassDef):
            self.bindings[item.name].append(("unknown", None))
        elif isinstance(item, ast.Import):
            for alias in item.names:
                top = alias.name.split(".")[0]
                shown = alias.name if alias.asname else top
                self.bindings[alias.asname or top].append(
                    ("module", (alias.name, shown))
                )
        elif isinstance(item, ast.ImportFrom):
            for alias in item.names:
                self.bindings[alias.asname or alias.name].append(
                    ("import", (item.module or "", item.level, alias.name))
                )
        elif isinstance(item, ast.MatchAs | ast.MatchStar) and item.name:
            self.bindings[item.name].append(("unknown", None))
        elif isinstance(item, ast.Global):
            self.globals.update(item.names)


# --------------------------------------------------------------------------- #
# One function
# --------------------------------------------------------------------------- #


@dataclasses.dataclass
class Facts:
    """What one function does, before following anything."""

    #: Each function it follows, and whether it is only one of several candidates.
    follows: dict[Fn, bool] = dataclasses.field(default_factory=dict)
    tables: set[str] = dataclasses.field(default_factory=set)
    #: Names called on a receiver the walk could not type.
    lost_calls: set[str] = dataclasses.field(default_factory=set)
    #: The same for names that are read, for example to pass a bound method on.
    lost_reads: set[str] = dataclasses.field(default_factory=set)
    dynamic: set[str] = dataclasses.field(default_factory=set)
    compared: set[tuple[type, str]] = dataclasses.field(default_factory=set)
    lost_imports: set[str] = dataclasses.field(default_factory=set)

    def follow(self, fns: Iterable[Fn]) -> None:
        for f in fns:
            node = Fn(f.fn, f.on)
            self.follows[node] = f.maybe and self.follows.get(node, True)


#: Calls that send SQL text to a driver, by method name.
_SQL_METHODS = frozenset(
    {"execute", "executemany", "exec_driver_sql", "fetch", "fetchrow", "fetchval"}
)


class Identity:
    """A set of objects compared by identity, so unhashable ones can be asked."""

    def __init__(self, items: Iterable[Any]) -> None:
        self.items = list(items)

    def __contains__(self, o: object) -> bool:
        return any(o is item for item in self.items)


_DYNAMIC_CODE = Identity([eval, exec, importlib.import_module])
_KEEPS_CONTENT = Identity(
    [list, tuple, set, frozenset, sorted, reversed, enumerate, iter]
)


class Reader:
    """Evaluates one function's source against the live objects it names."""

    def __init__(
        self, walk: Walk, fn: types.FunctionType, node: Any, on: type | None
    ) -> None:
        self.walk = walk
        self.fn = fn
        self.node = node
        self.namespace = fn.__globals__
        self.owner = walk.owner(fn)
        self.on = on or self.owner
        self.lost_imports: set[str] = set()
        self._scopes: dict[int, Scope] = {}
        self._solved: dict[Any, Value] = {}
        self._solving: dict[Any, Value] = {}
        self._rules: dict[Any, Callable[[], Value]] = {}
        self._changed = False
        self._exprs: dict[tuple[int, int], Value] = {}
        self.root = self.scope(node, None)
        self.cells: dict[str, Any] = {}
        for name, cell in zip(
            fn.__code__.co_freevars, fn.__closure__ or (), strict=True
        ):
            try:
                self.cells[name] = cell.cell_contents
            except ValueError:
                continue

    def scope(self, node: Any, parent: Scope | None) -> Scope:
        if id(node) not in self._scopes:
            self._scopes[id(node)] = Scope(node, parent)
        return self._scopes[id(node)]

    # -- names -------------------------------------------------------------- #

    def name(self, name: str, scope: Scope) -> Value:
        where: Scope | None = scope
        while where is not None and name not in where.globals:
            if name in where.bindings:
                return self._local(name, where)
            where = where.parent
        if name in self.cells:
            return self.walk.wrap(self.cells[name])
        if name == "__class__" and self.owner is not None:
            return frozenset({Obj(self.owner)})
        if self.namespace.get(name) is not None:
            return self.walk.wrap(self.namespace[name])
        if name not in self.namespace and name in vars(builtins):
            return self.walk.wrap(vars(builtins)[name])
        return self._shared_global(name)

    def variable(self, key: Any, rule: Callable[[], Value]) -> Value:
        """The value of a name that may depend on itself: the least fixed point."""
        if key in self._solved:
            return self._solved[key]
        if key in self._solving:
            return self._solving[key]
        outermost = not self._solving
        self._solving[key] = NONE
        self._rules[key] = rule
        self._solving[key] = rule()
        self._changed = True
        if not outermost:
            return self._solving[key]
        for _ in range(20):
            self._changed = False
            self._exprs.clear()
            for name in list(self._rules):
                found = self._solving[name] | self._rules[name]()
                if found != self._solving[name]:
                    self._solving[name] = found
                    self._changed = True
            if not self._changed:
                break
        else:
            raise ReachError(f"no fixed point in {dotted(self.fn)}")
        self._solved |= self._solving
        self._solving.clear()
        self._rules.clear()
        self._exprs.clear()
        return self._solved[key]

    def _shared_global(self, name: str) -> Value:
        """A module variable that is still None: its annotation, or its setters."""

        def rule() -> Value:
            hint = (self.namespace.get("__annotations__") or {}).get(name)
            found = self.walk.annotation(hint, self.fn) - DUNNO
            if found:
                return found
            filename = self.fn.__code__.co_filename
            for node, value in self.walk.source.global_setters(filename, name):
                found |= self.expr(value, self.scope(node, None))
            return found or DUNNO

        return self.variable(("global", name), rule)

    def _local(self, name: str, scope: Scope) -> Value:
        return self.variable(
            (id(scope), name),
            lambda: union(
                self._binding(kind, value, scope)
                for kind, value in scope.bindings[name]
            ),
        )

    def _binding(self, kind: str, value: Any, scope: Scope) -> Value:
        if kind == "value":
            return self.expr(value, scope)
        if kind == "each":
            return self.items(self.expr(value, scope))
        if kind == "entered":
            return self.entered(self.expr(value, scope))
        if kind == "part":
            inner, part = value
            return self.items(self._binding(inner, part, scope))
        if kind == "annotated":
            annotation, expr = value
            hinted = self.hint(annotation) - DUNNO
            return hinted or (self.expr(expr, scope) if expr is not None else DUNNO)
        if kind == "param":
            arg, position = value
            return self._param(arg, position, scope)
        if kind == "function":
            return frozenset({Local(value)})
        if kind == "module":
            return self._module(*value)
        if kind == "import":
            return self._import(*value)
        if kind == "raised" and value is not None:
            return frozenset(
                Inst(v.o)
                for v in self.expr(value, scope)
                if isinstance(v, Obj) and isinstance(v.o, type)
            )
        return DUNNO

    def hint(self, annotation: Any) -> Value:
        """An annotation in the source, evaluated in the module's names."""
        return self.walk.annotation(ast.unparse(annotation), self.fn)

    def _param(self, arg: ast.arg, position: int, scope: Scope) -> Value:
        if scope.node is self.node:
            if position == 0 and self.owner is not None and self.on is not None:
                static = inspect.getattr_static(self.owner, self.fn.__name__, None)
                if isinstance(static, classmethod) or self.fn.__name__ == "__new__":
                    return frozenset({Obj(self.on)})
                if not isinstance(static, staticmethod):
                    return frozenset({Inst(self.on, exact=True)})
            return self.walk.parameter(self.fn, arg.arg)
        return self.hint(arg.annotation) if arg.annotation is not None else DUNNO

    def _module(self, full: str, shown: str) -> Value:
        if self._load(full) is None:
            return DUNNO if self.walk.follows(full) else frozenset({LIBRARY})
        return self.walk.wrap(sys.modules[shown])

    def _import(self, module: str, level: int, name: str) -> Value:
        if level:
            package = str(self.namespace.get("__package__") or "").split(".")
            base = package[: len(package) - level + 1]
            module = ".".join([*base, *([module] if module else [])])
        loaded = self._load(module)
        if loaded is None:
            return DUNNO if self.walk.follows(module) else frozenset({LIBRARY})
        if name in vars(loaded):
            return self.walk.wrap(vars(loaded)[name]) or DUNNO
        child = self._load(f"{module}.{name}")
        if child is None and "__getattr__" in vars(loaded):
            try:
                return self.walk.wrap(getattr(loaded, name))
            except AttributeError:
                return DUNNO
        return self.walk.wrap(child) or DUNNO

    def _load(self, name: str) -> types.ModuleType | None:
        """Loads app modules, as the function would. Libraries only if loaded."""
        if name not in sys.modules and self.walk.follows(name):
            try:
                importlib.import_module(name)
            except ModuleNotFoundError as error:
                if error.name != name:
                    self.lost_imports.add(name)
            except Exception:  # noqa: BLE001 -- reported through rule R4
                self.lost_imports.add(name)
        return sys.modules.get(name)

    # -- expressions -------------------------------------------------------- #

    def expr(self, node: Any, scope: Scope) -> Value:
        key = (id(node), id(scope))
        if key not in self._exprs:
            self._exprs[key] = self._expr(node, scope)
        return self._exprs[key]

    def _expr(self, node: Any, scope: Scope) -> Value:
        if isinstance(node, ast.Constant):
            return NONE if node.value is None else TEXT
        if isinstance(node, ast.Name):
            return self.name(node.id, scope)
        if isinstance(node, ast.Attribute):
            return self.attribute(self.expr(node.value, scope), node.attr)
        if isinstance(node, ast.Call):
            return self.call(node, scope)
        if isinstance(node, ast.Await | ast.Starred | ast.NamedExpr):
            return self.expr(node.value, scope)
        if isinstance(node, ast.IfExp):
            return self.expr(node.body, scope) | self.expr(node.orelse, scope)
        if isinstance(node, ast.BoolOp):
            return union(self.expr(v, scope) for v in node.values)
        if isinstance(node, ast.Tuple | ast.List | ast.Set):
            return contain(union(self.expr(e, scope) for e in node.elts))
        if isinstance(node, ast.Dict):
            parts = [*node.values, *(k for k in node.keys if k is not None)]
            return contain(union(self.expr(p, scope) for p in parts))
        if isinstance(node, ast.ListComp | ast.SetComp | ast.GeneratorExp):
            return contain(self.expr(node.elt, scope))
        if isinstance(node, ast.DictComp):
            both = self.expr(node.key, scope) | self.expr(node.value, scope)
            return contain(both)
        if isinstance(node, ast.Subscript):
            return self.items(self.expr(node.value, scope))
        if isinstance(node, ast.JoinedStr):
            return self._joined(
                self.expr(v.value, scope)
                for v in node.values
                if isinstance(v, ast.FormattedValue)
            )
        if isinstance(node, ast.BinOp):
            sides = [self.expr(node.left, scope), self.expr(node.right, scope)]
            kept = frozenset(v for v in union(sides) if isinstance(v, Rows | Cont))
            return kept or self._joined(sides)
        if isinstance(node, ast.UnaryOp | ast.Compare):
            return frozenset({Inst(bool)})
        if isinstance(node, ast.Lambda):
            return frozenset({Local(node)})
        return DUNNO

    def is_text(self, value: Value) -> bool:
        """Built only from text and numbers written in the source."""
        return bool(value) and all(
            v is STATIC
            or (isinstance(v, Obj) and isinstance(v.o, str | int | float))
            or (isinstance(v, Cont) and self.is_text(v.items))
            or (isinstance(v, Obj) and self._is_text_container(v.o))
            for v in value
        )

    def _is_text_container(self, o: Any) -> bool:
        return isinstance(o, _LIVE_CONTAINERS) and self.is_text(self.walk.contents(o))

    def _joined(self, parts: Iterable[Value]) -> Value:
        if all(self.is_text(p) for p in parts):
            return TEXT
        return frozenset({Inst(str), UNKNOWN})

    def items(self, value: Value) -> Value:
        found: set[Any] = set()
        for v in value:
            if isinstance(v, Cont):
                found |= v.items or DUNNO
            elif isinstance(v, Obj) and isinstance(v.o, _LIVE_CONTAINERS):
                found |= self.walk.contents(v.o)
            elif v is STATIC or v is LIBRARY or isinstance(v, Rows):
                found.add(v)
            else:
                found.add(UNKNOWN)
        return frozenset(found)

    def entered(self, value: Value) -> Value:
        """What ``with value as x`` binds."""
        found: set[Any] = set()
        for v in value:
            if isinstance(v, Cont):
                found |= v.items
            elif isinstance(v, Inst) and self.walk.is_app(v.cls):
                result = NONE
                for name in ("__aenter__", "__enter__"):
                    for f in self.walk.methods(v, name):
                        result |= self.walk.returns(f)
                found |= (result - DUNNO) or {v}
            else:
                found.add(v)
        return frozenset(found)

    def attribute(self, value: Value, name: str) -> Value:
        return union(found for _, found in self.walk.members(value, name)) or DUNNO

    def call(self, node: ast.Call, scope: Scope) -> Value:
        func = node.func
        if isinstance(func, ast.Name) and func.id == "super":
            if self.owner is not None and self.on is not None:
                return frozenset({Super(self.on, self.owner)})
        if isinstance(func, ast.Name) and func.id == "getattr" and len(node.args) > 1:
            names = self._attribute_names(node.args[1], scope)
            if names is None:
                return DUNNO
            on = self.expr(node.args[0], scope)
            found = union(self.attribute(on, name) for name in names)
            return found | union(self.expr(a, scope) for a in node.args[2:])
        if isinstance(func, ast.Attribute):
            base = self.expr(func.value, scope)
            if func.attr in ("join", "format") and self.is_text(base):
                given = [*node.args, *(k.value for k in node.keywords)]
                return self._joined(self.expr(a, scope) for a in given)
            held = frozenset(
                v
                for v in base
                if isinstance(v, Cont)
                or (isinstance(v, Obj) and isinstance(v.o, _LIVE_CONTAINERS))
            )
            if held:
                return held | self.items(held)
        found = NONE
        for v in ordered(self.expr(func, scope)):
            result = self._result(v, scope)
            found |= self._library_result(v, node, scope) if result is None else result
        return found

    def _attribute_names(self, node: Any, scope: Scope) -> list[str] | None:
        """The names ``getattr`` is given. None when only running it tells."""
        if isinstance(node, ast.Constant):
            return [node.value] if isinstance(node.value, str) else None
        found = [v.o if isinstance(v, Obj) else None for v in self.expr(node, scope)]
        names = [name for name in found if isinstance(name, str)]
        return sorted(names) if names and len(names) == len(found) else None

    def _result(self, v: Any, scope: Scope) -> Value | None:
        """The result of calling an app value. None when a library decides it."""
        if isinstance(v, Local):
            returns = getattr(v.node, "returns", None)
            hinted = self.hint(returns) - DUNNO if returns is not None else NONE
            return hinted or self.variable(
                ("returned", id(v.node)),
                lambda: self.returned(v.node, self.scope(v.node, scope)),
            )
        if isinstance(v, Inst) and self.walk.is_app(v.cls):
            return union(map(self.walk.returns, self.walk.methods(v, "__call__")))
        if isinstance(v, Fn):
            return self.walk.returns(v)
        if not isinstance(v, Obj):
            return None
        if isinstance(v.o, type):
            if v.o in self.walk.tables.models:
                return frozenset({Rows(frozenset({v.o}))})
            return frozenset({Inst(v.o, True)}) if self.walk.is_app(v.o) else None
        own = self.walk.nodes(v.o)
        if own:
            return self.walk.returns(own[0])
        if self.walk.is_app(type(v.o)):
            return self._result(Inst(type(v.o), True), scope)
        return None

    def _library_result(self, v: Any, node: ast.Call, scope: Scope) -> Value:
        arguments = [*node.args, *(k.value for k in node.keywords)]
        if isinstance(node.func, ast.Attribute):
            arguments.append(node.func.value)
        given = union(self.expr(a, scope) for a in arguments)
        models = frozenset().union(*(self.models_in(a) for a in given))
        if models:
            rows = frozenset({Rows(models)})
            return rows | DUNNO if v is UNKNOWN else rows
        if v is LIBRARY:
            return frozenset({LIBRARY})
        if not isinstance(v, Obj):
            return DUNNO
        if v.o is str:
            return self._joined(self.expr(a, scope) for a in node.args)
        if node.args and v.o in _KEEPS_CONTENT:
            return self.expr(node.args[0], scope)
        if node.args and v.o is next:
            return self.items(self.expr(node.args[0], scope))
        if isinstance(v.o, type):
            return frozenset({Inst(v.o)})
        for fn in functions_of(v.o)[-1:]:
            return self.walk.library_returns(fn)
        return DUNNO

    def models_in(self, v: Any) -> frozenset[type]:
        if isinstance(v, Rows):
            return v.models
        if isinstance(v, Col):
            return frozenset({v.model} & self.walk.tables.models.keys())
        if isinstance(v, Obj) and isinstance(v.o, type):
            return frozenset({v.o} & self.walk.tables.models.keys())
        if isinstance(v, Cont):
            return frozenset().union(*(self.models_in(i) for i in v.items))
        return frozenset()

    def returned(self, node: Any, scope: Scope) -> Value:
        """What the return statements give."""
        if isinstance(node, ast.Lambda):
            return self.expr(node.body, scope)
        found, yielded = NONE, NONE
        for item in own_statements(node):
            if isinstance(item, ast.Return) and item.value is not None:
                found |= self.expr(item.value, scope)
            elif isinstance(item, ast.Yield) and item.value is not None:
                yielded |= self.expr(item.value, scope)
        return found | contain(yielded) if yielded else found

    # -- effects ------------------------------------------------------------- #

    def facts(self) -> Facts:
        facts = Facts()
        self._visit(self.node, self.root, facts)
        facts.lost_imports |= self.lost_imports
        return facts

    def _visit(self, fnode: Any, scope: Scope, facts: Facts) -> None:
        skip = {id(n) for n in _docstrings(fnode)}
        called, tested = set(), set()
        for item in own_statements(fnode):
            if isinstance(item, ast.Call):
                called.add(id(item.func))
            elif isinstance(item, ast.If | ast.IfExp | ast.While | ast.Assert):
                tested |= {id(n) for n in ast.walk(item.test)}
        for item in own_statements(fnode):
            if isinstance(item, _FUNCS):
                self._visit(item, self.scope(item, scope), facts)
            elif isinstance(item, ast.Constant):
                if isinstance(item.value, str) and id(item) not in skip:
                    facts.tables |= self.walk.tables.in_sql(item.value)
            elif isinstance(item, ast.JoinedStr):
                text = "".join(
                    str(p.value) if isinstance(p, ast.Constant) else " ? "
                    for p in item.values
                )
                facts.tables |= self.walk.tables.in_sql(text)
            elif isinstance(item, ast.Name) and isinstance(item.ctx, ast.Load):
                found = self.expr(item, scope)
                self._use(found, facts)
                if id(item) in called and (not found or UNKNOWN in found):
                    facts.lost_calls.add(item.id)
            elif isinstance(item, ast.Attribute) and isinstance(item.ctx, ast.Load):
                self._read(item, scope, facts, id(item) in called)
            elif isinstance(item, ast.Call):
                self._called(item, scope, facts)
            elif isinstance(item, ast.Compare):
                self._compared(item, scope, facts, id(item) in tested)
            elif isinstance(item, ast.withitem | ast.For | ast.AsyncFor):
                self._protocol(item, scope, facts)

    def _read(
        self, item: ast.Attribute, scope: Scope, facts: Facts, called: bool
    ) -> None:
        receiver = self.expr(item.value, scope)
        for _, member in self.walk.members(receiver, item.attr):
            self._use(member, facts)
        if self._loses(receiver, item.attr):
            (facts.lost_calls if called else facts.lost_reads).add(item.attr)

    def _loses(self, receiver: Value, name: str) -> bool:
        """The walk cannot tell what the name is on this receiver."""
        return not receiver or any(
            UNKNOWN in member and not self.walk.has_member(v, name)
            for v, member in self.walk.members(receiver, name)
        )

    def _use(self, value: Value, facts: Facts) -> None:
        models = self.walk.tables.models
        for v in value:
            if isinstance(v, Obj):
                self.walk.use_object(v.o, facts)
            elif isinstance(v, Fn):
                facts.follow([v])
            elif isinstance(v, Col):
                facts.tables.update(models.get(v.model, ()))
                target = self.walk.related(v.model, v.name)
                if target is not None:
                    facts.tables.update(models.get(target, ()))

    def _called(self, item: ast.Call, scope: Scope, facts: Facts) -> None:
        callee = self.expr(item.func, scope)
        facts.follow(self.walk.hooks(callee, "__call__"))
        for v in callee:
            if isinstance(v, Obj) and v.o in _DYNAMIC_CODE:
                facts.dynamic.add(v.o.__name__)
            elif isinstance(v, Obj) and v.o in self.walk.sql_text and item.args:
                if not self.is_text(self._sql(item.args[0], scope)):
                    facts.dynamic.add("sql")
        func = item.func
        if not isinstance(func, ast.Name | ast.Attribute):
            self._use(callee, facts)
        if (not callee or UNKNOWN in callee) and not self._accounted(func, scope):
            facts.dynamic.add("call of an unknown function")
        if isinstance(func, ast.Name) and func.id == "getattr" and len(item.args) > 1:
            self._use(self.expr(item, scope), facts)
            on = self.expr(item.args[0], scope)
            for name in self._attribute_names(item.args[1], scope) or ():
                if self._loses(on, name):
                    facts.lost_reads.add(name)
        if isinstance(func, ast.Attribute) and func.attr in _SQL_METHODS and item.args:
            sql = self._sql(item.args[0], scope)
            if Inst(str) in sql or (
                (not sql or UNKNOWN in sql)
                and not any(isinstance(v, Rows) for v in sql)
                and self._takes_plain_sql(func, scope)
            ):
                facts.dynamic.add("sql")
        if isinstance(func, ast.Attribute) and func.attr in ("has", "any"):
            self._related_columns(item, self.expr(func.value, scope), scope, facts)

    def _takes_plain_sql(self, func: ast.Attribute, scope: Scope) -> bool:
        """False when SQLAlchemy runs it: its ``execute`` refuses a plain string."""
        on = self.expr(func.value, scope)
        ours = on and all(isinstance(v, Inst) and _is_sqlalchemy(v.cls) for v in on)
        return func.attr == "exec_driver_sql" or not ours

    def _accounted(self, node: Any, scope: Scope, seen: frozenset[str] = NONE) -> bool:
        """An unknown function that is reported or followed somewhere else.

        A parameter is followed where the caller names it. An attribute is reported
        by its name (R1).
        """
        if isinstance(node, ast.Attribute):
            return True
        if isinstance(node, ast.Await):
            return self._accounted(node.value, scope, seen)
        if isinstance(node, ast.BoolOp):
            return all(self._accounted(v, scope, seen) for v in node.values)
        if isinstance(node, ast.IfExp):
            parts = (node.body, node.orelse)
            return all(self._accounted(v, scope, seen) for v in parts)
        found = self.expr(node, scope)
        if found and UNKNOWN not in found:
            return True
        if isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name) and node.func.id == "getattr":
                named = len(node.args) > 1 and self._attribute_names(
                    node.args[1], scope
                )
                return bool(named)
            # A function that is followed, or a library's, was read for what it
            # returns. A container was not read for what it holds.
            if isinstance(node.func, ast.Attribute):
                on = self.expr(node.func.value, scope)
                return bool(on) and not any(map(_may_hold, on))
            return self._accounted(node.func, scope, seen)
        if not isinstance(node, ast.Name):
            return isinstance(node, ast.Constant)
        where: Scope | None = scope
        while where is not None and node.id not in where.bindings:
            where = where.parent
        if where is None or node.id in seen:
            return where is not None
        return all(
            kind in ("param", "each")
            or (kind == "value" and self._accounted(value, where, seen | {node.id}))
            for kind, value in where.bindings[node.id]
        )

    def _related_columns(
        self, item: ast.Call, on: Value, scope: Scope, facts: Facts
    ) -> None:
        """``Model.relation.has(column=value)`` compares a column of its target."""
        for v in on:
            if isinstance(v, Col) and v.on_class:
                target = self.walk.related(v.model, v.name)
                if target is not None:
                    facts.compared |= {
                        (target, k.arg)
                        for k in item.keywords
                        if k.arg is not None
                        and not isinstance(k.value, ast.Constant)
                        and self.expr(k.value, scope)
                    }

    def _sql(self, node: Any, scope: Scope) -> Value:
        """Like ``expr``, but reads the text an app function returns."""
        found = self.expr(node, scope)
        if isinstance(node, ast.Call) and Inst(str) in found:
            inferred = union(
                self.walk.inferred_returns(f)
                for v in self.expr(node.func, scope)
                for f in (
                    [v]
                    if isinstance(v, Fn)
                    else self.walk.nodes(v.o)
                    if isinstance(v, Obj)
                    else []
                )
            )
            return inferred or found
        return found

    def _compared(
        self, item: ast.Compare, scope: Scope, facts: Facts, tested: bool
    ) -> None:
        sides = [item.left, *item.comparators]
        for pair in zip(sides, sides[1:], strict=False):
            for side, other in (pair, pair[::-1]):
                if isinstance(other, ast.Constant) or not self.expr(other, scope):
                    continue
                for v in self.expr(side, scope):
                    if isinstance(v, Col) and (v.on_class or tested):
                        facts.compared.add((v.model, v.name))

    def _protocol(self, item: Any, scope: Scope, facts: Facts) -> None:
        """Methods that ``with`` and ``for`` call without naming them."""
        if isinstance(item, ast.withitem):
            value = self.expr(item.context_expr, scope)
            names = ("__aenter__", "__aexit__", "__enter__", "__exit__")
        else:
            value = self.expr(item.iter, scope)
            names = ("__aiter__", "__anext__", "__iter__", "__next__")
        facts.follow(self.walk.hooks(value, *names))


def _docstrings(fnode: Any) -> Iterator[Any]:
    for node in ast.walk(fnode):
        body = getattr(node, "body", None)
        if isinstance(body, list) and body and isinstance(body[0], ast.Expr):
            if isinstance(body[0].value, ast.Constant):
                yield body[0].value


# --------------------------------------------------------------------------- #
# The walk
# --------------------------------------------------------------------------- #


@dataclasses.dataclass
class Record:
    """What one operation reaches."""

    method: str
    path: str
    handler: str
    source: str
    tables: list[str]
    checks: list[str]
    #: ``structural``, ``reach-only`` or ``none``.
    protection: str
    takes_project_id: bool
    lost_calls: list[str]
    lost_reads: list[str]
    dynamic: list[str]
    lost_imports: list[str]
    dependencies: list[str]
    rules: dict[str, list[str]] = dataclasses.field(default_factory=dict)

    @property
    def key(self) -> str:
        return f"{self.method} {self.path}"

    @property
    def touches(self) -> bool:
        return bool(self.tables)

    @property
    def unchecked(self) -> bool:
        return self.touches and self.protection == "none"


class Walk:
    """The reach walk over one app. Build it once; it caches every function."""

    def __init__(
        self,
        *,
        base: Any,
        checks: Iterable[Any],
        structural: Iterable[Any] = (),
        packages: Sequence[str] = PACKAGES,
        declared: Mapping[str, bool] = DECLARED_OWNERSHIP,
    ) -> None:
        import sqlalchemy

        self.packages = tuple(packages)
        self.tables = owned_tables(base, declared)
        self.structural = {f for c in structural for f in functions_of(c)[-1:]}
        self.checks = {f for c in checks for f in functions_of(c)[-1:]}
        self.checks |= self.structural
        self.source = SourceIndex()
        self.sql_text = Identity(
            [sqlalchemy.text, sqlalchemy.literal_column, sqlalchemy.DDL]
        )
        self._facts: dict[Fn, Facts] = {}
        self._readers: dict[Fn, Reader | None] = {}
        self._returns: dict[Fn, Value] = {}
        self._inferred: dict[Fn, Value] = {}
        self._attrs: dict[tuple[Inst, str], Value] = {}
        self._lineage: dict[type, list[type]] = {}
        self._contents: dict[int, tuple[Any, Value]] = {}
        self._resolving: list[Any] = []

    # -- what belongs to the app --------------------------------------------- #

    def follows(self, module: str) -> bool:
        return any(module == p or module.startswith(p + ".") for p in self.packages)

    def is_app(self, o: Any) -> bool:
        if isinstance(o, type):
            module = o.__dict__.get("__module__")
        elif type(o) is types.FunctionType:
            module = o.__module__
        else:
            return False
        return isinstance(module, str) and self.follows(module)

    def wrap(self, o: Any) -> Value:
        return NONE if o is None else frozenset({Obj(o)})

    def contents(self, o: Any) -> Value:
        """The members of a live container."""
        if id(o) not in self._contents:
            members = [*o.keys(), *o.values()] if isinstance(o, dict) else list(o)
            found = frozenset(Obj(m) for m in members if m is not None) or DUNNO
            self._contents[id(o)] = (o, found)
        return self._contents[id(o)][1]

    def related(self, model: type, name: str) -> type | None:
        """The model a relationship attribute loads."""
        import sqlalchemy

        if model not in self.tables.models:
            return None
        relationships: Any = sqlalchemy.inspect(model).relationships
        return relationships[name].mapper.class_ if name in relationships else None

    # -- members --------------------------------------------------------------- #

    def once(self, cache: dict[Any, Value], key: Any, rule: Any) -> Value:
        """Evaluate across functions. A cycle that is not direct is UNKNOWN."""
        if key not in cache:
            if key in self._resolving:
                return NONE if self._resolving[-1] == key else DUNNO
            self._resolving.append(key)
            try:
                cache[key] = rule()
            finally:
                self._resolving.pop()
        return cache[key]

    def lineage(self, v: Inst) -> list[type]:
        """The classes an instance may have: one, or the app's subclasses too."""
        if v.exact or not self.is_app(v.cls):
            return [v.cls]
        if v.cls not in self._lineage:
            found, stack = [v.cls], [v.cls]
            while stack:
                children = type.__subclasses__(stack.pop())
                for child in sorted(filter(self.is_app, children), key=dotted):
                    if child not in found:
                        found.append(child)
                        stack.append(child)
            concrete = [c for c in found if not inspect.isabstract(c)]
            self._lineage[v.cls] = concrete or found
        return self._lineage[v.cls]

    def nodes(self, o: Any, on: type | None = None, maybe: bool = False) -> list[Fn]:
        """The app functions in a live object, outermost first."""
        return [
            Fn(f, (on or owner) if (owner := self.owner(f)) else None, maybe)
            for f in functions_of(o)
            if self.is_app(f)
        ]

    def members(self, receiver: Value, name: str) -> list[tuple[Any, Value]]:
        """What the name can be on each value the receiver can have."""
        several = len({_kind_of(v) for v in receiver}) > 1
        return [
            (v, guesses(self.member(v, name)) if several else self.member(v, name))
            for v in ordered(receiver)
        ]

    def hooks(self, receiver: Value, *names: str) -> list[Fn]:
        """The app methods Python calls on this receiver without naming them."""
        several = len({_kind_of(v) for v in receiver}) > 1
        found = frozenset(
            f for v in receiver for name in names for f in self.methods(v, name)
        )
        return list(guesses(found) if several else found)

    def methods(self, v: Any, name: str) -> list[Fn]:
        """The app methods a name means on this receiver."""
        if isinstance(v, Obj) and not isinstance(v.o, type):
            v = Inst(type(v.o), exact=True)
        if not isinstance(v, Inst) or not self.is_app(v.cls):
            return []
        classes = self.lineage(v)
        found = {
            c: self.nodes(inspect.getattr_static(c, name, None), c, len(classes) > 1)
            for c in classes
        }
        return list(dict.fromkeys(f for fns in found.values() for f in fns))

    def has_member(self, v: Any, name: str) -> bool:
        """True when the receiver is known to have the attribute."""
        if isinstance(v, Inst):
            return any(
                inspect.getattr_static(c, name, UNKNOWN) is not UNKNOWN
                for c in self.lineage(v)
            )
        if isinstance(v, Obj):
            return inspect.getattr_static(v.o, name, UNKNOWN) is not UNKNOWN
        return v is not UNKNOWN

    def member(self, v: Any, name: str) -> Value:
        """What ``v.name`` can be."""
        if isinstance(v, Rows):
            return self._row_member(v, name)
        if isinstance(v, Col):
            target = self.related(v.model, v.name)
            if target is not None:
                return self._row_member(Rows(frozenset({target})), name)
            return frozenset({v})
        if isinstance(v, Inst):
            if v.cls in self.tables.models:
                return self._row_member(Rows(frozenset({v.cls})), name)
            return self._instance_member(v, name)
        if isinstance(v, Super):
            return self._super_member(v, name)
        if isinstance(v, Obj):
            return self._live_member(v.o, name)
        return frozenset({v})

    def _super_member(self, v: Super, name: str) -> Value:
        order = v.on.__mro__
        for cls in order[order.index(v.owner) + 1 :]:
            if name in vars(cls):
                own = frozenset(self.nodes(vars(cls)[name], v.on))
                return own or self.wrap(vars(cls)[name])
        return DUNNO

    def _row_member(self, v: Rows, name: str) -> Value:
        found: set[Any] = set()
        for model in v.models:
            if self._mapped(model, name):
                found.add(Col(model, name, on_class=False))
                target = self.related(model, name)
                if target is not None:
                    found.add(Rows(frozenset({target})))
            found |= set(self.methods(Inst(model, exact=True), name))
        return frozenset(found) or frozenset({v})

    def _below(self, base: type) -> list[type]:
        """The models of a generic ``type[T]``, when ``base`` is T's bound."""
        if base is object or base in self.tables.models or not self._is_base(base):
            return []
        return [m for m in self.tables.models if issubclass(m, base)]

    def _is_base(self, cls: type) -> bool:
        return "registry" in cls.__dict__ and "metadata" in cls.__dict__

    def _mapped(self, model: type, name: str) -> bool:
        import sqlalchemy

        return name in sqlalchemy.inspect(model).all_orm_descriptors

    def _live_member(self, o: Any, name: str) -> Value:
        from sqlalchemy.sql.base import ReadOnlyColumnCollection

        if isinstance(o, ReadOnlyColumnCollection) and name in o:
            return self.wrap(o[name])
        if isinstance(o, types.ModuleType):
            if name in vars(o):
                return self.wrap(vars(o)[name])
            return self.wrap(sys.modules.get(f"{o.__name__}.{name}")) or DUNNO
        if isinstance(o, type):
            if o in self.tables.models and self._mapped(o, name):
                return frozenset({Col(o, name, on_class=True)})
            if any(self._mapped(m, name) for m in self._below(o)):
                return frozenset({Col(o, name, on_class=True)})
            own = frozenset(self.nodes(inspect.getattr_static(o, name, None), o))
            if own:
                return own
            static = inspect.getattr_static(o, name, UNKNOWN)
            return DUNNO if static is UNKNOWN else self.wrap(static)
        if type(o) in self.tables.models:
            return self.member(Inst(type(o)), name)
        try:
            held = object.__getattribute__(o, "__dict__")
        except AttributeError:
            held = {}
        if isinstance(held, dict) and held.get(name) is not None:
            return self.wrap(held[name])
        return self._instance_member(Inst(type(o), exact=True), name)

    def _instance_member(self, v: Inst, name: str) -> Value:
        if not self.is_app(v.cls):
            static = inspect.getattr_static(v.cls, name, UNKNOWN)
            if type(static) is property:
                fns = functions_of(static)
                return self.library_returns(fns[-1]) if fns else DUNNO
            return DUNNO if static is UNKNOWN else self.wrap(static)
        found: set[Any] = set(self.methods(v, name))
        for c in self.lineage(v):
            static = inspect.getattr_static(c, name, None)
            if type(static) in (property, functools.cached_property):
                found |= union(self.returns(f) for f in self.nodes(static, c)[:1])
            elif static is not None and not functions_of(static):
                if not inspect.ismemberdescriptor(static):
                    found.add(Obj(static))
        return frozenset(found) | self._assigned(v, name) or DUNNO

    def _assigned(self, v: Inst, name: str) -> Value:
        """An instance attribute: its class annotation, else ``self.name = ...``."""

        def rule() -> Value:
            bases = [
                (c, b)
                for c in self.lineage(v)
                for b in reversed(c.__mro__)
                if self.is_app(b)
            ]
            found = union(
                self.annotation(
                    b.__dict__.get("__annotations__", {}).get(name),
                    None,
                    sys.modules.get(b.__module__),
                )
                for _, b in bases
            )
            if found - DUNNO and not _is_vague(found):
                return found
            return found | union(self._set_on_self(c, b, name) for c, b in bases)

        return self.once(self._attrs, (v, name), rule)

    def _set_on_self(self, on: type, cls: type, name: str) -> Value:
        found = NONE
        for member in list(cls.__dict__.values()):
            for f in self.nodes(member, on)[-1:]:
                reader = self.reader(f) if name in f.fn.__code__.co_names else None
                if reader is None:
                    continue
                for item in own_statements(reader.node):
                    if isinstance(item, ast.Assign):
                        targets, hint = item.targets, None
                    elif isinstance(item, ast.AnnAssign):
                        targets, hint = [item.target], item.annotation
                    else:
                        continue
                    if not any(_is_self(t, name) for t in targets):
                        continue
                    hinted = reader.hint(hint) - DUNNO if hint is not None else NONE
                    found |= hinted
                    if item.value is not None and (not hinted or _is_vague(hinted)):
                        found |= reader.expr(item.value, reader.root)
        return found

    # -- types ------------------------------------------------------------------- #

    def annotation(
        self,
        hint: Any,
        fn: types.FunctionType | None,
        module: types.ModuleType | None = None,
        depth: int = 0,
    ) -> Value:
        """The values an annotation allows. UNKNOWN when it does not say."""
        if hint is None or hint is types.NoneType:
            return NONE
        if depth > 12:
            return DUNNO
        if isinstance(hint, typing.ForwardRef):
            hint = hint.__forward_arg__
        if isinstance(hint, str):
            space = fn.__globals__ if fn is not None else vars(module or typing)
            extra: dict[str, Any] = {}
            if fn is not None:
                extra |= self.source.typing_only(fn)
                extra |= {p.__name__: p for p in fn.__type_params__}
            try:
                hint = eval(hint, dict(space), extra)  # noqa: S307 -- our own source
            except Exception:  # noqa: BLE001 -- a name only a type checker knows
                return DUNNO
            return self.annotation(hint, fn, module, depth + 1)
        if isinstance(hint, typing.TypeAliasType):
            return self.annotation(hint.__value__, fn, module, depth + 1)
        origin, args = typing.get_origin(hint), typing.get_args(hint)

        def inner(items: Iterable[Any]) -> Value:
            return union(self.annotation(a, fn, module, depth + 1) for a in items)

        if origin is None:
            plain = isinstance(hint, type) and hint not in (object, Any)
            return self._instances(hint) if plain else DUNNO
        if origin is typing.Annotated:
            return inner(args[:1])
        if origin in (typing.Union, types.UnionType):
            return inner(args)
        if origin is typing.Literal:
            return frozenset({Inst(str)})
        if origin is type:
            bounds = [getattr(a, "__bound__", None) or a for a in args]
            return frozenset(Obj(a) for a in bounds if isinstance(a, type)) or DUNNO
        callable_type: Any = collections.abc.Callable
        if not isinstance(origin, type) or origin is callable_type:
            return DUNNO
        if issubclass(origin, collections.abc.Awaitable):
            return inner(args[-1:])
        iterates = (collections.abc.Iterable, collections.abc.AsyncIterable)
        known = ("builtins", "collections", "collections.abc", "contextlib")
        if origin.__module__ in known and (
            issubclass(origin, iterates) or origin.__module__ == "contextlib"
        ):
            generates = (collections.abc.Generator, collections.abc.AsyncGenerator)
            if issubclass(origin, generates) or origin.__module__ == "contextlib":
                args = args[:1]
            return contain(inner(a for a in args if a is not Ellipsis))
        return self._instances(origin)

    def _instances(self, cls: type) -> Value:
        if cls in self.tables.models:
            return frozenset({Rows(frozenset({cls}))})
        if cls.__dict__.get("_is_protocol"):
            classes = self.implementers(cls)
            return frozenset(Inst(c, exact=len(classes) > 1) for c in classes) or DUNNO
        return frozenset({Inst(cls)})

    def implementers(self, protocol: type) -> list[type]:
        """The app classes that have every member of an app protocol."""
        if not self.is_app(protocol):
            return []
        wanted = [n for n in vars(protocol) if not n.startswith("_")]
        return [
            cls
            for cls in self.app_classes()
            if wanted
            and not cls.__dict__.get("_is_protocol")
            and all(inspect.getattr_static(cls, n, None) is not None for n in wanted)
        ]

    def app_classes(self) -> list[type]:
        """Every class defined in a loaded app module."""
        return [
            value
            for name, module in sorted(sys.modules.items())
            if module is not None and self.follows(name)
            for value in list(vars(module).values())
            if isinstance(value, type) and value.__dict__.get("__module__") == name
        ]

    def reads_own_row(self, fn: types.FunctionType) -> bool:
        """A method of a mapped class that only reads the row it is called on."""
        owner = self.owner(fn)
        if owner is None or owner not in self.tables.models:
            return False
        static = inspect.getattr_static(owner, fn.__name__, None)
        return not isinstance(static, classmethod | staticmethod) and (
            self.reached_tables(self.reach(self.nodes(fn)))
            <= set(self.tables.models[owner])
        )

    def parameter(self, fn: types.FunctionType, name: str) -> Value:
        """A parameter: its annotation, else what its dependency hands over."""
        hint = fn.__annotations__.get(name)
        found = self.annotation(hint, fn) - DUNNO
        if found:
            return found
        return union(map(self.provided, self._providers(fn, name, hint))) or DUNNO

    @staticmethod
    def _providers(fn: types.FunctionType, name: str, hint: Any) -> Iterator[Any]:
        from fastapi.params import Depends

        positional = fn.__code__.co_varnames[: fn.__code__.co_argcount]
        given = fn.__defaults__ or ()
        defaults = dict(
            zip(positional[len(positional) - len(given) :], given, strict=True)
        )
        defaults |= fn.__kwdefaults__ or {}
        for marker in (defaults.get(name), *typing.get_args(hint)[1:]):
            if isinstance(marker, Depends) and marker.dependency is not None:
                yield marker.dependency

    def provided(self, provider: Any) -> Value:
        """What a dependency callable hands to the handler."""
        if isinstance(provider, type):
            return self._instances(provider)
        fns = self.nodes(provider)[-1:] or self.methods(Obj(provider), "__call__")
        found = union(map(self.returns, fns))
        return union(v.items if isinstance(v, Cont) else frozenset({v}) for v in found)

    def returns(self, f: Fn) -> Value:
        """What an app function returns: its annotation, else its statements."""
        f = Fn(f.fn, f.on)
        if f not in self._returns:
            hint = f.fn.__annotations__.get("return")
            if hint is typing.Self or hint in ("Self", "typing.Self"):
                found = self._instances(f.on or object)
            else:
                found = self.annotation(hint, f.fn)
            if not found - DUNNO:
                found = self.inferred_returns(f) or found
            elif any(isinstance(v, Inst) and _is_sqlalchemy(v.cls) for v in found):
                # ``Row`` or ``Select`` does not say of which model.
                rows = self.inferred_returns(f)
                found = frozenset(v for v in rows if isinstance(v, Rows)) or found
            self._returns[f] = found
        return self._returns[f]

    def inferred_returns(self, f: Fn) -> Value:
        f = Fn(f.fn, f.on)
        reader = self.reader(f)
        if reader is None:
            return DUNNO
        return self.once(
            self._inferred, f, lambda: reader.returned(reader.node, reader.root)
        )

    def library_returns(self, fn: types.FunctionType) -> Value:
        """A library function's result, from its annotation only."""
        hint = fn.__annotations__.get("return")
        return self.annotation(hint, fn) or DUNNO

    # -- functions ----------------------------------------------------------------- #

    def owner(self, fn: types.FunctionType) -> type | None:
        """The class a method is defined in."""
        target: Any = sys.modules.get(fn.__module__)
        for part in fn.__qualname__.split(".")[:-1]:
            target = vars(target).get(part) if target is not None else None
            if not isinstance(target, type):
                return None
        return target if isinstance(target, type) else None

    def reader(self, f: Fn) -> Reader | None:
        if f not in self._readers:
            node = self.source.node(f.fn)
            self._readers[f] = None if node is None else Reader(self, f.fn, node, f.on)
        return self._readers[f]

    def facts(self, f: Fn) -> Facts:
        if f not in self._facts:
            reader = self.reader(f)
            if reader is None and not f.fn.__code__.co_filename.startswith("<"):
                raise ReachError(f"no source for {dotted(f.fn)}")
            facts = Facts() if reader is None else reader.facts()
            facts.follows = dict(sorted(facts.follows.items(), key=_node_order))
            self._facts[f] = facts
        return self._facts[f]

    def use_object(self, o: Any, facts: Facts, depth: int = 0) -> None:
        """Record what reading a live object brings into reach."""
        from sqlalchemy.sql import visitors
        from sqlalchemy.sql.elements import ClauseElement, TextClause
        from sqlalchemy.sql.schema import Table

        if isinstance(o, type):
            if o in self.tables.models:
                facts.tables.update(self.tables.models[o])
            elif self.is_app(o):
                for name in ("__new__", "__init__", "__post_init__"):
                    facts.follow(self.nodes(inspect.getattr_static(o, name, None), o))
        elif isinstance(o, str):
            facts.tables |= self.tables.in_sql(o)
        elif functions_of(o):
            facts.follow(self.nodes(o))
            if isinstance(o, functools.partial) and depth < 3:
                for argument in (*o.args, *o.keywords.values()):
                    self.use_object(argument, facts, depth + 1)
        elif isinstance(o, _LIVE_CONTAINERS):
            for member in list(o.values() if isinstance(o, dict) else o):
                if depth < 3:
                    self.use_object(member, facts, depth + 1)
        elif isinstance(o, ClauseElement):
            for part in visitors.iterate(o):
                if isinstance(part, Table):
                    facts.tables |= {part.fullname} & self.tables.owned
                elif isinstance(part, TextClause):
                    facts.tables |= self.tables.in_sql(part.text)

    def starts(self, calls: Iterable[Any]) -> list[Fn]:
        """The app functions that run when these callables are called."""
        facts = Facts()
        for call in calls:
            self.use_object(call, facts)
            facts.follow(self.methods(Obj(call), "__call__"))
        return [f for f, _ in sorted(facts.follows.items(), key=_node_order)]

    def reach(self, starts: Iterable[Fn], *, certain: bool = False) -> set[Fn]:
        """Everything followed. ``certain`` leaves out guesses between classes."""
        seen: set[Fn] = set()
        stack = list(starts)
        while stack:
            f = stack.pop()
            if f not in seen:
                seen.add(f)
                follows = self.facts(f).follows.items()
                stack.extend(g for g, maybe in follows if not (certain and maybe))
        return seen

    def starts_of(self, operation: Operation) -> list[Fn]:
        return self.starts([operation.endpoint, *dependency_calls(operation.dependant)])

    def reached_tables(self, fns: Iterable[Fn]) -> set[str]:
        return set().union(*(self.facts(f).tables for f in fns))

    # -- operations ------------------------------------------------------------------- #

    def record(self, operation: Operation) -> Record:
        calls = dependency_calls(operation.dependant)
        depended = {f for c in calls for f in functions_of(c)}
        reached = self.reach(self.starts_of(operation))
        certain = {f.fn for f in self.reach(self.starts_of(operation), certain=True)}
        checks = sorted(dotted(f) for f in certain & self.checks)
        if depended & self.structural:
            protection = "structural"
        else:
            protection = "reach-only" if checks else "none"
        facts = [self.facts(f) for f in reached]
        handler = (functions_of(operation.endpoint) or [operation.endpoint])[-1]
        return Record(
            method=operation.method,
            path=operation.path,
            handler=dotted(handler),
            source=_location(handler)
            if isinstance(handler, types.FunctionType)
            else "",
            tables=sorted(self.reached_tables(reached)),
            checks=checks,
            protection=protection,
            takes_project_id=takes_project_id(operation.dependant),
            lost_calls=sorted(set().union(*(f.lost_calls for f in facts))),
            lost_reads=sorted(set().union(*(f.lost_reads for f in facts))),
            dynamic=sorted(
                {
                    f"{dotted(f.fn)}: {what}"
                    for f in reached
                    for what in self.facts(f).dynamic
                }
            ),
            lost_imports=sorted(set().union(*(f.lost_imports for f in facts))),
            dependencies=sorted(dotted(f) for f in depended),
        )

    # -- proofs for reviewed rows ------------------------------------------------------ #

    def compares_user_column(
        self, operation: Operation, model: type, column: str
    ) -> bool:
        """Reached code outside sign-in compares the column of an owned model."""
        if not self.tables.models.get(model):
            return False

        def signs_in(call: Any) -> bool:
            return any(
                f.__module__ == m or f.__module__.startswith(m + ".")
                for f in functions_of(call)
                for m in SIGN_IN_MODULES
            )

        calls = [c for c in dependency_calls(operation.dependant) if not signs_in(c)]
        reached = self.reach(self.starts([operation.endpoint, *calls]))
        if not set(self.tables.models[model]) <= self.reached_tables(reached):
            return False
        # A generic query compares the column on the bound of its ``type[T]``.
        named = {model, *filter(self._is_base, model.__mro__)}
        return any(
            found == column and on in named
            for f in reached
            for on, found in self.facts(f).compared
        )

    def handler_compares_owner(self, operation: Operation) -> bool:
        """The handler's own body compares ``.owner_id`` with ``==`` or ``!=``."""
        for fn in functions_of(operation.endpoint):
            for item in ast.walk(self.source.node(fn)):
                if not isinstance(item, ast.Compare):
                    continue
                sides = [item.left, *item.comparators]
                for i, op in enumerate(item.ops):
                    pair = sides[i : i + 2]
                    if (
                        isinstance(op, ast.Eq | ast.NotEq)
                        and not any(isinstance(s, ast.Constant) for s in pair)
                        and any(
                            isinstance(s, ast.Attribute) and s.attr == "owner_id"
                            for s in pair
                        )
                    ):
                        return True
        return False

    def reaches(self, operation: Operation, check: Any) -> bool:
        """The operation can reach this function, matched by identity."""
        reached = self.reach(self.starts_of(operation), certain=True)
        return bool(set(functions_of(check)[-1:]) & {f.fn for f in reached})

    # -- rules --------------------------------------------------------------------------- #

    def app_functions(
        self,
    ) -> tuple[set[types.FunctionType], dict[str, set[types.FunctionType]]]:
        """Every function of the loaded app modules, and the methods by name."""
        functions: set[types.FunctionType] = set()
        methods: dict[str, set[types.FunctionType]] = collections.defaultdict(set)
        for name, module in list(sys.modules.items()):
            if module is None or not self.follows(name):
                continue
            for value in list(vars(module).values()):
                if not isinstance(value, type):
                    functions.update(f for f in functions_of(value) if self.is_app(f))
                elif value.__dict__.get("__module__") == name:
                    for key, member in list(vars(value).items()):
                        own = {f for f in functions_of(member) if self.is_app(f)}
                        functions |= own
                        if own and not key.startswith("__"):
                            methods[key] |= own
        return functions, methods

    def schema_fields(self) -> frozenset[str]:
        """The field names of the app's pydantic models."""
        import pydantic

        names: set[str] = set()
        for module_name, module in list(sys.modules.items()):
            if module is None or not self.follows(module_name):
                continue
            for value in list(vars(module).values()):
                if isinstance(value, type) and issubclass(value, pydantic.BaseModel):
                    names |= set(value.__dict__.get("__pydantic_fields__") or {})
        return frozenset(names)


def framework_names() -> frozenset[str]:
    """Names too common to tie to the app, from the types app code works with."""
    import asyncio
    import datetime
    import logging

    import httpx
    import pydantic
    import redis.asyncio
    import sqlalchemy
    import starlette.requests
    import starlette.responses
    import starlette.websockets
    from sqlalchemy.engine import Result as SqlResult
    from sqlalchemy.engine import Row
    from sqlalchemy.ext.asyncio import AsyncSession

    kinds: list[type] = [v for v in vars(builtins).values() if isinstance(v, type)]
    kinds += [
        asyncio.Event,
        asyncio.Lock,
        asyncio.Queue,
        asyncio.Task,
        collections.defaultdict,
        collections.deque,
        datetime.datetime,
        datetime.timedelta,
        httpx.AsyncClient,
        httpx.Response,
        logging.Logger,
        Path,
        pydantic.BaseModel,
        re.Match,
        re.Pattern,
        redis.asyncio.Redis,
        AsyncSession,
        Row,
        SqlResult,
        sqlalchemy.Column,
        sqlalchemy.Select,
        sqlalchemy.Table,
        starlette.requests.Request,
        starlette.responses.Response,
        starlette.websockets.WebSocket,
    ]
    return frozenset(dir(builtins)).union(*(dir(kind) for kind in kinds))


def _node_order(item: tuple[Fn, bool]) -> tuple[str, str]:
    f, _ = item
    return dotted(f.fn), dotted(f.on) if f.on else ""


def _is_sqlalchemy(cls: type) -> bool:
    return cls.__module__.split(".")[0] == "sqlalchemy"


def _is_self(target: Any, name: str) -> bool:
    return (
        isinstance(target, ast.Attribute)
        and target.attr == name
        and isinstance(target.value, ast.Name)
        and target.value.id == "self"
    )


def _location(fn: types.FunctionType) -> str:
    path = Path(fn.__code__.co_filename).as_posix()
    short = path.rsplit("/site-packages/", 1)[-1].rsplit("/backend/", 1)[-1]
    return f"{short}:{fn.__code__.co_firstlineno}"


@dataclasses.dataclass
class Result:
    """A whole walk: one record per operation, and what belongs to no route."""

    records: list[Record]
    #: Rule R2: functions that touch an owned table and that no route reaches.
    unreached: dict[str, list[str]]
    #: Names R1 ignores, with the app methods each one could have been.
    removed_names: dict[str, list[str]]
    tables: Tables
    touching_functions: int
    seconds: float

    def find(self, key: str) -> list[Record]:
        return [r for r in self.records if r.key == key]

    def hits(self, rule: str) -> list[Record]:
        return [r for r in self.records if rule in r.rules]

    def counts(self) -> dict[str, int]:
        found = {"tables": self.tables.total, "owned_tables": len(self.tables.owned)}
        sockets = [r for r in self.records if r.method == "WEBSOCKET"]
        http = [r for r in self.records if r.method != "WEBSOCKET"]
        for label, rows in (("http", http), ("socket", sockets)):
            touching = [r for r in rows if r.touches]
            found[f"{label}_operations"] = len(rows)
            found[f"{label}_touching"] = len(touching)
            for kind in ("structural", "reach-only", "none"):
                found[f"{label}_{kind}"] = sum(r.protection == kind for r in touching)
        for rule in ("R1", "R3", "R4", "R5"):
            found[rule] = len(self.hits(rule))
            found[f"{rule}_touching_nothing"] = sum(
                not r.touches for r in self.hits(rule)
            )
        found["R2"] = len(self.unreached)
        found["touching_functions"] = self.touching_functions
        return found

    def as_json(self) -> dict[str, Any]:
        return {
            "counts": self.counts(),
            "seconds": round(self.seconds, 1),
            "owned_tables": sorted(self.tables.owned),
            "declared_owned": sorted(self.tables.owned - self.tables.derived),
            "operations": [dataclasses.asdict(r) for r in self.records],
            "R2": self.unreached,
            "R1_removed_names": self.removed_names,
        }


def walk_routes(walk: Walk, routes: Iterable[Any]) -> Result:
    """Record every operation and apply the rules R1 to R5."""
    began = time.monotonic()
    if walk.tables.undeclared:
        raise ReachError(
            "tables with a project_id and no foreign key to a project: "
            + ", ".join(walk.tables.undeclared)
        )
    operations = enumerate_operations(routes)
    records = [walk.record(o) for o in operations]
    functions, methods = walk.app_functions()

    lost = set().union(*(r.lost_calls + r.lost_reads for r in records))
    could_be = {
        name: sorted(
            (
                f
                for f in methods[name]
                if walk.reached_tables(walk.reach(walk.nodes(f)))
                and not walk.reads_own_row(f)
            ),
            key=dotted,
        )
        for name in sorted(lost & methods.keys())
    }
    could_be = {name: fns for name, fns in could_be.items() if fns}
    ignored = framework_names() | walk.schema_fields()
    for record, operation in zip(records, operations, strict=True):
        seen = {f.fn for f in walk.reach(walk.starts_of(operation))}
        r1 = [
            n
            for n in sorted({*record.lost_calls, *record.lost_reads})
            if n not in ignored and set(could_be.get(n, ())) - seen
        ]
        if r1:
            record.rules["R1"] = r1
        if record.takes_project_id and not record.touches:
            record.rules["R3"] = ["project_id"]
        if record.dynamic or record.lost_imports:
            record.rules["R4"] = record.dynamic + record.lost_imports
        if record.method == "WEBSOCKET" and record.protection == "none":
            record.rules["R5"] = ["no check"]

    reached = {f for o in operations for f in walk.reach(walk.starts_of(o))}
    touching: dict[types.FunctionType, set[str]] = {}
    for fn in sorted(functions, key=dotted):
        tables = walk.reached_tables(walk.nodes(fn))
        if tables and not walk.reads_own_row(fn):
            touching[fn] = tables
    return Result(
        records=sorted(records, key=lambda r: (r.path, r.method, r.handler)),
        unreached={
            dotted(fn): sorted(tables)
            for fn, tables in touching.items()
            if fn not in {f.fn for f in reached}
        },
        removed_names={
            n: [dotted(f) for f in fns] for n, fns in could_be.items() if n in ignored
        },
        tables=walk.tables,
        touching_functions=len(touching),
        seconds=time.monotonic() - began,
    )


def app_walk(absent: list[str] | None = None) -> Walk:
    """A walk of the imported app with the registries above.

    A registered check that the app does not have is an error. An older checkout
    can lack one: given a list, the walk does without it and adds its name there.
    """
    from app.db.base import Base

    def resolved(paths: Iterable[str]) -> Iterator[types.FunctionType]:
        for path in paths:
            try:
                yield resolve_dotted(path)
            except ReachError:
                if absent is None:
                    raise
                absent.append(path)

    return Walk(
        base=Base,
        checks=resolved(PROJECT_CHECKS),
        structural=resolved(STRUCTURAL_CHECKS),
    )


# --------------------------------------------------------------------------- #
# Command line
# --------------------------------------------------------------------------- #


def _refuse(message: str) -> int:
    print(message, file=sys.stderr)
    return 2


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m tests._project_reach")
    parser.add_argument("--backend", required=True, type=Path)
    parser.add_argument("--route", help='one operation, as "METHOD /path"')
    parser.add_argument("--json", type=Path, help="write every record to this file")
    parser.add_argument(
        "--composed", action="store_true", help="keep the cloud-control routes"
    )
    args = parser.parse_args(argv)
    backend = args.backend.resolve()
    if not (backend / "app" / "main.py").is_file():
        return _refuse(f"{backend} has no app/main.py")
    if "app" in sys.modules:
        return _refuse("app is already imported, so --backend cannot choose it")
    # ``app`` is a namespace package: another checkout on the path would be merged in.
    others = [p for p in sys.path if (Path(p or ".") / "app" / "main.py").is_file()]
    sys.path[:] = [str(backend), *(p for p in sys.path if p not in others)]
    ensure_offline_env()
    if args.composed:
        os.environ.pop("QONTINUI_DISABLE_CLOUD_EXTENSIONS", None)
    else:
        os.environ["QONTINUI_DISABLE_CLOUD_EXTENSIONS"] = "1"

    import app as package

    print("app.__path__:", *package.__path__)
    if {Path(p).resolve() for p in package.__path__} != {backend / "app"}:
        return _refuse("app was not imported from --backend")
    from app.main import app

    composed = "qontinui_cloud_control" in sys.modules
    print("variant:", "composed" if composed else "base")
    if args.composed and not composed:
        return _refuse("qontinui_cloud_control is not importable")
    absent: list[str] = []
    try:
        result = walk_routes(app_walk(absent), app.routes)
    except ReachError as error:
        return _refuse(f"cannot walk: {error}")
    if absent:
        print("checks this checkout does not have:", ", ".join(absent))
    print(f"walk: {result.seconds:.1f}s")
    if args.json:
        args.json.write_text(json.dumps(result.as_json(), indent=1), encoding="utf-8")
    if args.route:
        records = result.find(args.route.strip())
        if not records:
            return _refuse(f"no such operation: {args.route}")
        for record in records:
            print(f"{record.key}  ({record.handler}, {record.source})")
            print("  tables:", ", ".join(record.tables) or "none")
            print("  checks:", ", ".join(record.checks) or "none")
            print("  protection:", record.protection)
            print("  rules:", json.dumps(record.rules))
    else:
        records = result.records
        for name, count in result.counts().items():
            print(f"  {name}: {count}")
        print("  names R1 ignores:", ", ".join(result.removed_names) or "none")
    return int(any(r.unchecked for r in records))


if __name__ == "__main__":
    sys.exit(main())
