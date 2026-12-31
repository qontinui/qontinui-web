"""The machine dispatch-role proxy — its wire body, its gate and its refusals.

Plan ``2026-10-02-fleet-machine-roles-workhorse-bench-ci-node`` Phase 6
(minimal). Two routes under ``/api/v1/operations``:

* ``GET /fleet/dispatch-roles`` — every machine's role, passed through
* ``PUT /fleet/dispatch-role``  — set one machine's role (operator-only)

The properties pinned here:

1. **The write is operator-only at THIS tier**, before any coord call — coord
   re-checks (§D9), but a proxy forwarding any member's write would make coord
   the only gate.
2. **The write body is CLOSED**: exactly one machine key, no client-asserted
   author, one of the three roles (or `bench`, the legacy spelling of
   `testbed`, forwarded verbatim).
3. **Coord's typed refusals survive the hop as STRUCTURED objects** with
   coord's own status — ``last_open_lane`` and ``no_agent_host`` call for
   different operator actions (one admits Force, the other does not), so the
   console must be able to tell them apart without parsing a string.
4. **A failed READ keeps its status**, so the browser renders UNKNOWN rather
   than "every machine unassigned".
"""

from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

TEST_TENANT_ID = uuid4()
API_PREFIX = "/api/v1/operations"
READ_ROUTE = f"{API_PREFIX}/fleet/dispatch-roles"
WRITE_ROUTE = f"{API_PREFIX}/fleet/dispatch-role"

TEST_BEARER = "test-cognito-access-token"
DEVICE_ID = "3e7e4b04-75de-4efb-b718-c8ce8fcf7b17"


def _build_test_app() -> FastAPI:
    from app.api.deps import get_current_active_user_async
    from app.api.v1.endpoints import operations as operations_module
    from app.api.v1.endpoints.operations import (
        get_tenant_id,
        require_coord_tenant_admin,
    )
    from app.api.v1.endpoints.operations import router as operations_router

    test_app = FastAPI()
    mock_user = MagicMock()
    mock_user.id = uuid4()
    mock_user.is_active = True
    test_app.dependency_overrides[get_current_active_user_async] = lambda: mock_user

    async def _tenant_override() -> UUID:
        # `async def` is load-bearing: `_tenant_headers` reads the bearer out
        # of a ContextVar a sync dependency's worker thread would not reach.
        operations_module._caller_bearer.set(TEST_BEARER)
        return TEST_TENANT_ID

    from app.api.deps import get_async_db

    async def _db_override():
        db = MagicMock()
        db.scalar = AsyncMock(return_value=getattr(test_app, "fake_machine", None))
        yield db

    test_app.dependency_overrides[get_async_db] = _db_override
    test_app.dependency_overrides[get_tenant_id] = _tenant_override
    test_app.dependency_overrides[require_coord_tenant_admin] = _tenant_override
    test_app.include_router(operations_router, prefix="/api/v1/operations")
    return test_app


@pytest.fixture()
def auth_client() -> TestClient:
    return TestClient(_build_test_app())


def _mock_response(status_code: int = 200, json_data=None, text: str = "") -> MagicMock:
    resp = MagicMock(spec=httpx.Response)
    resp.status_code = status_code
    resp.json.return_value = json_data
    resp.text = text or (str(json_data) if json_data is not None else "")
    resp.content = (resp.text or "").encode()
    return resp


def _patch_httpx():
    return patch("app.api.v1.endpoints.operations.httpx.AsyncClient")


def _configure_mock_client(MockClient, mock_instance):
    mock_instance.__aenter__ = AsyncMock(return_value=mock_instance)
    mock_instance.__aexit__ = AsyncMock(return_value=False)
    MockClient.return_value = mock_instance


# ---------------------------------------------------------------------------
# GET /fleet/dispatch-roles
# ---------------------------------------------------------------------------


