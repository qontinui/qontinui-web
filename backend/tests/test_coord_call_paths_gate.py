"""Tests for the coord call-path gate, ``scripts/ci/check_coord_call_paths.py``.

Plan ``2026-12-23-web-coord-call-paths-have-no-contract-with-coords-route-table``,
Phase 1. Each test writes a small ``backend/app`` tree into ``tmp_path`` and runs
the gate's own ``main`` on it, with a fixture route catalog, so no test leaves
this machine. They pin:

* every form a coord URL is built in is resolved to its ``(method, path)``;
* each way the contract can break FAILS: the ``service-mint`` prefix bug, a
  wrong verb, a literal only a coord parameter accepts, a new call, an
  unresolvable call, a base in an unknown form, a stale row, and ``refresh``
  asked to lock or excuse a pair coord does not serve;
* a scan that saw nothing, or a partial catalog, is exit 2 and never a pass.
"""

from __future__ import annotations

import http.client
import http.server
import importlib.util
import json
import shlex
import sys
import textwrap
import threading
import urllib.request
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / "scripts" / "ci" / "check_coord_call_paths.py"


def _load_gate() -> ModuleType:
    spec = importlib.util.spec_from_file_location("check_coord_call_paths", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


gate = _load_gate()

ROUTES = [
    ("GET", "/coord/things"),
    ("GET", "/coord/things/:id"),
    ("POST", "/coord/things"),
    ("PATCH", "/coord/things/:id"),
    ("PUT", "/coord/things/:id"),
    ("DELETE", "/coord/things/:id"),
    ("POST", "/coord/things/:id/enable"),
    ("POST", "/coord/things/:id/disable"),
    ("GET", "/coord/pr/:owner/:name/:n/state"),
    ("GET", "/coord/twin/:subspace/verdict"),
    ("GET", "/coord/twin/catalog"),
    ("GET", "/coord/files/*path"),
    ("GET", "/coord/auth/jwks"),
    ("GET", "/ws"),
    ("POST", "/devices/:device_id/service-mint"),
]

_IMPORTS = """
import httpx
from typing import Literal
from app.core.config import settings
"""

#: Senders in the shapes ``backend/app`` uses. A tree gets the ones it calls: a
#: sender nobody calls has an unknown path, which the gate rightly reports.
SENDERS = {
    "coord_get": '''
async def coord_get(path: str, *, params=None):
    """Docs may name https://coord.qontinui.io freely."""
    url = f"{settings.COORD_URL}{path}"
    async with httpx.AsyncClient() as client:
        return await client.get(url, params=params)
''',
    "coord_write": """
async def coord_write(method: Literal["patch", "put"], path: str):
    url = f"{settings.COORD_URL}{path}"
    async with httpx.AsyncClient() as client:
        send = client.patch if method == "patch" else client.put
        return await send(url)
""",
    "coord_pass": """
async def coord_pass(method: str, path: str):
    url = f"{settings.COORD_URL}{path}"
    is_get = method.upper() == "GET"
    async with httpx.AsyncClient() as client:
        if is_get:
            return await client.get(url)
        else:
            return await client.post(url)
""",
    "coord_request": """
async def coord_request(method: str, path: str):
    async with httpx.AsyncClient() as client:
        return await client.request(method, settings.COORD_URL + path)
""",
}

CONFIG = """
class Settings:
    COORD_URL: str = "http://localhost:9870"
    COORD_DEVICE_URL: str = ""


settings = Settings()
"""

HEADER = """
from urllib.parse import quote
import httpx
from app.core.config import settings
"""


class Tree:
    """A fixture repository and the gate run against it."""

    def __init__(self, root: Path, capsys: pytest.CaptureFixture[str]) -> None:
        self.root = root
        self.capsys = capsys
        self.lock = root / "scripts" / "ci" / "coord_call_paths.tsv"
        self.lock.parent.mkdir(parents=True)
        self.catalog = root / "catalog.json"
        self.serve(ROUTES)
        for name in ("app", "app/core"):
            self.write(f"{name}/__init__.py", "")
        self.write("app/core/config.py", CONFIG)

    def write(self, name: str, text: str) -> None:
        path = self.root / "backend" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(textwrap.dedent(text), encoding="utf-8")

    def calls(self, text: str) -> None:
        used = [name for name in SENDERS if f"{name}(" in text]
        self.write("app/senders.py", _IMPORTS + "".join(SENDERS[n] for n in used))
        imported = f"from app.senders import {', '.join(used)}\n" if used else ""
        self.write("app/calls.py", HEADER + imported + textwrap.dedent(text))

    def serve(self, routes: list[tuple[str, str]], total: int | None = None) -> None:
        doors = [{"method": m, "path": p} for m, p in routes]
        body = {
            "doors": doors,
            "total": len(doors) if total is None else total,
            "build_sha": "abc123",
        }
        self.catalog.write_text(json.dumps(body), encoding="utf-8")

    def run(self, *argv: str) -> tuple[int, str]:
        with pytest.raises(SystemExit) as stop:
            gate.main(["--root", str(self.root), *argv])
        out = self.capsys.readouterr()
        return int(stop.value.code or 0), out.out + out.err

    def refresh(self, *argv: str) -> tuple[int, str]:
        return self.run("refresh", "--catalog", str(self.catalog), *argv)

    def scan(self) -> Any:
        program = gate.Program(self.root / "backend" / "app", self.root)
        return gate.Enumerator(program).scan()

    def pairs(self) -> set[tuple[str, str]]:
        return set(self.scan().pairs)

    def lock_rows(self) -> list[list[str]]:
        lines = self.lock.read_text(encoding="utf-8").splitlines()
        return [line.split("\t") for line in lines if not line.startswith("#")]


@pytest.fixture
def tree(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> Tree:
    return Tree(tmp_path, capsys)


def keys(out: str, flag: str) -> list[str]:
    """The site keys a refusal says to declare, as a shell would pass them."""
    return [shlex.split(part)[0] for part in out.split(f"{flag} ")[1:]]


GOOD = """
async def listing():
    return await coord_get("/coord/things")
"""

PENDING = "pending\tGET\t/coord/things\t-"

SERVICE_MINT = """
async def mint(device_id: str):
    return await coord_pass("POST", f"{prefix}/devices/{{device_id}}/service-mint")
"""


def service_mint(prefix: str) -> str:
    return SERVICE_MINT.replace("{prefix}", prefix).replace(
        "{{device_id}}", "{device_id}"
    )


# --------------------------------------------------------------------------
# Resolution: each form a URL is built in
# --------------------------------------------------------------------------

FORMS = {
    "f_string_and_query": (
        """
        async def call(thing_id: str):
            return await coord_get(f"/coord/things/{quote(thing_id, safe='')}?a=1")
        """,
        {("GET", "/coord/things/{}")},
    ),
    "concatenation": (
        """
        async def call(thing_id: str):
            return await coord_get("/coord/things/" + thing_id)
        """,
        {("GET", "/coord/things/{}")},
    ),
    "format_on_a_module_constant": (
        """
        _PATH = "/coord/things/{thing_id}"

        async def call(thing_id: str):
            return await coord_get(_PATH.format(thing_id=thing_id))
        """,
        {("GET", "/coord/things/{}")},
    ),
    "imported_constant": (
        """
        from app.paths import THINGS

        async def call():
            return await coord_get(THINGS)
        """,
        {("GET", "/coord/things")},
    ),
    "conditional_and_augmented_local": (
        """
        async def call(thing_id: str | None):
            path = "/coord/things"
            if thing_id:
                path += f"/{thing_id}"
            return await coord_get(path)
        """,
        {("GET", "/coord/things"), ("GET", "/coord/things/{}")},
    ),
    "conditional_expression": (
        """
        async def call(one: bool):
            return await coord_get("/coord/things" if one else "/coord/twin/catalog")
        """,
        {("GET", "/coord/things"), ("GET", "/coord/twin/catalog")},
    ),
    "direct_client_with_a_method_literal": (
        """
        async def call(thing_id: str):
            async with httpx.AsyncClient() as client:
                await client.request(
                    "DELETE", f"{settings.COORD_URL.rstrip('/')}/coord/things/{thing_id}"
                )
        """,
        {("DELETE", "/coord/things/{}")},
    ),
    "stream_in_a_closure": (
        """
        async def call(path: str):
            url = f"{settings.COORD_URL}/coord/files/{path}"

            async def body():
                async with httpx.AsyncClient() as client:
                    async with client.stream("GET", url) as upstream:
                        yield upstream

            return body()
        """,
        {("GET", "/coord/files/{}")},
    ),
    "method_chosen_inside_the_sender": (
        """
        async def call(thing_id: str):
            await coord_pass("GET", "/coord/twin/catalog")
            await coord_pass("POST", "/coord/things")
            await coord_write("patch", f"/coord/things/{thing_id}")
            await coord_request("DELETE", f"/coord/things/{thing_id}")
        """,
        {
            ("GET", "/coord/twin/catalog"),
            ("POST", "/coord/things"),
            ("PATCH", "/coord/things/{}"),
            ("DELETE", "/coord/things/{}"),
        },
    ),
    "route_words_from_a_literal_type": (
        """
        from typing import Literal

        async def call(thing_id: str, action: Literal["enable", "disable"]):
            await coord_pass("POST", f"/coord/things/{thing_id}/{action}")
        """,
        {("POST", "/coord/things/{}/enable"), ("POST", "/coord/things/{}/disable")},
    ),
    "route_words_from_the_callers": (
        """
        async def sync(thing_id: str, action: str):
            await coord_pass("POST", f"/coord/things/{thing_id}/{action}")

        async def on(thing_id: str):
            await sync(thing_id, "enable")

        async def off(thing_id: str):
            await sync(thing_id, action="disable")
        """,
        {("POST", "/coord/things/{}/enable"), ("POST", "/coord/things/{}/disable")},
    ),
    "wrapper_of_a_wrapper": (
        """
        async def one(suffix: str):
            return await two(f"/coord{suffix}")

        async def two(path: str):
            return await coord_get(path)

        async def call():
            return await one("/things")
        """,
        {("GET", "/coord/things")},
    ),
    "instance_attribute_and_property": (
        """
        class Client:
            def __init__(self, coord_url: str) -> None:
                self._url = coord_url.rstrip("/")

            @property
            def jwks_url(self) -> str:
                return f"{self._url}/coord/auth/jwks"

            async def fetch(self):
                async with httpx.AsyncClient() as client:
                    return await client.get(self.jwks_url)

            async def _post(self, path: str):
                async with httpx.AsyncClient() as client:
                    return await client.post(f"{self._url}{path}")

            async def make(self):
                return await self._post("/coord/things")

        client = Client(coord_url=settings.COORD_URL)
        """,
        {("GET", "/coord/auth/jwks"), ("POST", "/coord/things")},
    ),
    "base_from_a_function": (
        """
        def base() -> str:
            return (settings.COORD_DEVICE_URL or settings.COORD_URL).rstrip("/")

        async def call():
            async with httpx.AsyncClient() as client:
                return await client.get(f"{base()}/coord/things")
        """,
        {("GET", "/coord/things")},
    ),
    "websocket_dial": (
        """
        from websockets.asyncio.client import connect as websockets_connect

        def ws_url(token: str) -> str:
            base = settings.COORD_URL.rstrip("/")
            if base.startswith("https://"):
                return "wss://" + base[len("https://"):] + f"/ws?token={token}"
            return "ws://" + base + f"/ws?token={token}"

        async def call(token: str):
            upstream_url = ws_url(token)
            return await websockets_connect(upstream_url, open_timeout=10)
        """,
        {("GET", "/ws")},
    ),
}


@pytest.mark.parametrize("name", FORMS)
def test_form_is_resolved_and_served(tree: Tree, name: str) -> None:
    source, expected = FORMS[name]
    tree.write("app/paths.py", 'THINGS = "/coord/things"\n')
    tree.calls(source)

    assert tree.pairs() == expected
    code, out = tree.refresh()
    assert code == 0, out
    assert {(row[1], row[2]) for row in tree.lock_rows()} == expected
    assert tree.run()[0] == 0


def test_a_sender_is_found_wherever_it_lives(tree: Tree) -> None:
    """Nothing keys on a module path or helper name (a list of names would)."""
    tree.write("app/deep/__init__.py", "")
    tree.write(
        "app/deep/zz.py", _IMPORTS + SENDERS["coord_get"].replace("coord_get", "qq")
    )
    tree.write(
        "app/calls.py",
        "from app.deep import zz\n\nasync def call():\n"
        '    return await zz.qq("/coord/things")\n',
    )

    assert tree.pairs() == {("GET", "/coord/things")}


def test_calls_that_are_not_to_coord_are_ignored(tree: Tree) -> None:
    tree.calls(
        GOOD
        + """
async def other(table: dict, key: str):
    async with httpx.AsyncClient() as client:
        await client.get(f"{settings.OTHER_URL}/coord/nothing")
    return table.get(key)
"""
    )

    assert tree.pairs() == {("GET", "/coord/things")}


# --------------------------------------------------------------------------
# Resolution: every value an expression can have, not only the first one found
# --------------------------------------------------------------------------

THINGS = ("GET", "/coord/things")
CATALOG = ("GET", "/coord/twin/catalog")

VALUES = {
    "overridden_path_method": (
        """
        class One:
            def path(self):
                return "/coord/things"

            async def go(self):
                return await coord_get(self.path())

        class Two(One):
            def path(self):
                return "/coord/twin/catalog"

        async def call():
            await One().go()
            await Two().go()
        """,
        {THINGS, CATALOG},
    ),
    "overridden_sender_method": (
        """
        class One:
            async def send(self, path):
                return None

        class Two(One):
            async def send(self, path):
                return await coord_get(path)

        async def call(one: One):
            await one.send("/coord/things")
        """,
        {THINGS},
    ),
    "super_calls_the_base_method_only": (
        """
        class One:
            def path(self):
                return "/coord/things"

        class Two(One):
            def path(self):
                return "/nowhere"

            async def go(self):
                return await coord_get(super().path())
        """,
        {THINGS},
    ),
    "global_rebinding": (
        """
        _PATH = "/coord/things"

        def switch():
            global _PATH
            _PATH = "/coord/twin/catalog"

        async def call():
            await coord_get(_PATH)
        """,
        {THINGS, CATALOG},
    ),
    "nonlocal_rebinding": (
        """
        async def call():
            path = "/coord/things"

            def switch():
                nonlocal path
                path = "/coord/twin/catalog"

            switch()
            await coord_get(path)
        """,
        {THINGS, CATALOG},
    ),
    "attribute_set_from_outside": (
        """
        class Client:
            path = "/coord/things"

            async def go(self):
                return await coord_get(self.path)

        async def call(unknown):
            client = Client()
            client.path = "/coord/twin/catalog"
            unknown.path = "/coord/auth/jwks"
            await client.go()
        """,
        {THINGS, CATALOG, ("GET", "/coord/auth/jwks")},
    ),
    "base_on_an_untyped_receiver": (
        """
        class Client:
            def __init__(self):
                self.base = settings.COORD_URL

            @property
            def catalog(self):
                return f"{self.base}/coord/twin/catalog"

            def jwks(self):
                return f"{self.base}/coord/auth/jwks"

        async def call(svc):
            async with httpx.AsyncClient() as client:
                await client.get(f"{svc.base}/coord/things")
                await client.get(svc.catalog)
                await client.get(svc.jwks())
        """,
        {THINGS, CATALOG, ("GET", "/coord/auth/jwks")},
    ),
    "unconditional_augmented_assignment": (
        """
        async def call():
            path = "/coord"
            path += "/things"
            await coord_get(path)
        """,
        {THINGS},
    ),
    "field_with_literal_type": (
        """
        from typing import Literal
        from pydantic import BaseModel

        class Body(BaseModel):
            action: Literal["enable", "disable"] = "enable"

        async def call(body: Body):
            await coord_pass("POST", f"/coord/things/7/{body.action}")
        """,
        {("POST", "/coord/things/7/enable"), ("POST", "/coord/things/7/disable")},
    ),
    "collections_written_in_the_source": (
        """
        TABLE = {"a": "/coord/things", "b": "/coord/twin/catalog"}
        PAIRS = [("x", "/coord/auth/jwks")]

        async def call(key):
            await coord_get(TABLE[key])
            for _, path in PAIRS:
                await coord_get(path)
            for path in TABLE.values():
                await coord_get(path)
        """,
        {THINGS, CATALOG, ("GET", "/coord/auth/jwks")},
    ),
    "one_entry_of_a_table": (
        """
        TABLE = {"a": "/coord/things", "b": "/nowhere"}

        async def call():
            await coord_get(TABLE["a"])
        """,
        {THINGS},
    ),
    "urljoin": (
        """
        from urllib.parse import urljoin

        async def call():
            async with httpx.AsyncClient() as client:
                await client.get(urljoin(settings.COORD_URL, "/coord/things"))
        """,
        {THINGS},
    ),
    "empty_fallback_of_a_placeholder": (
        """
        async def call(thing_id: str | None):
            await coord_pass("POST", f"/coord/things/{thing_id or ''}/enable")
        """,
        {("POST", "/coord/things/{}/enable")},
    ),
    "verb_named_sender_on_an_untyped_receiver": (
        """
        class Client:
            async def get(self, path):
                return await coord_get(path)

        async def call(svc, table):
            table.get("key")
            return await svc.get("/coord/things")
        """,
        {THINGS},
    ),
    "none_selects_the_other_branch": (
        """
        async def send(path, kind=None):
            async with httpx.AsyncClient() as client:
                if kind == "write":
                    return await client.post(f"{settings.COORD_URL}{path}")
                return await client.get(f"{settings.COORD_URL}{path}")

        async def call():
            await send("/coord/things")
            await send("/coord/things", "write")
            await send("/coord/twin/catalog", kind=None)
        """,
        {THINGS, ("POST", "/coord/things"), CATALOG},
    ),
    "none_test_selects_the_branch": (
        """
        async def send(path, body=None):
            async with httpx.AsyncClient() as client:
                if body is None:
                    return await client.get(settings.COORD_URL + path)
                if body is not None:
                    return await client.post(settings.COORD_URL + path)

        async def call():
            await send("/coord/things")
            await send("/coord/things/7/enable", "x")
        """,
        {THINGS, ("POST", "/coord/things/7/enable")},
    ),
    "none_or_a_default": (
        """
        async def send(path, method=None):
            async with httpx.AsyncClient() as client:
                await client.request(method or "GET", settings.COORD_URL + path)

        async def call():
            await send("/coord/things")
            await send("/coord/things/7", "PUT")
        """,
        {THINGS, ("PUT", "/coord/things/7")},
    ),
    "none_is_not_joined_into_text": (
        """
        async def call(on):
            word = None
            if on:
                word = "" or "enable"
            await coord_pass("POST", f"/coord/things/7/{word}")
        """,
        {("POST", "/coord/things/7/enable")},
    ),
    "none_ruled_out_by_guards": (
        """
        def action(on):
            if on == 1:
                return None
            return "enable"

        async def early(on):
            what = action(on)
            if what is None:
                return
            await coord_pass("POST", f"/coord/things/7/{what}")

        async def nested(on):
            path = "/coord/things" if on else None
            if path is not None and on:
                await coord_get(path)
            other = "/coord/twin/catalog" if on else None
            if not other:
                return
            await coord_get(other)
        """,
        {("POST", "/coord/things/7/enable"), THINGS, CATALOG},
    ),
    "protocol_receiver": (
        """
        from typing import Protocol

        class Reader(Protocol):
            async def get(self, path: str): ...

        class Client:
            async def get(self, path: str):
                return await coord_get(path)

        class Job:
            def __init__(self, client: Reader) -> None:
                self._client = client

            async def run(self):
                await self._client.get("/coord/things")

        async def call():
            await Client().get("/coord/twin/catalog")
        """,
        {THINGS, CATALOG},
    ),
    "receiver_of_two_classes": (
        """
        class Fake:
            async def fetch(self, path):
                return None

        class Http:
            async def fetch(self, path):
                return await coord_get(path)

        async def annotated(svc: Fake | Http):
            await svc.fetch("/coord/things")

        async def assigned(fake):
            if fake:
                svc = Fake()
            else:
                svc = Http()
            await svc.fetch("/coord/auth/jwks")

        async def call():
            await Http().fetch("/coord/twin/catalog")
        """,
        {THINGS, CATALOG, ("GET", "/coord/auth/jwks")},
    ),
    "super_call_is_not_a_call_of_the_override": (
        """
        class One:
            async def fetch(self, path):
                return await coord_get(path)

        class Two(One):
            async def fetch(self, path):
                return await super().fetch("/coord" + path)

        async def call():
            await Two().fetch("/things")
        """,
        {THINGS},
    ),
    "decorated_sender_is_not_a_route": (
        """
        @tenacity.retry(stop=3)
        async def send(path):
            await coord_get(path)

        async def call():
            await send("/coord/things")
        """,
        {THINGS},
    ),
    "negated_conditions": (
        """
        async def send(path, kind):
            async with httpx.AsyncClient() as client:
                if kind != "read":
                    await client.post(settings.COORD_URL + path)
                if kind not in ("write", "both"):
                    await client.get(settings.COORD_URL + path)

        async def call():
            await send("/coord/things", "read")
            await send("/coord/things/7/enable", "write")
        """,
        {THINGS, ("POST", "/coord/things/7/enable")},
    ),
    "binding_later_in_a_loop": (
        """
        async def call(rounds):
            path = "/coord/things"
            for _ in rounds:
                await coord_get(path)
                path = "/coord/twin/catalog"
        """,
        {THINGS, CATALOG},
    ),
    "comprehension_variable_hides_an_outer_one": (
        """
        async def call():
            path = "/nowhere"
            return [await coord_get(path) for path in ("/coord/things",)]
        """,
        {THINGS},
    ),
    "verb_chosen_by_whether_there_is_a_body": (
        """
        async def by_none(path, body=None):
            async with httpx.AsyncClient() as client:
                if body is None:
                    return await client.get(settings.COORD_URL + path)
                return await client.post(settings.COORD_URL + path, json=body)

        async def by_truth(path, body=None):
            async with httpx.AsyncClient() as client:
                if body:
                    return await client.post(settings.COORD_URL + path, json=body)
                return await client.get(settings.COORD_URL + path)

        async def call(x):
            body = {"k": x}
            await by_none("/coord/things/7/enable", body)
            await by_truth("/coord/things/7/disable", ["k"])
            await by_truth("/coord/things")
        """,
        {
            ("POST", "/coord/things/7/enable"),
            ("POST", "/coord/things/7/disable"),
            THINGS,
        },
    ),
    "false_flag_is_not_taken": (
        """
        async def send(path, write=False):
            async with httpx.AsyncClient() as client:
                if write:
                    return await client.post(settings.COORD_URL + path)
                return await client.get(settings.COORD_URL + path)

        async def call():
            await send("/coord/things")
            await send("/coord/things/7/enable", write=True)
        """,
        {THINGS, ("POST", "/coord/things/7/enable")},
    ),
    "empty_dict_may_be_filled": (
        """
        async def send(path, body):
            async with httpx.AsyncClient() as client:
                if body:
                    return await client.post(settings.COORD_URL + path)
                return await client.get(settings.COORD_URL + path)

        async def call(x):
            body = {}
            body["k"] = x
            await send("/coord/things", body)
        """,
        {THINGS, ("POST", "/coord/things")},
    ),
    "values_set_together_in_one_branch": (
        """
        async def call(on):
            if on:
                method = "POST"
                path = "/coord/things"
            else:
                method = "DELETE"
                path = "/coord/things/7"
            await coord_request(method, path)
        """,
        {("POST", "/coord/things"), ("DELETE", "/coord/things/7")},
    ),
    "values_replaced_together_in_one_branch": (
        """
        async def call(on):
            method = "POST"
            path = "/coord/things"
            if on:
                method = "DELETE"
                path = "/coord/things/7"
            await coord_request(method, path)
        """,
        {("POST", "/coord/things"), ("DELETE", "/coord/things/7")},
    ),
    "values_set_together_in_one_case": (
        """
        async def call(kind):
            match kind:
                case 1:
                    method = "POST"
                    path = "/coord/things"
                case _:
                    method = "DELETE"
                    path = "/coord/things/7"
            await coord_request(method, path)
        """,
        {("POST", "/coord/things"), ("DELETE", "/coord/things/7")},
    ),
    "branches_of_different_rounds_do_mix": (
        """
        async def call(rounds):
            method = "POST"
            path = "/coord/things"
            for on in rounds:
                if on:
                    method = "PUT"
                else:
                    path = "/coord/things/7"
            await coord_request(method, path)
        """,
        {
            ("POST", "/coord/things"),
            ("PUT", "/coord/things"),
            ("POST", "/coord/things/7"),
            ("PUT", "/coord/things/7"),
        },
    ),
    "branches_of_two_calls_of_a_helper_do_mix": (
        """
        def pick(on, first, second):
            if on:
                out = first
            else:
                out = second
            return out

        async def call(a, b):
            await coord_request(
                pick(a, "GET", "POST"), pick(b, "/coord/things", "/coord/things/7")
            )
        """,
        {
            ("GET", "/coord/things"),
            ("POST", "/coord/things"),
            ("GET", "/coord/things/7"),
            ("POST", "/coord/things/7"),
        },
    ),
    "verb_bound_in_a_branch": (
        """
        async def send(method, path):
            async with httpx.AsyncClient() as client:
                if method == "GET":
                    send = client.get
                elif method == "PUT":
                    send = client.put
                else:
                    send = client.post
                return await send(settings.COORD_URL + path)

        async def call():
            await send("GET", "/coord/things")
            await send("PUT", "/coord/things/7")
            await send("POST", "/coord/things/7/enable")
        """,
        {THINGS, ("PUT", "/coord/things/7"), ("POST", "/coord/things/7/enable")},
    ),
    "verb_replaced_in_a_branch": (
        """
        async def send(path, body=None):
            async with httpx.AsyncClient() as client:
                send = client.get
                if body is not None:
                    send = client.post
                return await send(settings.COORD_URL + path)

        async def call():
            await send("/coord/things")
            await send("/coord/things/7/enable", "x")
        """,
        {THINGS, ("POST", "/coord/things/7/enable")},
    ),
    "match_on_the_method": (
        """
        async def send(method, path):
            async with httpx.AsyncClient() as client:
                match method:
                    case "GET" | "HEAD":
                        return await client.get(settings.COORD_URL + path)
                    case "PUT":
                        return await client.put(settings.COORD_URL + path)
                    case _:
                        return await client.post(settings.COORD_URL + path)

        async def call():
            await send("GET", "/coord/things")
            await send("PUT", "/coord/things/7")
            await send("POST", "/coord/things/7/enable")
        """,
        {THINGS, ("PUT", "/coord/things/7"), ("POST", "/coord/things/7/enable")},
    ),
    "guarded_case_may_be_passed_over": (
        """
        async def send(method, path, on):
            async with httpx.AsyncClient() as client:
                match method:
                    case "GET" if on:
                        return await client.get(settings.COORD_URL + path)
                    case _:
                        return await client.post(settings.COORD_URL + path)

        async def call(on):
            await send("GET", "/coord/things", on)
        """,
        {THINGS, ("POST", "/coord/things")},
    ),
    "urls_looped_out_of_a_dict": (
        """
        URLS = {"a": f"{settings.COORD_URL}/coord/things"}

        async def post_it(client, url):
            return await client.post(url)

        async def put_it(client, url):
            return await client.put(url)

        async def call(client):
            for _, url in URLS.items():
                await client.get(url)
                await post_it(client, url)

        async def call_sorted(client):
            for url in sorted([f"{settings.COORD_URL}/coord/things/7"]):
                await client.get(url)
                await put_it(client, url)
        """,
        {
            THINGS,
            ("POST", "/coord/things"),
            ("GET", "/coord/things/7"),
            ("PUT", "/coord/things/7"),
        },
    ),
    "constructed_through_cls_and_type_self": (
        """
        class Reader:
            def __init__(self, path):
                self.path = path

            @classmethod
            def other(cls):
                return cls("/coord/twin/catalog")

            def again(self):
                return type(self)("/coord/auth/jwks")

            async def go(self):
                await coord_get(self.path)

        async def call():
            await Reader("/coord/things").go()
        """,
        {THINGS, CATALOG, ("GET", "/coord/auth/jwks")},
    ),
    "urljoin_strips_only_the_ends": (
        """
        from urllib.parse import urljoin

        async def send(path):
            async with httpx.AsyncClient() as client:
                await client.get(urljoin(settings.COORD_URL, f"/coord{path}"))

        async def call():
            await send("/things")
        """,
        {THINGS},
    ),
    "caller_with_unpacked_keywords": (
        """
        class Client:
            async def fetch(self, path, *, timeout=3):
                return await coord_get(path)

        async def call(svc, options):
            await svc.fetch("/coord/things", **options)
        """,
        {THINGS},
    ),
    "sender_with_extra_keywords": (
        """
        class Client:
            async def fetch(self, path, **extra):
                return await coord_get(path)

        async def call(svc):
            await svc.fetch("/coord/things", timeout=3)
        """,
        {THINGS},
    ),
    "literal_or_none_parameter": (
        """
        from typing import Annotated, Literal, Optional

        Kind = Literal["7"] | None

        @router.get("/a")
        async def a(kind: Literal["7"] | None = None):
            await coord_get("/coord/things" if kind is None else f"/coord/things/{kind}")

        @router.get("/b")
        async def b(kind: Optional[Literal["enable"]] = None):
            await coord_get(f"/coord/{kind or 'things'}")

        @router.get("/c")
        async def c(kind: Annotated[Kind, Query()] = None):
            path = "/coord/twin/catalog"
            if kind:
                path = "/coord/auth/jwks"
            await coord_get(path)

        @router.get("/d")
        async def d(kind: Annotated[Literal["d"], Query()]):
            await coord_get(f"/coord/things/{kind}")
        """,
        {
            THINGS,
            ("GET", "/coord/things/7"),
            ("GET", "/coord/things/d"),
            ("GET", "/coord/enable"),
            CATALOG,
            ("GET", "/coord/auth/jwks"),
        },
    ),
    "literal_or_any_text_parameter": (
        """
        from typing import Literal

        @router.get("/a")
        async def a(kind: Literal["7"] | str):
            await coord_get(f"/coord/things/{kind}")
        """,
        {("GET", "/coord/things/{}")},
    ),
    "literal_or_none_field": (
        """
        from typing import Literal

        class Ask(BaseModel):
            kind: Literal["7"] | None

        @router.post("/a")
        async def a(ask: Ask):
            await coord_get("/coord/things" if ask.kind is None else "/coord/things/7")
        """,
        {THINGS, ("GET", "/coord/things/7")},
    ),
    "one_name_imported_from_two_modules": (
        """
        async def one():
            from app.senders import coord_get as fetch
            await fetch("/coord/things")

        async def two():
            from app.other import fetch
            await fetch("/coord/things/7")

        async def three():
            from app.senders import coord_request as fetch
            await fetch("POST", "/coord/things")

        async def direct():
            await coord_get("/coord/twin/catalog")
            await coord_request("POST", "/coord/things/7/enable")
        """,
        {
            THINGS,
            ("POST", "/coord/things"),
            CATALOG,
            ("POST", "/coord/things/7/enable"),
        },
    ),
    "local_import_hides_a_function": (
        """
        async def fetch(path):
            return path

        async def call():
            from app.senders import coord_get as fetch
            await fetch("/coord/things")
            await coord_get("/coord/twin/catalog")
        """,
        {THINGS, CATALOG},
    ),
    "subclass_changes_a_path": (
        """
        class One:
            PATH = "/coord/things"

            async def go(self):
                await coord_get(self.PATH)

        class Two(One):
            PATH = "/coord/things/7"
        """,
        {THINGS, ("GET", "/coord/things/7")},
    ),
    "query_grown_twice_in_a_loop": (
        """
        async def call(keys):
            url = "/coord/things?"
            for i, key in enumerate(keys):
                if i:
                    url += "&"
                url += f"k={key}"
            await coord_get(url)
        """,
        {THINGS},
    ),
    "guarded_case_before_the_same_pattern": (
        """
        async def caller(on):
            await call("x", on)

        async def call(kind, on):
            method = "GET"
            path = "/coord/things"
            match kind:
                case "x" if on:
                    method = "POST"
                case "x":
                    path = "/coord/things/7"
            await coord_request(method, path)
        """,
        {THINGS, ("POST", "/coord/things"), ("GET", "/coord/things/7")},
    ),
    "subclass_of_a_generic_base": (
        """
        from typing import Generic, TypeVar

        T = TypeVar("T")

        class Store(Generic[T]):
            door = "/coord/things"

            async def list(self):
                return await coord_get(self.door)

        class Costs(Store[int]):
            door = "/coord/things/7"
        """,
        {THINGS, ("GET", "/coord/things/7")},
    ),
    "receiver_that_may_be_another_class": (
        """
        class Reader:
            async def fetch(self, path):
                return await coord_get(path)

        class Writer:
            async def fetch(self, path):
                return await coord_request("POST", path)

        class Holder:
            def __init__(self, client=None):
                self.client = client
                if client is None:
                    self.client = Reader()

            async def go(self):
                await self.client.fetch("/coord/things/7")

        async def run(client=None):
            if client is None:
                client = Reader()
            await client.fetch("/coord/things")

        async def main():
            await run(Writer())
            await Writer().fetch("/coord/things/7/enable")
        """,
        {
            THINGS,
            ("POST", "/coord/things"),
            ("GET", "/coord/things/7"),
            ("POST", "/coord/things/7"),
            ("POST", "/coord/things/7/enable"),
        },
    ),
    "required_field_of_route_words": (
        """
        from typing import Literal

        class Body(BaseModel):
            action: Literal["enable", "disable"]

        @router.post("/a")
        async def a(i, body: Body):
            await coord_get(f"/coord/things/{i}/{body.action}")
        """,
        {("GET", "/coord/things/{}/enable"), ("GET", "/coord/things/{}/disable")},
    ),
    "import_that_may_fail": (
        """
        try:
            from app.senders import coord_get as fetch
        except ImportError:
            fetch = None

        async def call():
            await fetch("/coord/things")
            await coord_get("/coord/twin/catalog")
        """,
        {THINGS, CATALOG},
    ),
    "relative_import": (
        """
        from .senders import coord_get as fetch

        async def call():
            await fetch("/coord/things")
            await coord_get("/coord/twin/catalog")
        """,
        {THINGS, CATALOG},
    ),
    "enum_that_prints_its_class": (
        """
        from enum import Enum

        class Action(str, Enum):
            enable = "enable"

        @router.post("/a")
        async def a(action: Action):
            await coord_get(f"/coord/things/{action}")
        """,
        {("GET", "/coord/things/{}")},
    ),
    "base_and_verb_by_getattr": (
        """
        async def send(verb, path):
            async with httpx.AsyncClient() as client:
                await getattr(client, verb)(getattr(settings, "COORD_URL") + path)

        async def call():
            await send("post", "/coord/things")
        """,
        {("POST", "/coord/things")},
    ),
    "test_against_a_partly_unknown_list": (
        """
        READS = ("GET", compute())

        async def send(method, path):
            async with httpx.AsyncClient() as client:
                if method in READS:
                    return await client.get(settings.COORD_URL + path)
                return await client.post(settings.COORD_URL + path)

        async def call():
            await send("HEAD", "/coord/things")
        """,
        {THINGS, ("POST", "/coord/things")},
    ),
    "table_without_the_key": (
        """
        SPECIAL = {"dev": "/coord/things"}

        async def fetch(kind, i):
            path = SPECIAL.get(kind)
            async with httpx.AsyncClient() as client:
                if path is None:
                    return await client.get(f"{settings.COORD_URL}/coord/things/{i}")
                return await client.get(settings.COORD_URL + path)
        """,
        {THINGS, ("GET", "/coord/things/{}")},
    ),
    "none_tested_again_after_a_new_value": (
        """
        def clean(b):
            if not ok(b):
                return None
            return "/coord/things"

        async def fetch(path, i):
            if path is None:
                raise ValueError
            path = clean(path)
            async with httpx.AsyncClient() as client:
                if path is None:
                    return await client.get(f"{settings.COORD_URL}/coord/things/{i}")
                return await client.get(settings.COORD_URL + path)
        """,
        {THINGS, ("GET", "/coord/things/{}")},
    ),
    "guard_around_a_sender_hides_no_call": (
        """
        SPECIAL = {"dev": "/coord/things"}

        async def fetch(kind, i):
            path = SPECIAL.get(kind)
            if path is None:
                return await coord_get(f"/coord/things/{i}")
            return await coord_get(path)
        """,
        {THINGS, ("GET", "/coord/things/{}")},
    ),
    "test_against_a_list_with_a_choice": (
        """
        async def fetch(kind, on):
            other = "a" if on else "b"
            async with httpx.AsyncClient() as client:
                if kind in (other,):
                    return None
                return await client.get(settings.COORD_URL + "/coord/things")

        async def call(on):
            await fetch("a", on)
        """,
        {THINGS},
    ),
    "none_ruled_out_in_each_way": (
        """
        P = {"a": "/coord/things"}

        async def walrus(k):
            if path := P.get(k):
                await coord_get(path)

        async def walrus_is_not(k):
            if (path := P.get(k)) is not None:
                await coord_get(path)

        async def asserted(k):
            path = P.get(k)
            assert path is not None
            await coord_get(path)

        async def replaced(k):
            path = P.get(k)
            if path is None:
                path = "/coord/twin/catalog"
            await coord_get(path)

        async def added_to_later(k, on):
            path = P.get(k)
            if path is None:
                raise ValueError
            if on:
                path += "/7"
            await coord_get(path)
        """,
        {THINGS, CATALOG, ("GET", "/coord/things/7")},
    ),
    "none_from_a_walrus_after_the_test": (
        """
        P = {"a": "/coord/things"}

        async def call(k, i):
            path = "/coord/things"
            async with httpx.AsyncClient() as client:
                if path is not None and seen(path := P.get(k)):
                    if path is None:
                        return await client.get(f"{settings.COORD_URL}/coord/things/{i}")
        """,
        {("GET", "/coord/things/{}")},
    ),
    "test_against_a_member_of_an_empty_list": (
        """
        MORE: tuple[str, ...] = ()

        async def call(kind):
            async with httpx.AsyncClient() as client:
                for extra in MORE:
                    if kind in (extra, "all"):
                        await client.get(settings.COORD_URL + "/coord/things")
        """,
        {THINGS},
    ),
    "table_with_the_key": (
        """
        PATHS = {"a": "/coord/things", "b": "/coord/things/7"}

        async def call():
            await coord_get(PATHS.get("a"))
        """,
        {THINGS},
    ),
    "function_that_runs_off_its_end": (
        """
        def path(on):
            if on:
                return "/coord/things"

        async def call(on, i):
            found = path(on)
            async with httpx.AsyncClient() as client:
                if not found:
                    return await client.get(f"{settings.COORD_URL}/coord/things/{i}")
                return await client.get(settings.COORD_URL + found)
        """,
        {THINGS, ("GET", "/coord/things/{}")},
    ),
    "function_with_a_bare_return": (
        """
        def path(on):
            if on:
                return
            return "/coord/things"

        async def call(on, i):
            found = path(on)
            async with httpx.AsyncClient() as client:
                if not found:
                    return await client.get(f"{settings.COORD_URL}/coord/things/{i}")
                return await client.get(settings.COORD_URL + found)
        """,
        {THINGS, ("GET", "/coord/things/{}")},
    ),
    "function_with_an_except_that_runs_on": (
        """
        def path(on):
            try:
                return "/coord/things"
            except ValueError:
                log()

        async def call(on, i):
            found = path(on)
            async with httpx.AsyncClient() as client:
                if not found:
                    return await client.get(f"{settings.COORD_URL}/coord/things/{i}")
                return await client.get(settings.COORD_URL + found)
        """,
        {THINGS, ("GET", "/coord/things/{}")},
    ),
    "function_that_suppresses": (
        """
        import contextlib

        def path(on):
            with contextlib.suppress(ValueError):
                return "/coord/things"

        async def call(on, i):
            found = path(on)
            async with httpx.AsyncClient() as client:
                if not found:
                    return await client.get(f"{settings.COORD_URL}/coord/things/{i}")
                return await client.get(settings.COORD_URL + found)
        """,
        {THINGS, ("GET", "/coord/things/{}")},
    ),
    "function_that_leaves_in_finally": (
        """
        def path(on):
            try:
                log()
            finally:
                return "/coord/things"

        async def call(on):
            await coord_get(path(on))
        """,
        {THINGS},
    ),
    "function_that_always_returns_a_path": (
        """
        def path(on, kind):
            try:
                with lock:
                    if on:
                        return "/coord/things"
                    else:
                        raise ValueError
            except ValueError:
                match kind:
                    case 1:
                        return "/coord/things/7"
                    case _:
                        return "/coord/twin/catalog"

        async def call(on, kind):
            await coord_get(path(on, kind))
        """,
        {THINGS, ("GET", "/coord/things/7"), CATALOG},
    ),
    "same_method_name_with_other_arguments": (
        """
        class Client:
            async def fetch(self, path):
                return await coord_get(path)

        async def call(svc, other):
            await svc.fetch("/coord/things")
            await other.fetch("/nowhere", "b", "c")
        """,
        {THINGS},
    ),
}


@pytest.mark.parametrize("name", VALUES)
def test_every_value_is_followed(tree: Tree, name: str) -> None:
    source, expected = VALUES[name]
    tree.calls(source)

    scan = tree.scan()

    assert set(scan.pairs) == expected
    assert not scan.unresolved


#: Each may send somewhere the source does not spell out: refused, not skipped.
UNKNOWABLE = {
    "field_a_caller_may_set": """
        from dataclasses import dataclass

        @dataclass
        class Target:
            path: str = "/coord/things"

        async def call(target: Target):
            await coord_get(target.path)
        """,
    "list_that_grows": """
        async def call(more):
            paths = ["/coord/things"]
            paths.append(more)
            for path in paths:
                await coord_get(path)
        """,
    "table_that_grows": """
        TABLE = {"a": "/coord/things"}
        TABLE["b"] = compute()

        async def call(key):
            await coord_get(TABLE[key])
        """,
    "class_table_that_grows": """
        class Client:
            table = {"a": "/coord/things"}

            async def call(self, key):
                self.table["b"] = key
                await coord_get(self.table[key])
        """,
    "attribute_from_an_unpacking": """
        class Client:
            def __init__(self):
                self.path = "/coord/things"
                self.path, self.other = compute()

            async def go(self):
                await coord_get(self.path)
        """,
    "lambda_parameter": """
        async def call(path="/coord/things"):
            return lambda path: httpx.get(settings.COORD_URL + path)

        async def caller():
            (await call())("/coord/x")
        """,
    "path_that_may_be_none": """
        async def call():
            await coord_get(None)
        """,
    "guard_that_leaves_none": """
        async def call(on):
            path = "/coord/things" if on else None
            if path is not None:
                return
            await coord_get(path)
        """,
    "aliased_sender_passed_as_a_value": """
        from app.senders import coord_get as fetch

        async def call():
            await coord_get("/coord/things")
            await retry(fetch, "/coord/x")
        """,
    "subclass_changes_a_collection": """
        class One:
            PATHS = ("/coord/things",)

            async def go(self):
                for path in self.PATHS:
                    await coord_get(path)

        class Two(One):
            PATHS = ("/coord/things/7",)
        """,
    "collection_passed_to_a_dataclass": """
        from dataclasses import dataclass

        @dataclass
        class One:
            paths: tuple = ("/coord/things",)

            async def go(self):
                for path in self.paths:
                    await coord_get(path)

        async def call():
            await One(paths=("/coord/things/7",)).go()
        """,
    "format_forgotten": """
        async def call():
            await coord_get("/coord/things/{}")
        """,
    "arguments_in_a_list": """
        async def call(args):
            await coord_get(*args)
            await coord_get("/coord/things")
        """,
    "arguments_in_a_dict": """
        async def call(args):
            await coord_get(**args)
            await coord_get("/coord/things")
        """,
    "text_that_changes_the_host": """
        async def call():
            async with httpx.AsyncClient() as client:
                await client.get(f"{settings.COORD_URL}api/coord/things")
        """,
}


@pytest.mark.parametrize("name", UNKNOWABLE)
def test_a_value_set_elsewhere_is_reported(tree: Tree, name: str) -> None:
    tree.calls(UNKNOWABLE[name])

    code, out = tree.refresh()

    assert code == 1, out
    assert keys(out, "--dynamic")


def test_enum_member_without_a_written_value_is_a_placeholder(tree: Tree) -> None:
    tree.calls("""
    from enum import StrEnum, auto

    class Action(StrEnum):
        enable = "enable"
        other = auto()

    async def call(action: Action):
        await coord_pass("POST", f"/coord/things/7/{action}")
    """)

    assert tree.pairs() == {("POST", "/coord/things/7/{}")}


def test_path_that_grows_in_a_loop_is_not_taken_as_one_round(tree: Tree) -> None:
    tree.calls("""
    async def call(parts):
        path = "/coord/things"
        for part in parts:
            path += "/x"
        await coord_get(path)
    """)

    assert ("GET", "/coord/things/x{}") in tree.pairs()


def test_path_rebound_to_itself_in_a_loop_is_reported(tree: Tree) -> None:
    tree.calls("""
    async def call(parts):
        path = "/coord/things"
        for part in parts:
            path = path + "/x"
        await coord_get(path)
    """)

    assert [s.expression for s in tree.scan().unresolved.values()] == ["path + '/x'"]


def test_star_import_of_a_program_module_stops_the_scan(tree: Tree) -> None:
    tree.calls(GOOD)
    tree.write("app/more.py", "from app.senders import *\n")

    code, out = tree.refresh()

    assert code == 2
    assert "Import them by name" in out


def test_subclass_of_a_base_named_through_its_module(tree: Tree) -> None:
    tree.calls("""
    from app import stores

    class Costs(stores.Store):
        door = "/coord/things/7"

    async def call():
        await coord_get("/coord/twin/catalog")
    """)
    tree.write(
        "app/stores.py",
        """
        from app.senders import coord_get

        class Store:
            door = "/coord/things"

            async def list(self):
                return await coord_get(self.door)
        """,
    )

    assert tree.pairs() == {THINGS, CATALOG, ("GET", "/coord/things/7")}


def test_one_name_for_two_imports_in_one_scope_stops_the_scan(tree: Tree) -> None:
    tree.calls(GOOD)
    tree.write(
        "app/more.py",
        """
        try:
            from app.fast import fetch
        except ImportError:
            from app.senders import coord_get as fetch
        """,
    )

    code, out = tree.refresh()

    assert code == 2
    assert "Use two names" in out


# --------------------------------------------------------------------------
# Matching (plan D5)
# --------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("path", "route", "code"),
    [
        ("/coord/things", "/coord/things/", 1),
        ("/coord/things/", "/coord/things", 1),
        ("/coord/things/", "/coord/things/", 0),
        ("/", "/", 0),
    ],
)
def test_a_trailing_slash_is_part_of_the_route(
    tree: Tree, path: str, route: str, code: int
) -> None:
    tree.calls(GOOD.replace("/coord/things", path))
    tree.serve([("GET", route)])

    assert tree.refresh()[0] == code


def test_a_request_to_the_bare_base_asks_for_the_root(tree: Tree) -> None:
    tree.calls("""
    async def call():
        async with httpx.AsyncClient() as client:
            await client.get(settings.COORD_URL)
    """)
    tree.serve([("GET", "/")])

    assert tree.refresh()[0] == 0


def test_an_unquoted_placeholder_may_span_segments(tree: Tree) -> None:
    source = """
    async def call(repo: str):
        return await coord_get(f"/coord/pr/{REPO}/7/state")
    """
    tree.calls(source.replace("REPO", "repo"))
    code, out = tree.refresh("--accept-literal", "/coord/pr/{}/7/state", "a PR number")
    assert code == 0, out
    assert tree.lock_rows()[0][3] == "/coord/pr/:owner/:name/:n/state"

    tree.calls(source.replace("REPO", "quote(repo, safe='')"))
    code, out = tree.refresh()
    assert code == 1
    assert "coord does not serve it" in out


def test_partly_literal_segment_needs_the_mark(tree: Tree) -> None:
    tree.calls("""
    async def call(q):
        return await coord_get(f"/coord/things/TYPO{suffix(q)}")
    """)

    code, out = tree.refresh()

    assert code == 1
    assert "only the parameter in /coord/things/:id accepts it" in out


def test_head_is_served_by_a_get_route(tree: Tree) -> None:
    tree.calls("""
    async def call():
        await coord_request("HEAD", "/coord/things")
    """)

    assert tree.refresh()[0] == 0
    assert tree.lock_rows()[0][1:4] == ["HEAD", "/coord/things", "/coord/things"]


def test_one_template_reaching_two_routes_is_refused(tree: Tree) -> None:
    """Same template, but only the unquoted placeholder may span segments."""
    tree.serve([("GET", "/coord/a/:x/:part"), ("GET", "/coord/a/:owner/:name/s")])
    tree.calls("""
    async def call(one: str):
        await coord_get(f"/coord/a/{quote(one, safe='')}/s")
        await coord_get(f"/coord/a/{one}/s")
    """)

    code, out = tree.refresh()

    assert code == 1
    assert "several coord routes: /coord/a/:owner/:name/s, /coord/a/:x/:part" in out


def test_the_most_literal_route_wins(tree: Tree) -> None:
    tree.serve([*ROUTES, ("GET", "/coord/things/special")])
    tree.calls(GOOD.replace("/coord/things", "/coord/things/special"))

    assert tree.refresh()[0] == 0
    assert tree.lock_rows()[0][3:5] == ["/coord/things/special", "-"]


def test_one_value_per_parameter_beats_a_value_that_spans_two() -> None:
    routes = ["/a/:p/:q/:r", "/a/:p/:q"]

    for order in (routes, routes[::-1]):
        found = gate.best_match("GET", gate.plain("/a/{}/{}"), {"GET": order})
        assert found.route == "/a/:p/:q"


def test_literal_under_a_wildcard_needs_the_mark(tree: Tree) -> None:
    tree.calls("""
    async def call():
        await coord_get("/coord/files/readme")
    """)

    code, out = tree.refresh()

    assert code == 1
    assert "--accept-literal /coord/files/readme" in out


def test_accepted_literal_is_asked_again_when_its_route_changes(tree: Tree) -> None:
    tree.calls("""
    async def call():
        await coord_get("/coord/twin/release/verdict")
    """)
    accept = ("--accept-literal", "/coord/twin/release/verdict", "a subspace")
    assert tree.refresh(*accept)[0] == 0
    tree.serve([("GET", "/coord/twin/:other/verdict")])

    code, out = tree.refresh()

    assert code == 1
    assert "--accept-literal" in out


def test_suggestions_of_another_verb_need_the_same_path() -> None:
    catalog = {"GET": ["/coord/things"], "POST": ["/coord/thing", "/coord/thinks"]}

    assert gate.nearest("GET", "/coord/thingz", catalog) == ["GET /coord/things"]
    assert gate.nearest("DELETE", "/coord/things", catalog) == ["GET /coord/things"]


def test_a_placeholder_never_matches_a_literal_segment(tree: Tree) -> None:
    tree.calls("""
    async def call(name: str):
        return await coord_get(f"/coord/{quote(name, safe='')}")
    """)

    code, out = tree.refresh()

    assert code == 1
    assert "GET /coord/{}" in out


def test_accepted_literal_is_marked_and_survives_a_refresh(tree: Tree) -> None:
    tree.calls(GOOD.replace("/coord/things", "/coord/twin/release/verdict"))

    code, out = tree.refresh()
    assert code == 1
    assert "/coord/twin/:subspace/verdict" in out and "--accept-literal" in out
    assert not tree.lock.exists()

    template = "/coord/twin/release/verdict"
    assert tree.refresh("--accept-literal", template, "release is a subspace")[0] == 0
    assert tree.lock_rows()[0][4] == "literal_param"
    assert tree.refresh()[0] == 0
    assert tree.lock_rows()[0][7] == "release is a subspace"


# --------------------------------------------------------------------------
# Mutations: each must fail
# --------------------------------------------------------------------------


def test_service_mint_with_a_coord_prefix_fails(tree: Tree) -> None:
    """The bug this gate exists for (web 2026-07 .. 2026-12)."""
    tree.calls(service_mint(""))
    assert tree.refresh()[0] == 0
    assert tree.run()[0] == 0
    locked = tree.lock.read_bytes()

    tree.calls(service_mint("/coord"))

    code, out = tree.run()
    assert code == 1
    assert "POST /coord/devices/{}/service-mint" in out
    code, out = tree.refresh()
    assert code == 1
    assert "Nearest: POST /devices/:device_id/service-mint" in out
    assert tree.lock.read_bytes() == locked, "a refused refresh must write nothing"


def test_service_mint_shape_may_not_be_pending(tree: Tree) -> None:
    tree.calls(service_mint("/coord"))

    code, out = tree.refresh(
        *("--pending", "POST", "/coord/devices/{}/service-mint"),
        *("some-plan", "2026-12-24", "coming soon"),
    )

    assert code == 1
    assert "may not be pending" in out and "/devices/:device_id/service-mint" in out
    assert not tree.lock.exists()


def test_right_path_wrong_method_fails(tree: Tree) -> None:
    tree.calls(GOOD.replace('coord_get("', 'coord_request("DELETE", "'))

    code, out = tree.refresh()
    assert code == 1
    assert "DELETE /coord/things" in out and "GET /coord/things" in out

    code, out = tree.refresh(
        *("--pending", "DELETE", "/coord/things", "some-plan", "2026-12-24", "new verb")
    )
    assert code == 1
    assert "GET /coord/things, POST /coord/things" in out
    assert "lands in coord first" in out


@pytest.mark.parametrize("cleared", ["literal_param", "a subspace"])
def test_locked_literal_without_its_mark_or_reason_fails(
    tree: Tree, cleared: str
) -> None:
    template = "/coord/twin/release/verdict"
    tree.calls(GOOD.replace("/coord/things", template))
    assert tree.refresh("--accept-literal", template, "a subspace")[0] == 0
    assert tree.run()[0] == 0

    text = tree.lock.read_text(encoding="utf-8")
    tree.lock.write_text(text.replace(cleared, "-"), encoding="utf-8")

    code, out = tree.run()
    assert code == 1
    assert "literal_param" in out


def test_new_call_through_a_helper_fails(tree: Tree) -> None:
    tree.calls(GOOD)
    assert tree.refresh()[0] == 0

    tree.calls(
        GOOD + '\nasync def more():\n    await coord_get("/coord/twin/catalog")\n'
    )

    code, out = tree.run()
    assert code == 1
    assert "GET /coord/twin/catalog (backend/app/calls.py:" in out
    assert "not in the lock" in out


def test_removed_call_fails(tree: Tree) -> None:
    tree.calls(
        GOOD + '\nasync def more():\n    await coord_get("/coord/twin/catalog")\n'
    )
    assert tree.refresh()[0] == 0

    tree.calls(GOOD)

    code, out = tree.run()
    assert code == 1
    assert "GET /coord/twin/catalog is in the lock but nothing calls it" in out


def test_unresolvable_call_needs_a_dynamic_row(tree: Tree) -> None:
    tree.calls(
        GOOD
        + """
async def probe(row: dict):
    return await coord_get(row["door"])
"""
    )
    key = "backend/app/calls.py::probe::row['door']"

    code, out = tree.refresh()
    assert code == 1
    assert keys(out, "--dynamic") == [key]

    assert tree.refresh("--dynamic", key, "coord declares the door")[0] == 0
    assert tree.run()[0] == 0
    assert ["dynamic", "GET", key] == tree.lock_rows()[0][:3]

    tree.calls(GOOD)
    code, out = tree.run()
    assert code == 1
    assert "matches no site" in out


@pytest.mark.parametrize(
    "use",
    [
        "    return external.fetch(settings.COORD_URL + '/coord/things')",
        "    return httpx.AsyncClient(base_url=settings.COORD_URL)",
        "    return {'url': f'{settings.COORD_URL}/coord/things'}",
        "    base = settings.COORD_URL\n    return Thing(base)",
        "    return 'https://coord.qontinui.io/coord/things'",
    ],
)
def test_base_in_an_unrecognised_form_fails(tree: Tree, use: str) -> None:
    """The JWKS-shaped hole: a coord URL the scan cannot follow is reported."""
    tree.calls(GOOD + f"\nimport external\n\ndef odd():\n{use}\n")

    code, out = tree.refresh()

    assert code == 1
    found = keys(out, "--non-url")
    assert found and all(k.startswith("backend/app/calls.py::odd::") for k in found)
    declared = [arg for key in found for arg in ("--non-url", key, "not a request")]
    assert tree.refresh(*declared)[0] == 0
    assert tree.run()[0] == 0


def test_uses_that_cannot_be_a_request_need_no_row(tree: Tree) -> None:
    tree.calls(
        GOOD
        + """
import logging

logger = logging.getLogger(__name__)

def started():
    if not settings.COORD_URL:
        raise RuntimeError(f"bad {settings.COORD_URL}")
    if settings.COORD_URL:
        logger.info("coord", extra={"url": settings.COORD_URL})
    logger.info(settings.COORD_URL.split("?", 1)[0])
"""
    )

    assert tree.refresh()[0] == 0


REACHES_AN_UNKNOWN_CLIENT = {
    "in_a_condition": """
        async def odd():
            if await external.fetch(settings.COORD_URL + "/coord/x"):
                return 1
        """,
    "in_a_comparison": """
        def odd():
            return external.fetch(f"{settings.COORD_URL}/coord/x").status == 200
        """,
    "in_a_get_of_an_unknown_client": """
        async def odd():
            if (await external.get("/coord/x", base=settings.COORD_URL)).ok:
                return 1
        """,
    "in_a_connect_that_is_no_websocket": """
        import asyncpg

        async def odd():
            await asyncpg.connect(settings.COORD_URL + "/coord/x")
        """,
    "in_a_log_call": """
        def odd():
            logger.info("x", external.fetch(settings.COORD_URL + "/coord/x"))
        """,
    "beside_a_known_request_on_a_parameter": """
        async def odd(base: str):
            async with httpx.AsyncClient() as client:
                await client.get(f"{base}/coord/things")
            await external.fetch(f"{base}/coord/x")

        async def go():
            await odd(settings.COORD_URL)
        """,
    "beside_a_known_request_on_an_attribute": """
        class Client:
            def __init__(self, coord_url: str) -> None:
                self._url = coord_url.rstrip("/")

            async def known(self):
                async with httpx.AsyncClient() as client:
                    return await client.get(f"{self._url}/coord/things")

            def odd(self):
                return external.fetch(f"{self._url}/coord/x")

        client = Client(coord_url=settings.COORD_URL)
        """,
}


@pytest.mark.parametrize("name", REACHES_AN_UNKNOWN_CLIENT)
def test_request_through_an_unknown_client_is_reported(tree: Tree, name: str) -> None:
    tree.calls(GOOD + textwrap.dedent(REACHES_AN_UNKNOWN_CLIENT[name]))

    code, out = tree.refresh()

    assert code == 1
    (key,) = keys(out, "--non-url")
    assert "odd::" in key


def test_a_declared_row_covers_one_site_only(tree: Tree) -> None:
    """A second call, or another method, in the same function needs its own."""
    first = 'async def probe(row):\n    await coord_request("GET", row["door"])\n'
    key = "backend/app/calls.py::probe::row['door']"
    tree.calls(GOOD + first)
    assert tree.refresh("--dynamic", key, "coord declares it")[0] == 0
    assert tree.run()[0] == 0

    tree.calls(GOOD + first + '    await coord_request("GET", row["door"])\n')
    code, out = tree.run()
    assert code == 1 and keys(out, "--dynamic") == [key + "#2"]

    tree.calls(GOOD + first.replace("GET", "DELETE"))
    for code, out in (tree.run(), tree.refresh()):
        assert code == 1 and "(DELETE)" in out and keys(out, "--dynamic") == [key]


def test_dynamic_and_non_url_rows_are_not_interchangeable(tree: Tree) -> None:
    tree.calls(GOOD + 'async def probe(row):\n    await coord_get(row["door"])\n')
    key = "backend/app/calls.py::probe::row['door']"
    assert tree.refresh("--non-url", key, "wrong kind")[0] == 1
    assert tree.refresh("--dynamic", key, "right kind")[0] == 0

    text = tree.lock.read_text(encoding="utf-8")
    row = f"dynamic\tGET\t{key}\t-\t-"
    assert row in text
    tree.lock.write_text(text.replace(row, row[:-1] + "non_url"), encoding="utf-8")
    assert tree.run()[0] == 1


@pytest.mark.parametrize(
    ("old", "new", "problem"),
    [
        ("things\t/coord/things", "things\t/coord/other", "does not match it"),
        ("served\tGET\t/coord/things\t/coord/things", PENDING, "needs an owner"),
        ("coord declares it", "-", "has no reason"),
        ("# kind", "served\tGET\t/coord/things\t/x\t-\t-\t-\t-\n#", "locked twice"),
    ],
)
def test_hand_edited_lock_fails(tree: Tree, old: str, new: str, problem: str) -> None:
    tree.calls(GOOD + 'async def probe(row):\n    await coord_get(row["door"])\n')
    key = "backend/app/calls.py::probe::row['door']"
    assert tree.refresh("--dynamic", key, "coord declares it")[0] == 0
    text = tree.lock.read_text(encoding="utf-8")
    assert old in text
    tree.lock.write_text(text.replace(old, new), encoding="utf-8")

    code, out = tree.run()

    assert code == 1
    assert problem in out


@pytest.mark.parametrize(
    "declaration",
    [
        ("--pending", "GET", "/coord/nope", "owner", "2026-12-24", "soon"),
        ("--accept-literal", "/coord/nope", "reason"),
        ("--dynamic", "nope.py::f::x", "reason"),
        ("--non-url", "nope.py::f::x", "reason"),
    ],
)
def test_declaration_that_matches_nothing_is_refused(
    tree: Tree, declaration: tuple[str, ...]
) -> None:
    tree.calls(GOOD)

    code, out = tree.refresh(*declaration)

    assert code == 1
    assert declaration[1 if len(declaration) == 3 else 2] in out
    assert not tree.lock.exists()


# --------------------------------------------------------------------------
# pending
# --------------------------------------------------------------------------


def test_pending_row_names_its_owner_and_turns_served(tree: Tree) -> None:
    tree.calls(GOOD.replace("/coord/things", "/coord/spawn-ledger"))
    row = ("--pending", "GET", "/coord/spawn-ledger", "coord#1", "2026-12-24", "soon")

    code, out = tree.refresh()
    assert code == 1 and "coord does not serve it" in out
    assert tree.refresh(*row)[0] == 0
    assert tree.lock_rows() == [
        [
            "pending",
            "GET",
            "/coord/spawn-ledger",
            "-",
            "-",
            "coord#1",
            "2026-12-24",
            "soon",
        ]
    ]
    assert tree.run()[0] == 0
    assert tree.refresh()[0] == 0, "a declared row is kept"

    tree.serve([*ROUTES, ("GET", "/coord/spawn-ledger")])
    code, out = tree.refresh(*row)
    assert code == 1 and "coord serves /coord/spawn-ledger" in out
    assert tree.refresh()[0] == 0
    assert tree.lock_rows()[0][0] == "served"


def test_stored_pending_row_does_not_outlive_a_prefix_twin(tree: Tree) -> None:
    tree.calls(GOOD.replace("/coord/things", "/coord/spawn-ledger"))
    row = ("--pending", "GET", "/coord/spawn-ledger", "coord#1", "2026-12-24", "soon")
    assert tree.refresh(*row)[0] == 0

    tree.serve([*ROUTES, ("GET", "/spawn-ledger")])

    code, out = tree.refresh()
    assert code == 1
    assert "Nearest: GET /spawn-ledger" in out


@pytest.mark.parametrize(
    ("owner", "date", "reason"),
    [
        ("", "2026-12-24", "r"),
        ("o", "soon", "r"),
        ("o", "20261224", "r"),
        ("o", "2026-12-24", " "),
        ("o", "2026-12-24", "a\tb"),
        ("o", "2026-12-24", "a\rb"),
    ],
)
def test_pending_needs_owner_date_and_reason(
    tree: Tree, owner: str, date: str, reason: str
) -> None:
    tree.calls(GOOD.replace("/coord/things", "/coord/spawn-ledger"))

    code, _ = tree.refresh(
        "--pending", "GET", "/coord/spawn-ledger", owner, date, reason
    )

    assert code == 2
    assert not tree.lock.exists()


# --------------------------------------------------------------------------
# Could not scan: exit 2, never a pass
# --------------------------------------------------------------------------


def test_empty_tree_is_not_a_pass(tree: Tree) -> None:
    code, out = tree.run()
    assert code == 2, out
    (tree.root / "backend" / "app").rename(tree.root / "backend" / "moved")
    assert tree.run()[0] == 2


def test_missing_or_foreign_lock_is_not_a_pass(tree: Tree) -> None:
    tree.calls(GOOD)
    assert tree.run()[0] == 2
    tree.lock.write_text("served\tGET\t/coord/things\n", encoding="utf-8")
    assert tree.run()[0] == 2


def test_too_many_alternatives_stop_the_scan(
    tree: Tree, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Dropping the excess would hide calls, so it is an error."""
    tree.calls("""
    async def call(one: str, two: str):
        await coord_get(f"/coord/{one}/{two}")

    async def callers(flag: bool):
        await call("a" if flag else "b", "c" if flag else "d")
    """)
    monkeypatch.setattr(gate, "MAX_ALTS", 3)

    code, out = tree.refresh()

    assert code == 2
    assert "possible paths" in out


@pytest.mark.parametrize(
    "source",
    [
        # One text made of two choices, a name with many values, and a helper's
        # result under many arguments.
        """
        async def call(a, b):
            one, two = ("x" if a else "y"), ("x" if b else "y")
            await coord_get(f"/coord/{one}/{two}")
        """,
        """
        async def call():
            for path in ("/coord/a", "/coord/b", "/coord/c", "/coord/d"):
                await coord_get(path)
        """,
        """
        def build(one: str, two: str):
            return f"/coord/{one}/{two}"

        async def call(a, b):
            await coord_get(build("x" if a else "y", "x" if b else "y"))
        """,
    ],
)
def test_too_many_values_of_one_expression_are_reported(
    tree: Tree, monkeypatch: pytest.MonkeyPatch, source: str
) -> None:
    tree.calls(source)
    monkeypatch.setattr(gate, "MAX_ALTS", 3)

    assert tree.scan().unresolved


def test_none_of_a_helper_has_a_short_stable_key(tree: Tree) -> None:
    tree.calls("""
    def path(on):
        if on:
            return "/coord/things"

    async def call(on):
        await coord_get(path(on))
    """)

    assert "None from path" in tree.refresh()[1]


def test_unparseable_file_is_not_a_pass(tree: Tree) -> None:
    tree.calls(GOOD)
    tree.write("app/broken.py", "def (:\n")
    assert tree.refresh()[0] == 2


def test_empty_or_partial_catalog_is_refused(tree: Tree) -> None:
    tree.calls(GOOD)
    tree.serve([])
    assert tree.refresh()[0] == 2
    tree.serve(ROUTES, total=len(ROUTES) + 1)
    code, out = tree.refresh()
    assert code == 2 and "partial" in out
    assert not tree.lock.exists()


def test_failed_write_keeps_the_old_lock(tree: Tree) -> None:
    """An undecodable argument reaches Python as a lone surrogate."""
    tree.calls(GOOD)
    assert tree.refresh()[0] == 0
    locked = tree.lock.read_bytes()
    tree.calls(GOOD.replace("/coord/things", "/coord/spawn-ledger"))

    row = ("--pending", "GET", "/coord/spawn-ledger", "o", "2026-12-24", "caf\udce9")
    code, out = tree.refresh(*row)

    assert code == 2 and "could not run" in out
    assert tree.lock.read_bytes() == locked
    assert [p.name for p in tree.lock.parent.iterdir()] == [tree.lock.name]


def test_interrupted_write_keeps_the_old_lock(
    tree: Tree, monkeypatch: pytest.MonkeyPatch
) -> None:
    tree.calls(GOOD)
    assert tree.refresh()[0] == 0
    locked = tree.lock.read_bytes()

    def fail(*_: object) -> None:
        assert tree.lock.read_bytes() == locked, "written in place"
        raise OSError("disk full")

    monkeypatch.setattr(gate.os, "replace", fail)

    assert tree.refresh()[0] == 2
    assert tree.lock.read_bytes() == locked
    assert [p.name for p in tree.lock.parent.iterdir()] == [tree.lock.name]


def test_crash_is_not_reported_as_a_violation(tree: Tree) -> None:
    tree.calls(GOOD)
    tree.write("app/deep.py", "X = " + " + ".join(['"a"'] * 3000) + "\n")

    assert tree.refresh()[0] in (0, 2), "exit 1 would read as a broken contract"
    tree.lock.unlink(missing_ok=True)
    tree.lock.parent.rmdir()
    assert tree.refresh()[0] == 2


def test_every_run_prints_its_counts(tree: Tree) -> None:
    tree.calls(GOOD)
    for _, out in (tree.refresh(), tree.run()):
        assert "1 pairs, 0 pending, 0 dynamic" in out
        assert "files scanned" in out and "call sites" in out


# --------------------------------------------------------------------------
# The live fetch
# --------------------------------------------------------------------------


class _Response:
    def __init__(self, body: dict[str, Any]) -> None:
        self.body = json.dumps(body).encode()

    def __enter__(self) -> _Response:
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def read(self, *_: object) -> bytes:
        return self.body


def test_live_refresh_sends_the_bearer_and_never_prints_it(
    tree: Tree, monkeypatch: pytest.MonkeyPatch
) -> None:
    tree.calls(GOOD)
    sent: list[urllib.request.Request] = []

    def urlopen(request: urllib.request.Request, **_: object) -> _Response:
        sent.append(request)
        if request.full_url.endswith("/health"):
            return _Response({"build_sha": "feed5ha"})
        return _Response(json.loads(tree.catalog.read_text(encoding="utf-8")))

    monkeypatch.setattr(gate.OPENER, "open", urlopen)
    monkeypatch.setenv("COORD_DEVICE_JWT", "s3cret-bearer")

    code, out = tree.run("refresh")

    assert code == 0, out
    assert "s3cret-bearer" not in out
    doors, health = sent
    assert doors.full_url == "https://coord.qontinui.io/coord/agent-doors"
    assert doors.get_header("Authorization") == "Bearer s3cret-bearer"
    assert health.get_header("Authorization") is None
    assert all(r.get_header("User-agent") == gate.USER_AGENT for r in sent)
    header = tree.lock.read_text(encoding="utf-8").splitlines()[:4]
    assert "# format: 1" in header and "# coord build: feed5ha" in header


def test_live_refresh_reads_the_credential_file(
    tree: Tree, monkeypatch: pytest.MonkeyPatch
) -> None:
    """And a coord that does not name its build is exit 2."""
    tree.calls(GOOD)
    sent: list[urllib.request.Request] = []

    def answer(request: urllib.request.Request, **_: object) -> _Response:
        sent.append(request)
        if request.full_url.endswith("/health"):
            return _Response({"status": "ok"})
        return _Response(json.loads(tree.catalog.read_text(encoding="utf-8")))

    monkeypatch.setattr(gate.OPENER, "open", answer)
    monkeypatch.delenv("COORD_DEVICE_JWT", raising=False)
    monkeypatch.setattr(Path, "home", lambda: tree.root)
    (tree.root / ".qontinui").mkdir()
    (tree.root / ".qontinui" / "coord-device-jwt").write_text("from-file\n")

    code, out = tree.run("refresh")

    assert sent[0].get_header("Authorization") == "Bearer from-file"
    assert code == 2 and "carries no build_sha" in out


def test_interrupted_answer_is_exit_2(
    tree: Tree, monkeypatch: pytest.MonkeyPatch
) -> None:
    def cut(*_: object, **__: object) -> None:
        raise http.client.IncompleteRead(b"{")

    tree.calls(GOOD)
    monkeypatch.setenv("COORD_DEVICE_JWT", "x")
    monkeypatch.setattr(gate.OPENER, "open", cut)

    code, out = tree.run("refresh")

    assert code == 2 and "agent-doors failed: IncompleteRead" in out


@pytest.fixture
def redirecting_server() -> Iterator[tuple[str, list[str]]]:
    """A loopback server that redirects every request, and the paths it saw."""
    seen: list[str] = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            seen.append(self.path)
            self.send_response(302)
            self.send_header("Location", "/elsewhere")
            self.end_headers()

        def log_message(self, *_: object) -> None:
            return None

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    yield f"http://127.0.0.1:{server.server_port}", seen
    server.shutdown()
    thread.join()
    server.server_close()


def test_the_bearer_does_not_follow_a_redirect(
    redirecting_server: tuple[str, list[str]],
) -> None:
    url, seen = redirecting_server

    with pytest.raises(gate.ScanError, match="answered HTTP 302"):
        gate.fetch_json(f"{url}/start", "s3cret-bearer")

    assert seen == ["/start"]


def test_live_refresh_without_a_credential_is_exit_2(
    tree: Tree, monkeypatch: pytest.MonkeyPatch
) -> None:
    tree.calls(GOOD)
    monkeypatch.delenv("COORD_DEVICE_JWT", raising=False)
    monkeypatch.setattr(Path, "home", lambda: tree.root)

    code, out = tree.run("refresh")

    assert code == 2
    assert "no coord credential" in out


# --------------------------------------------------------------------------
# The real tree
# --------------------------------------------------------------------------


def test_real_backend_scan_is_not_vacuous() -> None:
    """The floor is far under the ~350 pairs of 2026-12. What the scan cannot
    explain is the lock's to list, not this test's."""
    program = gate.Program(REPO_ROOT / "backend" / "app", REPO_ROOT)
    scan = gate.Enumerator(program).scan()

    assert len(scan.pairs) > 200
    assert ("GET", "/coord/auth/jwks") in scan.pairs
    assert ("GET", "/ws/device-status") in scan.pairs
    assert ("POST", "/coord/operators/{}/enable") in scan.pairs
