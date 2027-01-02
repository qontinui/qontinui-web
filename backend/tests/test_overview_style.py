"""``GET /overview/style`` — what each product looks like, read out of coord.

Plan ``2027-01-01-every-ui-project-keeps-style-and-media-in-one-layout-and-the-overview-shows-it``
Phase 4. coord is stood in for at the TRANSPORT, so the real proxy, the real
door classes and their error mapping run. Its answers are shaped as
qontinui-coord's ``project_style/doors.rs`` writes them, around the same
``compiled.json`` its own tests use (written by qontinui-design-kit's CLI).
The object store is the local backend in a temporary directory.
"""

from __future__ import annotations

import asyncio
import base64
import copy
import hashlib
import json
import threading
import weakref
from collections.abc import Awaitable, Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI, HTTPException, Request

from app.api.v1.endpoints import operations
from app.overview import style as style_module
from app.overview import style_routes
from app.overview.coord_schedule import DEVICE_READ_DOORS
from app.overview.style import (
    CONTENT_TYPES,
    OperatorStyleSource,
    StyleService,
    kind_of,
    kinds_for,
)
from app.services.storage import ObjectStorageService
from app.services.storage.local_backend import LocalBackend

pytestmark = pytest.mark.asyncio

API = "/api/v1/overview/style"
TENANT = UUID("aaaaaaaa-0000-4000-8000-0000000000a9")
OTHER_TENANT = UUID("bbbbbbbb-0000-4000-8000-0000000000b9")
COMPILED = json.loads(
    (Path(__file__).parent / "fixtures" / "project_style" / "compiled.json").read_text(
        encoding="utf-8"
    )
)

PNG = b"\x89PNG\r\n\x1a\n" + b"logo"
JPEG = b"\xff\xd8\xff\xe0" + b"photo"
SVG = (
    b'<?xml version="1.0"?><!-- a mark --><svg xmlns="http://www.w3.org/2000/svg">'
    b"<script>alert(1)</script></svg>"
)