class TestReadRoles:
    # Both spellings: during the rename coord may serve either, and the read
    # path must stay untyped (passed through), never validated against ours.
    @pytest.mark.parametrize("no_lanes_role", ["testbed", "bench"])
    def test_proxies_coords_read_untouched(
        self, auth_client: TestClient, no_lanes_role: str
    ):
        # Coord's `DispatchRolesResponse` (qontinui-coord#3015
        # dispatch_role_routes.rs), including the fields added after the
        # draft: `roster_truncated`, `not_registered` lanes and a redacted
        # operator email for a non-admin reader.
        not_registered = {
            "effective": "not_registered",
            "role": "not_registered",
            "drain": {
                "state": "none",
                "until": None,
                "reason": None,
                "drained_by": None,
                "drained_devices": 0,
                "total_devices": 0,
            },
        }
        body = {
            "state": "known",
            "as_of": "2026-10-08T10:00:00Z",
            "detail": None,
            "roles_table": "present",
            "machines": [
                {
                    "kind": "ci_host",
                    "machine_key": "/dell-2020",
                    "device_id": None,
                    "ci_host_name": "dell-2020",
                    "name": "dell-2020",
                    "registration": "assigned_not_registered",
                    "device_ids": [],
                    "last_seen_at": None,
                    "heartbeat_fresh": False,
                    "assignment": "assigned",
                    "role": {
                        "dispatch_role": "ci_node",
                        "reason": "remote CI box",
                        "version": 1,
                        "updated_by": "[redacted]",
                        "updated_at": "2026-10-08T10:00:00Z",
                    },
                    "behaves_as": "ci_node",
                    "suggestion": None,
                    "suggestion_basis": "assigned",
                    "lanes": {"agent": not_registered, "ci": not_registered},
                    "pre_change_sessions": {
                        "state": "not_applicable",
                        "count": None,
                        "start_unrecorded": None,
                    },
                    "a_field_a_newer_coord_adds": True,
                },
                {
                    "kind": "workstation",
                    "device_id": DEVICE_ID,
                    "name": "monster",
                    "assignment": "assigned",
                    "role": {"dispatch_role": no_lanes_role, "version": 1},
                    "behaves_as": no_lanes_role,
                },
            ],
            "older_machines_omitted": 0,
            "unidentifiable_ci_runner_rows": 0,
            "roster_truncated": True,
            "suggestion_rule": {"otherwise": "workhorse"},
            "pre_change_sessions_note": "upper bound",
            "not_served": {"linked_ci_hosts": "x", "trust_tier": "y"},
        }
        with _patch_httpx() as MockClient:
            mock_instance = MagicMock()
            mock_instance.get = AsyncMock(return_value=_mock_response(200, body))
            _configure_mock_client(MockClient, mock_instance)
            resp = auth_client.get(READ_ROUTE)

        assert resp.status_code == 200
        assert mock_instance.get.call_args[0][0].endswith("/coord/fleet/dispatch-roles")
        # The bearer rides along, so coord scopes the read to the operator.
        headers = mock_instance.get.call_args.kwargs["headers"]
        assert headers["Authorization"] == f"Bearer {TEST_BEARER}"
        # No response_model: nothing here filters a field coord adds.
        assert resp.json() == body

    @pytest.mark.parametrize("status", [404, 500])
    def test_a_failed_read_keeps_its_status(self, auth_client: TestClient, status):
        # The status is what lets the browser render UNKNOWN rather than
        # "every machine unassigned" (= every machine a workhorse).
        with _patch_httpx() as MockClient:
            mock_instance = MagicMock()
            mock_instance.get = AsyncMock(
                return_value=_mock_response(status, None, text="nope")
            )
            _configure_mock_client(MockClient, mock_instance)
            resp = auth_client.get(READ_ROUTE)
        assert resp.status_code == status

    def test_an_unreachable_coord_is_a_502(self, auth_client: TestClient):
        with _patch_httpx() as MockClient:
            mock_instance = MagicMock()
            mock_instance.get = AsyncMock(side_effect=httpx.ConnectError("refused"))
            _configure_mock_client(MockClient, mock_instance)
            resp = auth_client.get(READ_ROUTE)
        assert resp.status_code == 502


# ---------------------------------------------------------------------------
# PUT /fleet/dispatch-role
# ---------------------------------------------------------------------------


def _put(client: TestClient, payload: dict, coord_resp: MagicMock | None = None):
    with _patch_httpx() as MockClient:
        mock_instance = MagicMock()
        mock_instance.put = AsyncMock(
            return_value=coord_resp
            or _mock_response(200, {"dispatch_role": payload.get("dispatch_role")})
        )
        _configure_mock_client(MockClient, mock_instance)
        resp = client.put(WRITE_ROUTE, json=payload)
        return resp, mock_instance


class TestWriteBody:
    def test_device_keyed_write_sends_exactly_coords_fields(
        self, auth_client: TestClient
    ):
        resp, mock_instance = _put(
            auth_client,
            {
                "device_id": DEVICE_ID,
                "dispatch_role": "testbed",
                "reason": " rebuild ",
            },
        )
        assert resp.status_code == 200
        assert mock_instance.put.call_args[0][0].endswith("/coord/fleet/dispatch-role")
        sent = mock_instance.put.call_args.kwargs["json"]
        assert sent == {
            "device_id": DEVICE_ID,
            "dispatch_role": "testbed",
            "reason": "rebuild",
            "force": False,
        }

    def test_host_keyed_write_for_an_unregistered_machine(
        self, auth_client: TestClient
    ):
        # dell-2020 / dell-2024 are not registered in coord (plan §0a): the
        # role is written against the host name and applies when a runner
        # registers under it.
        resp, mock_instance = _put(
            auth_client,
            {
                "ci_host_name": " dell-2020 ",
                "dispatch_role": "ci_node",
                "reason": "remote CI box",
                "force": True,
            },
        )
        assert resp.status_code == 200
        sent = mock_instance.put.call_args.kwargs["json"]
        assert sent == {
            "ci_host_name": "dell-2020",
            "dispatch_role": "ci_node",
            "reason": "remote CI box",
            "force": True,
        }

    @pytest.mark.parametrize("role", ["testbed", "bench"])
    def test_both_spellings_of_the_no_lanes_role_are_forwarded_verbatim(
        self, auth_client: TestClient, role: str
    ):
        """``testbed`` is the name; ``bench`` is its legacy input spelling.

        Plan Amendment 2026-10-10 A2/A6. Neither is rewritten into the other:
        coord is the authority on spelling while the rename is in flight (a
        coord predating it refuses ``testbed``; one carrying it parses both),
        so the proxy forwards what the client sent.
        """
        resp, mock_instance = _put(
            auth_client,
            {"device_id": DEVICE_ID, "dispatch_role": role, "reason": "ui testing"},
        )
        assert resp.status_code == 200
        assert mock_instance.put.call_args.kwargs["json"]["dispatch_role"] == role

    @pytest.mark.parametrize(
        "payload",
        [
            # near-spellings of testbed are typos, not aliases
            {"device_id": DEVICE_ID, "dispatch_role": "Testbed", "reason": "r"},
            {"device_id": DEVICE_ID, "dispatch_role": "test_bed", "reason": "r"},
            # neither key
            {"dispatch_role": "testbed", "reason": "r"},
            # both keys
            {
                "device_id": DEVICE_ID,
                "ci_host_name": "dell-2020",
                "dispatch_role": "testbed",
                "reason": "r",
            },
            # a role the table CHECK does not admit
            {"device_id": DEVICE_ID, "dispatch_role": "unassigned", "reason": "r"},
            # blank reason
            {"device_id": DEVICE_ID, "dispatch_role": "testbed", "reason": "   "},
            # missing reason
            {"device_id": DEVICE_ID, "dispatch_role": "testbed"},
            # a client-asserted author
            {
                "device_id": DEVICE_ID,
                "dispatch_role": "testbed",
                "reason": "r",
                "updated_by": "someone-else@example.com",
            },
            # the device-list spelling, which coord's CI-host key never uses
            {
                "ci_host_name": "gh-runner-msi-wsl",
                "dispatch_role": "testbed",
                "reason": "r",
            },
            # whitespace inside a host name (mdroles_01's CHECK)
            {"ci_host_name": "dell 2020", "dispatch_role": "testbed", "reason": "r"},
        ],
    )
    def test_malformed_bodies_never_reach_coord(
        self, auth_client: TestClient, payload: dict
    ):
        resp, mock_instance = _put(auth_client, payload)
        assert resp.status_code == 422
        assert mock_instance.put.await_count == 0