def _hash(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


# ---------------------------------------------------------------------------
# A coord with the three reads
# ---------------------------------------------------------------------------


def _compiled(files: dict[str, bytes], **declared: str) -> dict[str, Any]:
    """The recorded ``compiled.json`` naming ``files`` (path to bytes).
    ``declared`` overrides the hash of a path with ``/`` and ``.`` as ``_``."""
    document = copy.deepcopy(COMPILED)
    entry = next(m for m in document["media"] if m["placement"] == "media_root")
    document["media"] = [
        {
            **entry,
            "path": path,
            "sha256": declared.get(path.replace("/", "_").replace(".", "_"))
            or _hash(data),
            "bytes": len(data),
            "placement": "sources" if "/sources/" in path else "media_root",
        }
        for path, data in files.items()
    ]
    return document


class FakeCoord:
    """The project-style doors of one tenant, and every request they got."""

    def __init__(self, tenant_id: UUID = TENANT) -> None:
        self.tenant_id = tenant_id
        self.apps: dict[str, dict[str, Any]] = {}
        self.files: dict[str, dict[str, bytes]] = {}
        #: ``(app, hash)`` to coord's reason for not serving it.
        self.refused: dict[tuple[str, str], str] = {}
        self.unread: list[dict[str, Any]] = []
        self.requests: list[httpx.Request] = []
        #: Runs before an answer is made; may raise a transport error.
        self.before: Callable[[httpx.Request], Awaitable[None]] | None = None
        self.together_max = 8 * 1024 * 1024

    def add(
        self,
        app_id: str,
        *,
        files: dict[str, bytes] | None = None,
        state: str = "recorded",
        reason: str | None = None,
        compiled: dict[str, Any] | None = None,
    ) -> None:
        document = compiled or _compiled(files or {})
        recorded = state == "recorded"
        self.files[app_id] = {
            m["sha256"]: data
            for m, data in zip(document["media"], (files or {}).values(), strict=False)
        }
        self.apps[app_id] = {
            "app": {
                "app_id": app_id,
                "repo": f"qontinui/{app_id.split('--')[0]}",
                "root": "",
                "name": document["title"] if recorded else app_id,
                "name_source": "declared" if recorded else "repository",
                "state": state,
                "reason": reason,
                "detail": None,
                "commit": "c" * 40 if state != "no_mirror" else None,
                "commit_time": "2027-01-01T10:40:00Z",
                "mirror": {"state": "current", "fetched_seconds_ago": 41},
                "look": document["look"] if recorded else None,
                "logo": None,
            },
            "compiled": document if recorded else None,
        }

    # -- what was asked ----------------------------------------------------

    def paths(self) -> list[str]:
        return [r.url.path for r in self.requests]

    def file_reads(self) -> list[list[str]]:
        return [
            r.url.params["sha256"].split(",")
            for r in self.requests
            if r.url.path.endswith("/files")
        ]

    # -- the doors ---------------------------------------------------------

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.before is not None:
            await self.before(request)
        prefix = request.url.path.replace("agent-project-style", "project-style")
        if prefix == "/coord/project-style":
            return httpx.Response(200, json=self._list())
        app_id = request.url.params["app_id"]
        known = self.apps.get(app_id)
        if known is None:
            return httpx.Response(
                404,
                json={"error": "app_not_found", "detail": "no app", "app_id": app_id},
            )
        if prefix == "/coord/project-style/app":
            return httpx.Response(200, json={"tenant_id": str(self.tenant_id), **known})
        assert prefix == "/coord/project-style/files", prefix
        return httpx.Response(200, json=self._files(app_id, request))

    def _list(self) -> dict[str, Any]:
        return {
            "tenant_id": str(self.tenant_id),
            "as_of": "2027-01-02T08:00:00Z",
            "apps": [known["app"] for known in self.apps.values()],
            "repos": {
                "owned": len(self.apps) + len(self.unread),
                "read": len(self.apps),
                "without_app": 0,
            },
            "unread": self.unread,
        }

    def _files(self, app_id: str, request: httpx.Request) -> dict[str, Any]:
        answers: dict[str, Any] = {}
        remaining: list[str] = []
        total = 0
        asked = request.url.params["sha256"].split(",")
        assert len(asked) <= 16
        for sha256 in asked:
            reason = self.refused.get((app_id, sha256))
            data = self.files[app_id].get(sha256)
            if reason or data is None:
                answers[sha256] = {
                    "reason": reason or "not_declared",
                    "detail": "a sentence",
                }
                continue
            if total and total + len(data) > self.together_max:
                remaining.append(sha256)
                continue
            total += len(data)
            answers[sha256] = {
                "content_type": "image/png",
                "placements": ["media_root"],
                "bytes": len(data),
                "base64": base64.b64encode(data).decode(),
            }
        return {
            "tenant_id": str(self.tenant_id),
            "app": self.apps[app_id]["app"],
            "files": answers,
            "remaining": remaining,
        }


@pytest.fixture()
def coord(monkeypatch: pytest.MonkeyPatch) -> FakeCoord:
    fake = FakeCoord()
    real = httpx.AsyncClient

    def client(**kwargs: Any) -> httpx.AsyncClient:
        return real(transport=httpx.MockTransport(fake), **kwargs)

    monkeypatch.setattr(operations.httpx, "AsyncClient", client)
    monkeypatch.setattr(operations.settings, "COORD_URL", "http://coord.test")
    return fake


@pytest.fixture()
def store(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> ObjectStorageService:
    service = ObjectStorageService.__new__(ObjectStorageService)
    service.backend = LocalBackend(tmp_path / "store")
    monkeypatch.setattr(style_module, "object_storage", service)
    monkeypatch.setattr(style_routes, "object_storage", service)
    return service


def _in_store(tmp_path: Path) -> set[str]:
    """Every object's key, whoever's it is."""
    root = tmp_path / "store"
    return {
        str(p.relative_to(root))
        for p in root.rglob("*")
        if p.is_file() and not p.name.endswith(".meta.json")
    }


# ---------------------------------------------------------------------------
# The routes as the app mounts them
# ---------------------------------------------------------------------------


class _NoSettings:
    """The one database read on the way in, answered "never saved"."""

    async def get(self, *_: Any) -> None:
        return None

    async def commit(self) -> None:
        return None


def _app(
    *,
    service: StyleService | None = None,
    device: bool = False,
    tenant: UUID = TENANT,
    roles: tuple[str, ...] = ("operator",),
) -> FastAPI:
    from app.api.deps import get_async_db
    from app.overview.permissions import (
        OverviewCaller,
        OverviewPrincipal,
        get_overview_caller,
        get_overview_principal,
    )
    from app.overview.router import router

    user = SimpleNamespace(id=uuid4(), email="a@example.com", is_superuser=False)
    shared = service or StyleService()
    app = FastAPI()
    app.dependency_overrides[get_async_db] = _NoSettings

    async def caller(request: Request) -> OverviewCaller:
        if not device:
            operations.capture_caller_bearer(request)
        return OverviewCaller(tenant_id=tenant, roles=roles)

    app.dependency_overrides[get_overview_caller] = caller
    app.dependency_overrides[get_overview_principal] = lambda: OverviewPrincipal(
        kind="device" if device else "user",
        user=user,  # type: ignore[arg-type]
        device_id=uuid4() if device else None,
        token="device-bearer" if device else None,
    )
    app.dependency_overrides[style_routes.get_style_service] = lambda: shared
    app.include_router(router, prefix="/api/v1/overview")
    return app


def _client(app: FastAPI) -> httpx.AsyncClient:
    return _REAL_CLIENT(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
        headers={"Authorization": "Bearer person-bearer"},
    )


#: The class itself: the ``coord`` fixture replaces the module's name for it.
_REAL_CLIENT = httpx.AsyncClient


async def _get(path: str, **app: Any) -> httpx.Response:
    async with _client(_app(**app)) as client:
        return await client.get(f"{API}{path}")


def _error(response: httpx.Response) -> dict[str, Any]:
    detail = response.json()["detail"]
    assert isinstance(detail, dict) and detail["message"]
    return detail


class TestDoors:
    async def test_a_person_and_a_device_read_the_same_through_their_own_doors(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        coord.add("web--frontend", files={"public/media/brand/logo.png": PNG})
        paths = ("", "/web--frontend", f"/web--frontend/files/{_hash(PNG)}")
        answers: dict[bool, list[bytes]] = {}
        for device in (False, True):
            coord.requests.clear()
            service = StyleService()
            got = [await _get(p, device=device, service=service) for p in paths]
            assert [r.status_code for r in got] == [200, 200, 200], got
            answers[device] = [r.content for r in got]
            bearer = "device-bearer" if device else "person-bearer"
            assert coord.requests
            for request in coord.requests:
                assert request.headers["Authorization"] == f"Bearer {bearer}"
                assert (
                    request.url.path.startswith(DEVICE_READ_DOORS)
                    if device
                    else request.url.path.startswith("/coord/project-style")
                )
            (object_path,) = _objects(store)
            object_path.unlink()
        assert answers[True] == answers[False]
        assert answers[True][2] == PNG

    async def test_a_caller_without_a_team_role_is_told_it_is_not_shared(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        coord.add("web", files={"logo.png": PNG})
        for path in ("", "/web", f"/web/files/{_hash(PNG)}"):
            response = await _get(path, roles=("stakeholder",))
            assert response.status_code == 403
            assert _error(response)["error"] == "not_shared_with_you"
        assert coord.requests == []

    async def test_a_files_read_gets_longer_than_a_small_one(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        coord.add("web", files={"logo.png": PNG})
        assert (await _get(f"/web/files/{_hash(PNG)}")).status_code == 200
        waits = {r.url.path: r.extensions["timeout"]["read"] for r in coord.requests}
        assert waits == {
            "/coord/project-style/app": 5.0,
            "/coord/project-style/files": 20.0,
        }


def _objects(store: ObjectStorageService) -> list[Path]:
    backend = store.backend
    assert isinstance(backend, LocalBackend)
    return [
        p
        for p in Path(backend.base_path).rglob("*")
        if p.is_file() and not p.name.endswith(".meta.json")
    ]


class TestStatesStayApart:
    async def test_the_list_keeps_every_product_with_its_own_state(
        self, coord: FakeCoord
    ) -> None:
        coord.add("web")
        coord.add("inspect", state="not_recorded", reason="no_manifest")
        coord.add("runner", state="unreadable", reason="bad_json")
        coord.unread = [
            {
                "repo": "qontinui/new",
                "state": "reading",
                "reason": None,
                "detail": None,
                "mirror": {"state": "not_fresh", "fetched_seconds_ago": None},
                "retry_after_seconds": 60,
            }
        ]
        body = (await _get("")).json()
        assert {a["app_id"]: (a["state"], a["reason"]) for a in body["apps"]} == {
            "web": ("recorded", None),
            "inspect": ("not_recorded", "no_manifest"),
            "runner": ("unreadable", "bad_json"),
        }
        assert body["apps"][0]["look"]["parts"][0]["part"] == "logo"
        assert body["apps"][1]["look"] is None
        assert [(u["repo"], u["state"]) for u in body["unread"]] == [
            ("qontinui/new", "reading")
        ]
        assert body["repos"] == {"owned": 4, "read": 3, "without_app": 0}

    async def test_a_style_this_reader_does_not_know_is_unreadable_and_hides_no_other(
        self, coord: FakeCoord
    ) -> None:
        coord.add("web")
        coord.add("odd")
        coord.apps["odd"]["app"] = {
            **coord.apps["odd"]["app"],
            "look": {"parts": [{"part": "smell", "state": "decided"}]},
        }
        apps = (await _get("")).json()["apps"]
        assert [(a["app_id"], a["state"], a["reason"]) for a in apps] == [
            ("web", "recorded", None),
            ("odd", "unreadable", "unparseable"),
        ]
        product = (await _get("/odd")).json()
        assert product["app"]["state"] == "unreadable"
        assert product["compiled"] is None

    async def test_a_product_that_is_not_recorded_names_no_file(
        self, coord: FakeCoord
    ) -> None:
        coord.add("inspect", state="not_recorded", reason="not_compiled")
        product = await _get("/inspect")
        assert product.status_code == 200
        assert product.json()["app"]["state"] == "not_recorded"
        assert product.json()["compiled"] is None
        file = await _get(f"/inspect/files/{_hash(PNG)}")
        assert file.status_code == 404
        assert _error(file)["error"] == "style_not_recorded"
        assert _error(file)["reason"] == "not_compiled"

    async def test_a_product_that_could_not_be_read_is_not_one_without_a_style(
        self, coord: FakeCoord
    ) -> None:
        coord.add("gone", state="no_mirror", reason="not_registered")
        assert (await _get("/gone")).json()["app"]["state"] == "no_mirror"
        file = await _get(f"/gone/files/{_hash(PNG)}")
        assert file.status_code == 503
        assert _error(file)["error"] == "style_could_not_read"
        assert _error(file)["reason"] == "not_registered"

    async def test_a_repository_coord_has_not_read_yet_says_when_to_come_back(
        self, coord: FakeCoord
    ) -> None:
        async def reading(request: httpx.Request) -> None:
            raise _Answer(
                503,
                {
                    "error": "project_style_reading",
                    "detail": "not read yet",
                    "state": "reading",
                    "repo": "qontinui/web",
                    "tenant_id": str(TENANT),
                    "retry_after_seconds": 45,
                },
            )

        _answering(coord, reading)
        for path in ("/web", f"/web/files/{_hash(PNG)}"):
            response = await _get(path)
            assert response.status_code == 503
            assert response.headers["Retry-After"] == "45"
            detail = _error(response)
            assert detail["error"] == "style_still_reading"
            assert detail["retry_after_seconds"] == 45

    @pytest.mark.parametrize(
        ("status", "body", "reason"),
        [
            (503, {"error": "project_style_unavailable"}, "coord_unreachable"),
            (403, {"error": "forbidden"}, "coord_denied"),
            (500, None, "coord_unreachable"),
            # A coord that does not have the route yet answers a bare 404. That
            # is not "no such product".
            (404, None, "coord_unreachable"),
            # Two answers of coord's shared tenant check, for a token that does
            # not say which project it is for.
            (
                400,
                {
                    "error": "cannot resolve the caller's tenant (no tenant_id "
                    "claim and no coord.devices row)"
                },
                "coord_unreachable",
            ),
            (422, {"error": "tenant_ambiguous"}, "coord_unreachable"),
        ],
    )
    @pytest.mark.parametrize("device", [False, True], ids=["person", "device"])
    async def test_a_failed_read_is_could_not_read_on_every_route(
        self,
        coord: FakeCoord,
        store: ObjectStorageService,
        device: bool,
        status: int,
        body: dict[str, Any] | None,
        reason: str,
    ) -> None:
        async def fail(request: httpx.Request) -> None:
            raise _Answer(status, body)

        _answering(coord, fail)
        for path in ("", "/web", f"/web/files/{_hash(PNG)}"):
            response = await _get(path, device=device)
            assert response.status_code == 503, path
            assert _error(response)["error"] == "style_could_not_read"
            assert _error(response)["reason"] == reason
        assert _objects(store) == []

    async def test_coord_unreachable_is_could_not_read(self, coord: FakeCoord) -> None:
        async def down(request: httpx.Request) -> None:
            raise httpx.ConnectError("refused", request=request)

        coord.before = down
        for path in ("", "/web"):
            response = await _get(path)
            assert response.status_code == 503
            assert _error(response)["reason"] == "coord_unreachable"

    async def test_an_unknown_product_and_an_id_that_is_a_path(
        self, coord: FakeCoord
    ) -> None:
        response = await _get("/nope")
        assert response.status_code == 404
        assert _error(response)["error"] == "style_product_not_found"
        coord.requests.clear()
        for hostile in ("..%2Fsecrets", "a.b", "a%20b"):
            response = await _get(f"/{hostile}")
            assert response.status_code == 404, hostile
        assert coord.requests == []

    async def test_an_answer_for_another_tenant_is_refused_and_nothing_is_stored(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        """The device door takes the tenant from the token, which may name
        another project than the request does."""
        coord.add("web", files={"logo.png": PNG})
        for path in ("", "/web", f"/web/files/{_hash(PNG)}"):
            response = await _get(path, device=True, tenant=OTHER_TENANT)
            assert response.status_code == 503
            assert _error(response)["reason"] == "tenant_mismatch"
            assert "web" not in _error(response)["message"]
        # ... and when only the files answer is another tenant's.
        service = StyleService()

        async def switch(request: httpx.Request) -> None:
            if request.url.path.endswith("/files"):
                coord.tenant_id = OTHER_TENANT

        coord.before = switch
        response = await _get(f"/web/files/{_hash(PNG)}", service=service)
        assert _error(response)["reason"] == "tenant_mismatch"
        assert _objects(store) == []

    @pytest.mark.parametrize(
        ("change", "expected"),
        [
            ({"mirror": None}, {"mirror": "unknown", "name": "Qontinui"}),
            ({"name_source": "guessed"}, {"mirror": "current", "name": "Qontinui"}),
            ({"name": 7}, {"mirror": "current", "name": "odd"}),
            ({"commit_time": "once"}, {"mirror": "current", "name": "Qontinui"}),
        ],
        ids=lambda value: next(iter(value)) if isinstance(value, dict) else None,
    )
    async def test_one_odd_entry_is_listed_from_what_is_understood(
        self, coord: FakeCoord, change: dict[str, Any], expected: dict[str, str]
    ) -> None:
        coord.add("web")
        coord.add("odd")
        entry = coord.apps["odd"]["app"]
        entry["name"] = "Qontinui"
        entry.update(change)
        if change == {"mirror": None}:
            del entry["mirror"]
        response = await _get("")
        assert response.status_code == 200, response.text
        web, odd = response.json()["apps"]
        assert (web["app_id"], web["state"]) == ("web", "recorded")
        assert (odd["app_id"], odd["repo"]) == ("odd", "qontinui/odd")
        assert (odd["state"], odd["reason"]) == ("unreadable", "unparseable")
        assert odd["look"] is None
        assert {"mirror": odd["mirror"]["state"], "name": odd["name"]} == expected
        assert odd["name_source"] == ("repository" if "name" in change else "declared")
        # Its own page says the same.
        assert (await _get("/odd")).json()["app"] == odd

    async def test_a_repository_in_a_state_nobody_here_knows_hides_no_product(
        self, coord: FakeCoord
    ) -> None:
        coord.add("web")
        coord.unread = [{"repo": "qontinui/new", "state": "paused"}]
        body = (await _get("")).json()
        assert [a["app_id"] for a in body["apps"]] == ["web"]
        assert [(u["repo"], u["state"]) for u in body["unread"]] == [
            ("qontinui/new", "unreadable")
        ]

    async def test_a_recorded_product_without_its_look_is_not_recorded_to_the_reader(
        self, coord: FakeCoord
    ) -> None:
        coord.add("web")
        coord.apps["web"]["app"]["look"] = None
        (app,) = (await _get("")).json()["apps"]
        assert (app["state"], app["reason"]) == ("unreadable", "unparseable")

    async def test_a_style_whose_record_cannot_be_read_names_no_file(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        coord.add("web", files={"logo.png": PNG})
        coord.apps["web"]["compiled"]["media"][0]["category"] = "smells"
        product = (await _get("/web")).json()
        assert product["app"]["state"] == "unreadable"
        assert product["app"]["reason"] == "unparseable"
        assert product["app"]["look"] is None
        assert product["compiled"] is None
        file = await _get(f"/web/files/{_hash(PNG)}")
        assert file.status_code == 503
        assert _error(file)["reason"] == "unparseable"

    async def test_an_answer_that_never_ends_is_given_up(
        self,
        coord: FakeCoord,
        store: ObjectStorageService,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """httpx limits each wait for more bytes, not the whole answer."""
        monkeypatch.setattr(style_module, "READ_SECONDS", 0.05)
        monkeypatch.setattr(style_module, "FILES_READ_SECONDS", 0.05)
        coord.add("web", files={"logo.png": PNG})
        for endless in ("/project-style", "/app", "/files"):

            async def trickle(request: httpx.Request, end: str = endless) -> None:
                if request.url.path.endswith(end):
                    await asyncio.Event().wait()

            coord.before = trickle
            path = {
                "/project-style": "",
                "/app": "/web",
                "/files": f"/web/files/{_hash(PNG)}",
            }[endless]
            response = await asyncio.wait_for(_get(path), timeout=5)
            assert response.status_code == 503, endless
            assert _error(response)["error"] == "style_could_not_read"
            assert _error(response)["reason"] == "coord_unreachable"


class _Answer(Exception):
    def __init__(self, status: int, body: dict[str, Any] | None) -> None:
        self.response = (
            httpx.Response(status, text="nope")
            if body is None
            else httpx.Response(status, json=body)
        )


def _answering(
    coord: FakeCoord, hook: Callable[[httpx.Request], Awaitable[None]]
) -> None:
    """Let ``hook`` answer instead of ``coord`` by raising an :class:`_Answer`."""
    original = type(coord).__call__

    class Answering(type(coord)):  # type: ignore[misc]
        async def __call__(self, request: httpx.Request) -> httpx.Response:
            try:
                return await original(self, request)
            except _Answer as answer:
                return answer.response

    coord.before = hook
    coord.__class__ = Answering


class TestFiles:
    async def test_a_named_file_is_a_download_that_cannot_run(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        """An SVG with a script: served as the file it is, and never as a page."""
        coord.add("web", files={"public/media/brand/logo.svg": SVG})
        response = await _get(f"/web/files/{_hash(SVG)}")
        assert response.status_code == 200
        assert response.content == SVG
        headers = response.headers
        assert headers["Content-Type"] == "image/svg+xml"
        assert headers["X-Content-Type-Options"] == "nosniff"
        assert headers["Content-Security-Policy"] == "default-src 'none'; sandbox"
        assert headers["Content-Disposition"].startswith(
            'attachment; filename="logo.svg"'
        )
        assert headers["Cache-Control"] == "private, no-store"
        assert headers["Content-Length"] == str(len(SVG))

    async def test_the_second_read_comes_from_the_store(
        self, coord: FakeCoord, store: ObjectStorageService, tmp_path: Path
    ) -> None:
        coord.add("web", files={"logo.png": PNG})
        for _ in range(2):
            assert (await _get(f"/web/files/{_hash(PNG)}")).content == PNG
        assert coord.file_reads() == [[_hash(PNG)]]
        h = _hash(PNG)
        assert _in_store(tmp_path) == {f"project-style/{TENANT}/sha256/{h[:2]}/{h}.png"}

    async def test_a_hash_the_manifest_no_longer_names_is_gone_though_it_is_stored(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        coord.add("web", files={"logo.png": PNG})
        assert (await _get(f"/web/files/{_hash(PNG)}")).status_code == 200
        coord.add("web", files={"logo.png": JPEG})
        response = await _get(f"/web/files/{_hash(PNG)}")
        assert response.status_code == 404
        assert _error(response)["error"] == "style_file_not_named"
        assert len(_objects(store)) == 1, "the bytes are still there"

    async def test_another_tenants_file_is_not_named_whoever_stored_it(
        self, coord: FakeCoord, store: ObjectStorageService, tmp_path: Path
    ) -> None:
        coord.tenant_id = OTHER_TENANT
        coord.add("theirs", files={"logo.png": PNG})
        got = await _get(f"/theirs/files/{_hash(PNG)}", tenant=OTHER_TENANT)
        assert got.status_code == 200

        mine = FakeCoord()
        mine.add("web", files={"photo.jpg": JPEG})
        coord.__dict__.update(mine.__dict__)
        response = await _get(f"/web/files/{_hash(PNG)}")
        assert response.status_code == 404
        assert _error(response)["error"] == "style_file_not_named"
        # Naming the hash does not reach it either: coord holds no such bytes
        # for this tenant, and the other tenant's copy has another key.
        coord.add("web", compiled=_compiled({"photo.png": JPEG}, photo_png=_hash(PNG)))
        coord.refused[("web", _hash(PNG))] = "hash_mismatch"
        response = await _get(f"/web/files/{_hash(PNG)}")
        assert response.status_code == 404
        assert _error(response)["reason"] == "hash_mismatch"
        assert all(str(OTHER_TENANT) in key for key in _in_store(tmp_path))

    @pytest.mark.parametrize(
        ("path", "data"),
        [
            ("logo.png", JPEG),
            ("logo.png", b"<html><script>alert(1)</script></html>"),
            ("logo.svg", b"<html><svg></svg></html>"),
            ("video/intro.json", b'{"v": "5.5"}'),
            ("font.woff2", b"\x00\x01\x00\x00true type"),
        ],
    )
    async def test_bytes_that_contradict_the_name_are_neither_served_nor_stored(
        self, coord: FakeCoord, store: ObjectStorageService, path: str, data: bytes
    ) -> None:
        coord.add("web", files={path: data})
        response = await _get(f"/web/files/{_hash(data)}")
        assert response.status_code == 404
        assert _error(response)["error"] == "style_file_not_shown"
        assert _error(response)["reason"] == "not_media"
        assert _objects(store) == []

    async def test_bytes_that_are_not_the_named_hash_are_refused(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        coord.add("web", files={"logo.png": PNG})
        coord.files["web"][_hash(PNG)] = PNG + b"changed"
        response = await _get(f"/web/files/{_hash(PNG)}")
        assert _error(response)["reason"] == "hash_mismatch"
        assert _objects(store) == []

    async def test_a_refused_file_says_why_and_is_not_asked_for_on_every_view(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        now = [0.0]
        service = StyleService(clock=lambda: now[0])
        coord.add("web", files={"logo.png": PNG})
        coord.refused[("web", _hash(PNG))] = "lfs_pointer"
        for _ in range(3):
            response = await _get(f"/web/files/{_hash(PNG)}", service=service)
            assert response.status_code == 404
            assert _error(response)["error"] == "style_file_not_shown"
            assert _error(response)["reason"] == "lfs_pointer"
        assert len(coord.file_reads()) == 1
        # Once the refusal is old, coord is asked again.
        now[0] = 61.0
        coord.refused.clear()
        got = await _get(f"/web/files/{_hash(PNG)}", service=service)
        assert got.content == PNG

    async def test_no_proxy_or_middleware_packs_the_bytes_again(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        from starlette.middleware.gzip import GZipMiddleware

        big = PNG + b"a" * 4096
        coord.add("web", files={"logo.png": big})
        app = _app()
        app.add_middleware(GZipMiddleware, minimum_size=500)
        async with _client(app) as client:
            response = await client.get(
                f"{API}/web/files/{_hash(big)}", headers={"Accept-Encoding": "gzip"}
            )
        assert response.headers["Content-Encoding"] == "identity"
        assert response.headers["Content-Length"] == str(len(big))
        assert response.content == big

    async def test_a_hash_in_capital_letters_is_the_same_hash(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        """coord lowers it, and refuses a request that does not."""
        coord.add("web", files={"logo.png": PNG, "photo.jpg": JPEG})
        document = coord.apps["web"]["compiled"]
        document["media"][0]["sha256"] = _hash(PNG).upper()
        coord.apps["web"]["app"]["logo"] = {
            "path": "logo.png",
            "sha256": _hash(PNG).upper(),
        }
        product = (await _get("/web")).json()
        assert product["app"]["logo"]["sha256"] == _hash(PNG)
        for data in (JPEG, PNG):
            response = await _get(f"/web/files/{_hash(data)}")
            assert response.content == data
        asked = [h for read in coord.file_reads() for h in read]
        assert set(asked) == {_hash(PNG), _hash(JPEG)}

    async def test_a_hash_that_is_none_stops_no_other_file(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        coord.add("web", files={"logo.png": PNG, "photo.jpg": JPEG})
        coord.apps["web"]["compiled"]["media"][1]["sha256"] = "photo"
        assert (await _get(f"/web/files/{_hash(PNG)}")).content == PNG
        assert coord.file_reads() == [[_hash(PNG)]]
        response = await _get("/web/files/photo")
        assert _error(response)["error"] == "style_file_not_named"

    async def test_a_file_coord_says_is_not_declared_is_not_named(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        coord.add("web", files={"logo.png": PNG})
        coord.files["web"].clear()
        response = await _get(f"/web/files/{_hash(PNG)}")
        assert response.status_code == 404
        assert _error(response)["error"] == "style_file_not_named"
        assert "reason" not in _error(response)

    @pytest.mark.parametrize(
        ("other", "reason"),
        [
            ({"state": "no_mirror", "reason": "not_registered"}, "not_registered"),
            ({"state": "unreadable", "reason": "bad_json"}, "bad_json"),
            ({"state": "unreadable", "reason": None}, "unreadable"),
            # It reads another version of the product, which may name others.
            ({"commit": "d" * 40}, "other_version"),
        ],
    )
    async def test_a_coord_that_knows_the_product_less_well_decides_about_no_file(
        self,
        coord: FakeCoord,
        store: ObjectStorageService,
        other: dict[str, Any],
        reason: str,
    ) -> None:
        """One server of coord answers for the product and another for its files.
        The second says "not declared" of everything it cannot look up."""
        coord.add("web", files={"logo.png": PNG})
        known, files = copy.deepcopy(coord.apps["web"]), dict(coord.files["web"])

        async def elsewhere(request: httpx.Request) -> None:
            if request.url.path.endswith("/files"):
                coord.apps["web"]["app"].update(other)
                coord.files["web"].clear()

        coord.before = elsewhere
        service = StyleService()
        response = await _get(f"/web/files/{_hash(PNG)}", service=service)
        assert response.status_code == 503
        assert _error(response)["error"] == "style_could_not_read"
        assert _error(response)["reason"] == reason
        # Nothing of it is kept: the next request is answered by the first.
        coord.before = None
        coord.apps["web"], coord.files["web"] = known, files
        got = await _get(f"/web/files/{_hash(PNG)}", service=service)
        assert got.content == PNG

    async def test_a_file_of_another_size_than_recorded_is_refused_once(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        coord.add("web", files={"logo.png": PNG})
        coord.apps["web"]["compiled"]["media"][0]["bytes"] = 7
        service = StyleService()
        for _ in range(2):
            response = await _get(f"/web/files/{_hash(PNG)}", service=service)
            assert _error(response)["reason"] == "hash_mismatch"
        assert len(coord.file_reads()) == 1

    async def test_a_damaged_copy_in_the_store_is_replaced(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        coord.add("web", files={"logo.png": PNG})
        assert (await _get(f"/web/files/{_hash(PNG)}")).content == PNG
        (object_path,) = _objects(store)
        object_path.write_bytes(PNG[:5])
        assert (await _get(f"/web/files/{_hash(PNG)}")).content == PNG
        assert object_path.read_bytes() == PNG

    async def test_a_large_animation_is_refused_unread_and_off_the_event_loop(
        self,
        coord: FakeCoord,
        store: ObjectStorageService,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        small = b'{"v": "5.5", "layers": []}'
        large = small + b" " * 200
        monkeypatch.setattr(style_module, "ANIMATION_MAX_BYTES", len(small))
        parsed: list[tuple[int, threading.Thread]] = []
        real = json.loads

        def loads(data: Any, **kwargs: Any) -> Any:
            if isinstance(data, bytes):
                parsed.append((len(data), threading.current_thread()))
            return real(data, **kwargs)

        monkeypatch.setattr(
            style_module, "json", SimpleNamespace(loads=loads, dumps=json.dumps)
        )
        coord.add("web", files={"video/a.json": small, "video/b.json": large})
        assert (await _get(f"/web/files/{_hash(small)}")).content == small
        response = await _get(f"/web/files/{_hash(large)}")
        assert response.status_code == 404
        assert _error(response)["reason"] == "too_large"
        assert [size for size, _ in parsed] == [len(small)]
        assert all(t is not threading.current_thread() for _, t in parsed)
        assert kind_of(large) is None


class TestWhatIsRemembered:
    """One service for all projects: what it keeps, for whom and for how long."""

    async def test_two_projects_with_a_product_of_one_name_read_their_own(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        service = StyleService()
        mine = {"logo.png": PNG}
        theirs = {"photo.jpg": JPEG}
        for tenant, files in ((TENANT, mine), (OTHER_TENANT, theirs)):
            coord.tenant_id = tenant
            coord.add("web", files=files)
            product = await _get("/web", service=service, tenant=tenant)
            assert product.json()["tenant_id"] == str(tenant)
            assert [m["path"] for m in product.json()["compiled"]["media"]] == list(
                files
            )
        # Both are remembered now, and neither names the other's file.
        coord.requests.clear()
        for tenant, data in ((TENANT, JPEG), (OTHER_TENANT, PNG)):
            response = await _get(
                f"/web/files/{_hash(data)}", service=service, tenant=tenant
            )
            assert response.status_code == 404
            assert _error(response)["error"] == "style_file_not_named"
        assert coord.requests == []

    async def test_a_product_is_read_again_after_twenty_seconds(
        self, coord: FakeCoord
    ) -> None:
        now = [0.0]
        service = StyleService(clock=lambda: now[0])
        coord.add("web", files={"logo.png": PNG})
        for at, reads in ((0.0, 1), (19.9, 1), (20.0, 2)):
            now[0] = at
            assert (await _get("/web", service=service)).status_code == 200
            assert len(coord.requests) == reads, at

    async def test_only_so_many_products_are_remembered_the_oldest_goes(
        self, coord: FakeCoord, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(style_module, "APP_CACHE_MAX", 2)
        service = StyleService(clock=lambda: 0.0)
        for app_id in ("a", "b", "c"):
            coord.add(app_id)
            await _get(f"/{app_id}", service=service)
        assert [key[2] for key in service._apps] == ["b", "c"]
        coord.requests.clear()
        for app_id in ("b", "c", "a"):
            await _get(f"/{app_id}", service=service)
        assert [r.url.params["app_id"] for r in coord.requests] == ["a"]

    async def test_a_refusal_ends_with_the_version_it_was_about(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        now = [0.0]
        service = StyleService(clock=lambda: now[0])
        coord.add("web", files={"logo.png": PNG})
        coord.refused[("web", _hash(PNG))] = "lfs_pointer"
        response = await _get(f"/web/files/{_hash(PNG)}", service=service)
        assert _error(response)["reason"] == "lfs_pointer"
        # The repository has the file itself a moment later, in a new commit.
        coord.refused.clear()
        coord.apps["web"]["app"]["commit"] = "d" * 40
        now[0] = 21.0
        got = await _get(f"/web/files/{_hash(PNG)}", service=service)
        assert got.content == PNG

    async def test_a_reader_who_leaves_takes_the_answer_from_nobody(
        self, coord: FakeCoord
    ) -> None:
        coord.add("web")
        reached, release = asyncio.Event(), asyncio.Event()

        async def slow(request: httpx.Request) -> None:
            reached.set()
            await release.wait()

        coord.before = slow
        service = StyleService()
        source = OperatorStyleSource(TENANT)
        leaves, stays = (
            asyncio.create_task(service.product(source, TENANT, "web"))
            for _ in range(2)
        )
        await reached.wait()
        leaves.cancel()
        await asyncio.wait({leaves})
        assert leaves.cancelled()
        release.set()
        assert (await stays).app.app_id == "web"
        assert len(coord.requests) == 1


class TestTheStoreFills:
    async def test_all_missing_files_are_fetched_together_the_asked_one_first(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        files = {f"images/{i:02}.png": PNG + bytes([i]) for i in range(20)}
        files["design/sources/a.png"] = PNG + b"original"
        coord.add("web", files=files)
        # coord stops several files together at a size and names the rest.
        coord.together_max = 10 * (len(PNG) + 1)
        asked = _hash(files["images/17.png"])
        service = StyleService()
        assert (await _get(f"/web/files/{asked}", service=service)).status_code == 200
        await _idle(service)
        reads = coord.file_reads()
        assert reads[0][0] == asked
        assert reads[-1][-1] == _hash(files["design/sources/a.png"]), "shipped first"
        assert len(_objects(store)) == 21
        # Every other file is there already: no page view asks coord again.
        for data in files.values():
            got = await _get(f"/web/files/{_hash(data)}", service=service)
            assert got.content == data
        assert coord.file_reads() == reads

    async def test_many_readers_share_one_fetch_and_one_read_of_the_product(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        files = {f"images/{i}.png": PNG + bytes([i]) for i in range(8)}
        coord.add("web", files=files)
        service = StyleService()
        async with _client(_app(service=service)) as client:
            got = await asyncio.gather(
                *(
                    client.get(f"{API}/web/files/{_hash(data)}")
                    for data in files.values()
                )
            )
        assert [r.content for r in got] == list(files.values())
        assert len(coord.file_reads()) == 1
        assert coord.paths().count("/coord/project-style/app") == 1

    async def test_a_file_that_takes_long_says_it_is_still_loading(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        coord.add("web", files={"logo.png": PNG})
        release = asyncio.Event()

        async def slow(request: httpx.Request) -> None:
            if request.url.path.endswith("/files"):
                await release.wait()

        coord.before = slow
        service = StyleService(file_wait_seconds=0.05)
        for _ in range(2):
            response = await _get(f"/web/files/{_hash(PNG)}", service=service)
            assert response.status_code == 503
            assert _error(response)["error"] == "style_file_still_loading"
            assert response.headers["Retry-After"] == "3"
        release.set()
        await _idle(service)
        got = await _get(f"/web/files/{_hash(PNG)}", service=service)
        assert got.content == PNG
        assert len(coord.file_reads()) == 1, "one fetch, however many asked"

    async def test_a_fetch_that_fails_is_told_and_then_tried_again(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        coord.add("web", files={"logo.png": PNG, "other.png": PNG + b"2"})

        async def down(request: httpx.Request) -> None:
            if request.url.path.endswith("/files"):
                raise httpx.ReadTimeout("slow", request=request)

        coord.before = down
        service = StyleService()
        response = await _get(f"/web/files/{_hash(PNG)}", service=service)
        assert response.status_code == 503
        assert _error(response)["error"] == "style_could_not_read"
        coord.before = None
        got = await _get(f"/web/files/{_hash(PNG)}", service=service)
        assert got.content == PNG

    async def test_a_store_that_does_not_keep_the_file_is_not_a_missing_file(
        self,
        coord: FakeCoord,
        store: ObjectStorageService,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        coord.add("web", files={"logo.png": PNG})

        def refuse(**_: Any) -> None:
            raise OSError("disk full")

        monkeypatch.setattr(store.backend, "upload_file", refuse)
        response = await _get(f"/web/files/{_hash(PNG)}")
        assert response.status_code == 503
        assert _error(response)["reason"] == "storage_unavailable"

    async def test_a_store_that_does_not_answer_is_told_without_the_key(
        self,
        coord: FakeCoord,
        store: ObjectStorageService,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        coord.add("web", files={"logo.png": PNG})
        assert (await _get(f"/web/files/{_hash(PNG)}")).status_code == 200

        def refused(key: str) -> bool:
            raise ConnectionError(f"no connection for {key}")

        def vanished(key: str) -> dict[str, Any]:
            raise HTTPException(404, detail=f"File not found: {key}")

        def unopened(key: str) -> Any:
            raise HTTPException(404, detail=f"File not found: {key}")

        for name, failure in (
            ("file_exists", refused),
            ("get_file_metadata", vanished),
            ("open_stream", unopened),
        ):
            with monkeypatch.context() as broken:
                broken.setattr(store.backend, name, failure)
                response = await _get(f"/web/files/{_hash(PNG)}")
            assert response.status_code == 503, name
            assert _error(response)["error"] == "style_could_not_read"
            assert _error(response)["reason"] == "storage_unavailable"
            assert _hash(PNG) not in response.text
            assert "project-style/" not in response.text

    async def test_coord_answering_none_of_the_files_is_not_asked_for_ever(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        coord.add("web", files={"logo.png": PNG, "photo.jpg": JPEG})

        async def none(request: httpx.Request) -> None:
            if request.url.path.endswith("/files"):
                if len(coord.file_reads()) > 5:
                    raise httpx.ConnectError("asked for ever", request=request)
                raise _Answer(
                    200,
                    {
                        "tenant_id": str(TENANT),
                        "app": coord.apps["web"]["app"],
                        "files": {},
                        "remaining": [_hash(PNG), _hash(JPEG)],
                    },
                )

        _answering(coord, none)
        response = await _get(f"/web/files/{_hash(PNG)}")
        assert response.status_code == 503
        assert _error(response)["reason"] == "unparseable"
        assert len(coord.file_reads()) == 1

    async def test_at_most_three_answers_are_read_and_held_at_one_time(
        self,
        coord: FakeCoord,
        store: ObjectStorageService,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """An answer may be 22 MB. Each product needs two, so that one which has
        its first waits for its turn to read the second."""
        names = [f"app{i}" for i in range(9)]
        first = {}
        for i, name in enumerate(names):
            files = {f"{n}.png": PNG + bytes([i, n]) for n in range(20)}
            coord.add(name, files=files)
            first[name] = _hash(files["0.png"])

        held: weakref.WeakSet[Any] = weakref.WeakSet()
        reading = 0
        most_read = most_held = 0
        real = style_module._read

        class Marked:
            """Inside the answer, because a dict takes no weak reference."""

        async def read(
            read: Any, tenant_id: UUID, *, seconds: float | None = None
        ) -> dict[str, Any]:
            nonlocal reading, most_read, most_held
            if seconds is None:
                return await real(read, tenant_id)
            reading += 1
            most_read = max(most_read, reading)
            await asyncio.sleep(0.01)
            answer = await real(read, tenant_id, seconds=seconds)
            reading -= 1
            mark = Marked()
            held.add(mark)
            most_held = max(most_held, len(held))
            return {**answer, "mark": mark}

        monkeypatch.setattr(style_module, "_read", read)
        service = StyleService()
        got = await asyncio.gather(
            *(
                _get(f"/{name}/files/{sha256}", service=service)
                for name, sha256 in first.items()
            )
        )
        assert {r.status_code for r in got} == {200}
        await _idle(service)
        assert len(coord.file_reads()) == 2 * len(names)
        assert most_read == 3, "three at a time, and no fewer"
        assert most_held <= 3
        assert len(held) == 0

    async def test_a_failed_fetch_keeps_no_answer_behind(
        self, coord: FakeCoord, store: ObjectStorageService
    ) -> None:
        """What it says is remembered; the frames it came through held it all."""
        coord.add("web", files={"logo.png": PNG})

        async def down(request: httpx.Request) -> None:
            if request.url.path.endswith("/files"):
                raise httpx.ReadTimeout("slow", request=request)

        coord.before = down
        service = StyleService()
        await _get(f"/web/files/{_hash(PNG)}", service=service)
        (fill,) = service._fills.values()
        outcome = fill.outcomes[_hash(PNG)].result()
        assert outcome is not None
        assert outcome.__cause__ is None
        assert outcome.__context__ is None


async def _idle(service: StyleService) -> None:
    for fill in service._fills.values():
        await asyncio.wait({fill.task}, timeout=5)
        assert fill.task.done()


class TestKindOf:
    @pytest.mark.parametrize(
        ("name", "data"),
        [
            ("a.png", PNG),
            ("a.jpeg", JPEG),
            ("a.jpg", JPEG),
            ("a.gif", b"GIF89a..."),
            ("a.webp", b"RIFF\x00\x00\x00\x00WEBPVP8 "),
            ("a.avif", b"\x00\x00\x00\x1cftypmif1\x00\x00\x00\x00mif1avif"),
            ("a.svg", SVG),
            ("a.svg", b'\xef\xbb\xbf<!DOCTYPE svg [<!ENTITY a "b">]>\n<svg/>'),
            ("a.svg", b'<svg:svg xmlns:svg="x"></svg:svg>'),
            ("a.ico", b"\x00\x00\x01\x00\x01\x00"),
            ("a.icns", b"icns\x00\x00"),
            ("a.mp4", b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isommp42"),
            ("a.webm", b"\x1a\x45\xdf\xa3\x01\x42\x82\x84webm"),
            ("video/a.json", b'{"v": "5.5", "layers": []}'),
            ("a.woff2", b"wOF2...."),
            ("a.woff", b"wOFF...."),
            ("a.ttf", b"\x00\x01\x00\x00...."),
            ("a.otf", b"OTTO...."),
            # An .otf may hold TrueType outlines.
            ("a.otf", b"\x00\x01\x00\x00...."),
        ],
    )
    async def test_every_kind_is_known_by_its_bytes(
        self, name: str, data: bytes
    ) -> None:
        kind = kind_of(data)
        assert kind in kinds_for(name)
        assert kind in CONTENT_TYPES

    @pytest.mark.parametrize(
        "data",
        [
            b"",
            b"SECRET=1\n",
            b"fn main() {}",
            b'{"name": "x"}',
            b"[1]",
            b"<html><svg/></html>",
            b"<svgx/>",
            b"<!-- never closed <svg/>",
            b"\x00\x00\x00\x18ftypqt  \x00\x00\x02\x00",
            b"\x1a\x45\xdf\xa3\x01\x42\x82\x88matroska",
            b"version https://git-lfs.github.com/spec/v1\noid sha256:ab",
        ],
    )
    async def test_everything_else_is_not_media(self, data: bytes) -> None:
        assert kind_of(data) is None

    async def test_a_name_off_the_list_has_no_kind(self) -> None:
        for name in ("a.html", ".env", "png", ".png", "src/main.rs", "a.pdf"):
            assert kinds_for(name) == (), name