class TestWriteAnswerPassesThrough:
    def test_null_live_sessions_and_unapplied_effects_arrive_untouched(
        self, auth_client: TestClient
    ):
        # A `ci_host_name` write: coord measures no sessions there and says so
        # with `null`, which must not be coerced to 0 on the way through.
        answer = {
            "changed": True,
            "machine_key": "/dell-2020",
            "previous_role": None,
            "dispatch_role": "ci_node",
            "version": 1,
            "forced_over": [],
            "lanes": {"agent": "closed", "ci": "open"},
            "applies_to": "new dispatch only",
            "live_sessions_on_machine": None,
            "effects_not_applied": [
                {"effect": "github_routing_labels", "plan_phase": 4, "detail": "x"},
                {"effect": "linked_ci_host_fanout", "plan_phase": 3, "detail": "y"},
            ],
            "linked_ci_hosts": "not served",
        }
        resp, _ = _put(
            auth_client,
            {"ci_host_name": "dell-2020", "dispatch_role": "ci_node", "reason": "r"},
            coord_resp=_mock_response(200, answer),
        )
        assert resp.status_code == 200
        # Coord's body is untouched; the only addition is the web-side
        # `ci_node_republish` outcome (a CI-host role has nothing to republish).
        extra = resp.json()
        assert extra.pop("ci_node_republish")["status"] == "skipped"
        assert extra == answer
        assert resp.json()["live_sessions_on_machine"] is None


class TestRefusalsPassThrough:
    @pytest.mark.parametrize(
        ("status", "refusal"),
        [
            # Coord's own bodies (dispatch_role_routes.rs, plan Phase 3).
            (
                409,
                {
                    "error": "last_open_lane",
                    "detail": "pass `force: true` to apply it anyway",
                    "lanes": [
                        {
                            "lane": "ci",
                            "capacity": "github_runner_hosts",
                            "remaining": ["msi-wsl"],
                            "offline_only": True,
                        }
                    ],
                },
            ),
            (422, {"error": "no_agent_host", "detail": "no workstation runner"}),
            (403, {"error": "admin_required"}),
        ],
    )
    def test_typed_refusal_arrives_structured_with_coords_status(
        self, auth_client: TestClient, status: int, refusal: dict
    ):
        resp, _ = _put(
            auth_client,
            {"device_id": DEVICE_ID, "dispatch_role": "workhorse", "reason": "r"},
            coord_resp=_mock_response(status, refusal),
        )
        assert resp.status_code == status
        # A dict, not an escaped string: the console branches on `error`.
        assert resp.json()["detail"] == refusal

    def test_a_non_json_refusal_falls_back_to_text(self, auth_client: TestClient):
        bad = _mock_response(400, None, text="<html>bad gateway</html>")
        bad.json.side_effect = ValueError("not json")
        resp, _ = _put(
            auth_client,
            {"device_id": DEVICE_ID, "dispatch_role": "testbed", "reason": "r"},
            coord_resp=bad,
        )
        assert resp.status_code == 400
        assert resp.json()["detail"] == "<html>bad gateway</html>"


def test_the_write_is_admin_gated_before_any_coord_call() -> None:
    """``PUT`` gates on ``require_coord_tenant_admin`` at THIS tier.

    Every other write test overrides that dependency with a passing resolver,
    so without this case swapping the route to ``get_tenant_id`` would keep the
    suite green.
    """
    from fastapi import HTTPException

    from app.api.v1.endpoints.operations import require_coord_tenant_admin

    def _deny() -> None:
        raise HTTPException(status_code=403, detail="not_coord_tenant_admin")

    app = _build_test_app()
    app.dependency_overrides[require_coord_tenant_admin] = _deny
    client = TestClient(app)
    resp, mock_instance = _put(
        client, {"device_id": DEVICE_ID, "dispatch_role": "testbed", "reason": "r"}
    )
    assert mock_instance.put.await_count == 0
    assert resp.status_code == 403
    assert "not_coord_tenant_admin" in resp.text


# ---------------------------------------------------------------------------
# CI-node switch derived from the role (plan fleet-machine-roles D8, Phase 5)
# ---------------------------------------------------------------------------


class TestRepublishCiNodeConfig:
    """After coord's PUT succeeds the STORED ci_node_config is re-published:
    ``enabled`` forced false when the role closes ci, unchanged when it opens
    it. Failures ride the response as a typed field, never a 5xx."""

    def _write(self, role: str, republish):
        app = _build_app_with_machine()
        client = TestClient(app)
        with patch(
            "app.api.v1.endpoints.devenv.republish_stored_ci_node_config",
            republish,
        ):
            return _put(
                client,
                {"device_id": DEVICE_ID, "dispatch_role": role, "reason": "r"},
            )

    @pytest.mark.parametrize(
        "role,force_disabled",
        [
            ("testbed", True),
            ("bench", True),
            ("workhorse", False),
            ("ci_node", False),
        ],
    )
    def test_force_disabled_follows_the_role(self, role, force_disabled):
        calls = []

        async def _republish(machine, *, coord_headers, force_disabled):
            calls.append((machine, coord_headers, force_disabled))
            return {"status": "published", "enabled_published": not force_disabled}

        resp, _ = self._write(role, _republish)
        assert resp.status_code == 200, resp.text
        assert len(calls) == 1
        assert calls[0][1] == {"Authorization": f"Bearer {TEST_BEARER}"}
        assert calls[0][2] is force_disabled
        assert resp.json()["ci_node_republish"]["status"] == "published"

    def test_a_failed_republish_is_a_typed_warning_not_a_failed_write(self):
        async def _republish(machine, *, coord_headers, force_disabled):
            raise RuntimeError("boom")

        resp, _ = self._write("bench", _republish)
        assert resp.status_code == 200
        assert resp.json()["dispatch_role"] == "bench"
        assert resp.json()["ci_node_republish"] == {
            "status": "failed",
            "reason": "republish_error",
        }

    def test_a_ci_host_keyed_write_says_it_did_not_republish(self):
        resp, _ = _put(
            TestClient(_build_app_with_machine()),
            {"ci_host_name": "dell-2020", "dispatch_role": "bench", "reason": "r"},
        )
        assert resp.status_code == 200
        assert resp.json()["ci_node_republish"] == {
            "status": "skipped",
            "reason": "ci_host_role_not_device_keyed",
        }

    @pytest.mark.parametrize("status", [403, 409, 422])
    def test_a_refused_role_write_republishes_nothing(self, status):
        calls = []

        async def _republish(machine, **kwargs):
            calls.append(kwargs)
            return {"status": "published"}

        app = _build_app_with_machine()
        with patch(
            "app.api.v1.endpoints.devenv.republish_stored_ci_node_config",
            _republish,
        ):
            resp, _ = _put(
                TestClient(app),
                {"device_id": DEVICE_ID, "dispatch_role": "bench", "reason": "r"},
                coord_resp=_mock_response(status, {"error": "refused"}),
            )
        assert resp.status_code == status
        assert calls == []

    def test_a_timed_out_role_write_republishes_nothing(self):
        calls = []

        async def _republish(machine, **kwargs):
            calls.append(kwargs)
            return {"status": "published"}

        app = _build_app_with_machine()
        with (
            patch(
                "app.api.v1.endpoints.devenv.republish_stored_ci_node_config",
                _republish,
            ),
            _patch_httpx() as MockClient,
        ):
            mock_instance = MagicMock()
            mock_instance.put = AsyncMock(side_effect=httpx.ReadTimeout("slow"))
            _configure_mock_client(MockClient, mock_instance)
            resp = TestClient(app).put(
                WRITE_ROUTE,
                json={"device_id": DEVICE_ID, "dispatch_role": "bench", "reason": "r"},
            )
        assert resp.status_code >= 500
        assert calls == []

    def test_the_republish_is_sent_in_the_tenant_the_role_was_written_in(self):
        from app.api.v1.endpoints import operations as operations_module
        from app.api.v1.endpoints.operations import require_coord_tenant_admin

        selected = str(uuid4())
        app = _build_app_with_machine()

        async def _admin_in_selected_tenant() -> UUID:
            operations_module._caller_bearer.set(TEST_BEARER)
            operations_module._caller_active_tenant.set(selected)
            return TEST_TENANT_ID

        app.dependency_overrides[require_coord_tenant_admin] = _admin_in_selected_tenant
        calls = []

        async def _republish(machine, **kwargs):
            calls.append(kwargs)
            return {"status": "published"}

        with patch(
            "app.api.v1.endpoints.devenv.republish_stored_ci_node_config",
            _republish,
        ):
            resp, coord = _put(
                TestClient(app),
                {"device_id": DEVICE_ID, "dispatch_role": "bench", "reason": "r"},
            )
        assert resp.status_code == 200, resp.text
        # The role PUT and the re-publish both carry the selection.
        assert coord.put.await_args.kwargs["headers"]["X-Qontinui-Active-Tenant"] == (
            selected
        )
        assert calls[0]["coord_headers"] == {
            "Authorization": f"Bearer {TEST_BEARER}",
            "X-Qontinui-Active-Tenant": selected,
        }

    def test_testbed_closes_ci_like_bench(self):
        from app.api.v1.endpoints.operations import dispatch_role_closes_ci

        assert dispatch_role_closes_ci("bench")
        assert dispatch_role_closes_ci("testbed")
        # Allow-list: any role name not known to open the lane closes it.
        assert dispatch_role_closes_ci("some_future_role")
        assert not dispatch_role_closes_ci("workhorse")
        assert not dispatch_role_closes_ci("ci_node")
        assert not dispatch_role_closes_ci(None)


def _build_app_with_machine() -> FastAPI:
    app = _build_test_app()
    app.fake_machine = MagicMock(name="machine")  # type: ignore[attr-defined]
    return app


def _request(**headers: str) -> Request:
    """A bare ``Request`` carrying ``headers`` — all the role read looks at.

    ASGI carries header names lowercased, and Starlette's lookup relies on
    that, so the names are lowercased here as a server would.
    """
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/",
            "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()],
        }
    )


#: The fields coord's dispatch-roles body uses to say its roster left no
#: machine out (``older_machines_omitted``, ``roster_truncated``).
_COMPLETE = {"older_machines_omitted": 0, "roster_truncated": False}


class TestReadCiLaneClosedByRole:
    async def _read(self, body, status=200):
        from app.api.v1.endpoints.operations import read_ci_lane_closed_by_role

        with _patch_httpx() as MockClient:
            mock_instance = MagicMock()
            mock_instance.get = AsyncMock(return_value=_mock_response(status, body))
            _configure_mock_client(MockClient, mock_instance)
            return await read_ci_lane_closed_by_role(
                UUID(DEVICE_ID), bearer="b", request=_request()
            )

    @staticmethod
    def _machine(role):
        return {
            "kind": "workstation",
            "device_id": DEVICE_ID,
            "role": None if role is None else {"dispatch_role": role},
        }

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "role,closed",
        [
            ("bench", True),
            ("testbed", True),
            ("mystery", True),
            ("workhorse", False),
            ("ci_node", False),
            (None, False),
        ],
    )
    async def test_role_names(self, role, closed):
        body = {"state": "known", "machines": [self._machine(role)], **_COMPLETE}
        assert await self._read(body) is closed

    @pytest.mark.asyncio
    async def test_forwards_bearer_and_active_tenant(self):
        from app.api.v1.endpoints.operations import read_ci_lane_closed_by_role

        body = {"state": "known", "machines": [self._machine("workhorse")]}
        with _patch_httpx() as MockClient:
            mock_instance = MagicMock()
            mock_instance.get = AsyncMock(return_value=_mock_response(200, body))
            _configure_mock_client(MockClient, mock_instance)
            await read_ci_lane_closed_by_role(
                UUID(DEVICE_ID),
                bearer="b",
                request=_request(**{"X-Qontinui-Active-Tenant": "tenant-x"}),
            )
        headers = mock_instance.get.call_args.kwargs["headers"]
        assert headers == {
            "Authorization": "Bearer b",
            "X-Qontinui-Active-Tenant": "tenant-x",
        }

    @pytest.mark.asyncio
    async def test_no_selection_forwards_the_bearer_alone(self):
        from app.api.v1.endpoints.operations import read_ci_lane_closed_by_role

        body = {"state": "known", "machines": [self._machine("workhorse")]}
        with _patch_httpx() as MockClient:
            mock_instance = MagicMock()
            mock_instance.get = AsyncMock(return_value=_mock_response(200, body))
            _configure_mock_client(MockClient, mock_instance)
            await read_ci_lane_closed_by_role(
                UUID(DEVICE_ID), bearer="b", request=_request()
            )
        assert mock_instance.get.call_args.kwargs["headers"] == {
            "Authorization": "Bearer b"
        }

    @pytest.mark.asyncio
    async def test_absent_from_a_complete_roster_is_the_not_in_roster_kind(self):
        from app.api.v1.endpoints.operations import DispatchRoleNotInRoster

        with pytest.raises(DispatchRoleNotInRoster):
            await self._read({"state": "known", "machines": [], **_COMPLETE})

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "completeness",
        [
            # Coord left out a stale, role-less machine: this may be it.
            {"older_machines_omitted": 2, "roster_truncated": False},
            # The device read hit its row cap.
            {"older_machines_omitted": 0, "roster_truncated": True},
            # A coord that does not say: UNKNOWN, never "complete".
            {},
            {"older_machines_omitted": None, "roster_truncated": False},
            {"older_machines_omitted": False, "roster_truncated": False},
        ],
    )
    async def test_absent_from_a_roster_that_may_be_incomplete_is_unknown(
        self, completeness
    ):
        from app.api.v1.endpoints.operations import (
            DispatchRoleNotInRoster,
            DispatchRoleUnreadable,
        )

        with pytest.raises(DispatchRoleUnreadable) as caught:
            await self._read({"state": "known", "machines": [], **completeness})
        # Not the "wrong project" kind: absence from an incomplete roster says
        # nothing about which project the machine is in.
        assert not isinstance(caught.value, DispatchRoleNotInRoster)
        assert "30 days" in str(caught.value)

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "body,status",
        [
            ({"state": "unknown", "machines": None, **_COMPLETE}, 200),
            ({"state": "known", "machines": None, **_COMPLETE}, 200),
            ({"state": "known", "machines": [], **_COMPLETE}, 200),
            (None, 500),
        ],
    )
    async def test_everything_else_is_unreadable(self, body, status):
        from app.api.v1.endpoints.operations import DispatchRoleUnreadable

        with pytest.raises(DispatchRoleUnreadable):
            await self._read(body, status)


# ---------------------------------------------------------------------------
# republish_stored_ci_node_config — each coord answer is a distinct outcome
# ---------------------------------------------------------------------------


class TestRepublishOutcomes:
    """The re-publish never reports a delivery coord did not make."""

    @staticmethod
    def _machine(enabled: bool = True) -> MagicMock:
        m = MagicMock(name="machine")
        m.id = uuid4()
        m.coord_device_id = UUID(DEVICE_ID)
        m.ci_node_config = {"enabled": enabled, "repo_allowlist": ["o/r"]}
        return m

    async def _run(self, post, *, headers=None, force_disabled=True):
        from app.api.v1.endpoints import devenv

        with patch.object(devenv, "post_to_coord", post):
            return await devenv.republish_stored_ci_node_config(
                self._machine(),
                coord_headers=headers or {"Authorization": "Bearer tok"},
                force_disabled=force_disabled,
            )

    @pytest.mark.asyncio
    async def test_published_forces_enabled_off_and_carries_the_headers(self):
        post = AsyncMock(return_value=_mock_response(200, {"dispatched": True}))
        out = await self._run(
            post,
            headers={
                "Authorization": "Bearer tok",
                "X-Qontinui-Active-Tenant": "t-sel",
            },
        )
        assert out == {"enabled_published": False, "status": "published"}
        kwargs = post.await_args.kwargs
        assert kwargs["headers"] == {
            "Authorization": "Bearer tok",
            "X-Qontinui-Active-Tenant": "t-sel",
        }
        assert kwargs["json_body"]["ci_node"]["enabled"] is False
        # Allowlist rides through unchanged.
        assert kwargs["json_body"]["ci_node"]["repo_allowlist"] == ["o/r"]

    @pytest.mark.asyncio
    async def test_an_opening_role_publishes_the_stored_switch(self):
        post = AsyncMock(return_value=_mock_response(200, {}))
        out = await self._run(post, force_disabled=False)
        assert out["status"] == "published"
        assert out["enabled_published"] is True

    @pytest.mark.parametrize(
        ("body", "code"),
        [
            (
                {"dispatched": False, "superseded_by_newer": True},
                "CI_NODE_SUPERSEDED_BY_NEWER",
            ),
            ({"dispatched": False}, "CI_NODE_NOT_DISPATCHED"),
        ],
    )
    @pytest.mark.asyncio
    async def test_a_2xx_that_dispatched_nothing_is_declined(self, body, code):
        from app.api.v1.endpoints import devenv

        post = AsyncMock(return_value=_mock_response(200, body))
        out = await self._run(post)
        assert out["status"] == "declined"
        assert out["reason"] == getattr(devenv, code)

    @pytest.mark.asyncio
    async def test_a_stored_502_is_stored_unpublished(self):
        post = AsyncMock(
            return_value=_mock_response(
                502, {"error": "directive_publish_failed", "stored": True}
            )
        )
        out = await self._run(post)
        assert out["status"] == "stored_unpublished"

    @pytest.mark.asyncio
    async def test_a_refusal_is_failed_with_coords_status(self):
        post = AsyncMock(
            return_value=_mock_response(
                404, {"error": "device_not_found", "message": "no such device"}
            )
        )
        out = await self._run(post)
        assert out["status"] == "failed"
        assert out["coord_status"] == 404

    @pytest.mark.asyncio
    async def test_a_transport_failure_is_failed_unreachable(self):
        from fastapi import HTTPException

        post = AsyncMock(side_effect=HTTPException(status_code=504, detail="timeout"))
        out = await self._run(post)
        assert out["status"] == "failed"
        assert out["reason"] == "coord_unreachable"

    @pytest.mark.asyncio
    async def test_nothing_stored_publishes_nothing(self):
        from app.api.v1.endpoints import devenv

        post = AsyncMock()
        m = self._machine()
        m.ci_node_config = None
        with patch.object(devenv, "post_to_coord", post):
            out = await devenv.republish_stored_ci_node_config(
                m, coord_headers={}, force_disabled=True
            )
        assert out == {"status": "skipped", "reason": "no_stored_config"}
        post.assert_not_awaited()
