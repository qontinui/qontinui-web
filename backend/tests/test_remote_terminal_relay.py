"""Tests for the device-authed remote-terminal origination door (D6, Phase 3b).

Plan ``2026-08-31-remote-session-tabs-in-runner-terminal``. What is pinned:

* a ``remote_terminal_attach`` whose grant is invalid / expired / minted for a
  different source device is refused with the typed code and NOTHING is
  forwarded to the target;
* a valid grant claims and registers the attachment (Redis, expiring with the
  grant) and forwards ``terminal_attach`` carrying the ``remote`` block under
  a request id the RELAY minted, never the source's own;
* a grant that NAMES a terminal binds nothing — no return route, no admitted
  input — until the target answers ``terminal_attached``;
* a grant is single use: a second presentation on the same or another socket
  is ``attach_grant_consumed``; two grants cannot hold one terminal
  (``attach_terminal_busy``); a released grant may be re-presented;
* the target's ``terminal_output`` for an attached terminal reaches the ONE
  attached source socket and no other, and stops once the grant expires;
  output for a terminal nobody attached is not handed to any device socket;
* RPC replies are correlated by the minted id AND the bound terminal, so two
  sources choosing equal request ids never cross-bind;
* a Redis failure is a typed ``attach_registry_unavailable`` on the socket,
  never an exception into the device loop;
* the terminal bind is ONE atomic round trip (a cancel mid-bind cannot leave
  a busy key with no TTL) and the release is compare-and-delete (dropping an
  expired attachment never deletes the key a newer grant has bound);
* an expired attachment the target never answered is reaped on the next frame
  either way, releasing the listener and the runner-side subscription;
* the listener task closes its own pubsub, unregisters itself AND evicts the
  attachments it routed for (``listener_lost``) when it dies;
* a forward to a target whose REGISTRATION outlived its socket is refused
  ``target_not_connected`` at once rather than reported as forwarded, and a
  ``runner_disconnected`` on the target's channel settles the pending attach
  instead of leaving the source to time out — with the runner-side
  ``terminal_subscribe`` matched on the way out;
* every target frame leaves a positive routing receipt, so a reply that never
  arrived is readable as such without inferring it from a missing side effect;
* a target error naming a grant this socket does not hold is ignored — never
  re-keyed onto our grant through the terminal route;
* ``devices_ws`` routes the new family through the relay while the existing
  mobile-watcher path is untouched.

Redis and the JWKS verifier are stubbed the way the neighbouring
``devices_ws`` tests stub them: an in-memory fake for Redis, and
``patch.object(coord_jwks_client, "verify_token", AsyncMock(...))`` for the
verifier — the EdDSA path itself is covered by ``tests/services/test_coord_jwks``.
"""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import AsyncIterator, Callable
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
from starlette.websockets import WebSocketState

from app.api.v1.endpoints import devices_ws
from app.services.coord_jwks import CoordTokenExpiredError, CoordTokenInvalidError
from app.services.runner import remote_terminal_relay as rtr
from app.services.runner.connection_registry import WebSocketConnectionRegistry
from app.services.runner.remote_relay import end as relay_end
from app.services.runner.remote_relay import registry as relay_registry
from app.services.runner.remote_relay import target_frames as relay_target_frames
from app.services.runner.remote_terminal_relay import RemoteTerminalRelay
from app.services.runner.runner_send import RunnerSend
from app.services.runner.terminal_relay import TerminalRelayService

pytestmark = pytest.mark.asyncio

SOURCE_DEVICE = str(uuid4())
TARGET_DEVICE = str(uuid4())
# The coord session a target reports for a terminal it just created. A UUID,
# because the source turns it straight into `POST /coord/sessions/{id}/attach-grants`.
SESSION_OF_NEW_TERMINAL = str(uuid4())
TARGET_SESSION = str(uuid4())

# The module each relay tunable is read from at call time. Plan
# ``2026-10-04-web-remote-terminal-relay-is-one-class-of-four-protocols`` moves
# each tunable with its reader; that phase repoints ONE line here, and the seam
# tests (``test_*_seam_reaches_*``) prove the patch still reaches the code: a
# patch on a dead name falls back to the real 3 s / 75 s and trips ``wait_for``.
_ATTACH_DELAY_MODULE = relay_target_frames
_END_TTL_MODULE = relay_end


# ---------------------------------------------------------------------------
# Fakes
# ---------------------------------------------------------------------------


class _FakePubSub:
    """A pubsub whose ``listen()`` yields what the test pushes.

    ``push(frame)`` delivers one ``message`` to the listener; pushing an
    exception makes ``listen()`` raise it (the pubsub connection died).
    """

    def __init__(self) -> None:
        self.channels: list[str] = []
        self.closed = False
        self.close_count = 0
        self.queue: asyncio.Queue[Any] = asyncio.Queue()

    async def subscribe(self, *channels: str) -> None:
        self.channels.extend(channels)

    async def aclose(self) -> None:
        self.channels = []
        self.closed = True
        self.close_count += 1

    def push(self, frame: dict[str, Any] | Exception) -> None:
        self.queue.put_nowait(frame)

    async def listen(self) -> AsyncIterator[dict[str, Any]]:
        while True:
            item = await self.queue.get()
            if isinstance(item, Exception):
                raise item
            yield {"type": "message", "data": json.dumps(item).encode("utf-8")}


class _FakeRedis:
    def __init__(self) -> None:
        self.hashes: dict[str, dict[str, str]] = {}
        self.strings: dict[str, str] = {}
        self.expiry: dict[str, int] = {}
        self.published: list[tuple[str, dict[str, Any]]] = []
        self.pubsubs: list[_FakePubSub] = []
        # Every command in arrival order, so a test can pin HOW MANY round
        # trips a path took, not only what the store held afterwards.
        self.commands: list[tuple[Any, ...]] = []

    async def set(
        self,
        key: str,
        value: str,
        *,
        nx: bool = False,
        exat: int | None = None,
    ) -> bool | None:
        self.commands.append(("set", key))
        if nx and (key in self.strings or key in self.hashes):
            return None
        self.strings[key] = value
        if exat is not None:
            self.expiry[key] = exat
        return True

    async def hset(self, key: str, mapping: dict[str, str]) -> int:
        self.commands.append(("hset", key))
        self.hashes.setdefault(key, {}).update(mapping)
        return len(mapping)

    async def hget(self, key: str, field: str) -> str | None:
        self.commands.append(("hget", key))
        return self.hashes.get(key, {}).get(field)

    async def expireat(self, key: str, when: int) -> bool:
        self.commands.append(("expireat", key))
        self.expiry[key] = when
        return True

    async def eval(self, script: str, numkeys: int, *keys_and_args: str) -> int:
        """The two module scripts, with their server-side semantics."""
        keys, args = keys_and_args[:numkeys], keys_and_args[numkeys:]
        self.commands.append(("eval", script, *keys, *args))
        (key,) = keys
        held = self.hashes.get(key, {}).get("grant_jti")
        if script == rtr.BIND_TERMINAL_SCRIPT:
            source, jti, exp = args
            if held is not None and held != jti:
                return 0
            self.hashes.setdefault(key, {}).update(
                {"source_device_id": source, "grant_jti": jti, "exp": exp}
            )
            self.expiry[key] = int(exp)
            return 1
        if script == rtr.RELEASE_TERMINAL_SCRIPT:
            (jti,) = args
            if held != jti:
                return 0
            self.hashes.pop(key, None)
            self.expiry.pop(key, None)
            return 1
        raise NotImplementedError(script)

    def evals(self, script: str) -> list[tuple[Any, ...]]:
        return [c for c in self.commands if c[0] == "eval" and c[1] == script]

    async def delete(self, *keys: str) -> int:
        self.commands.append(("delete", *keys))
        n = 0
        for key in keys:
            if self.hashes.pop(key, None) is not None:
                n += 1
            if self.strings.pop(key, None) is not None:
                n += 1
            self.expiry.pop(key, None)
        return n

    async def hgetall(self, key: str) -> dict[str, str]:
        return dict(self.hashes.get(key, {}))

    async def publish(self, channel: str, message: str) -> int:
        self.published.append((channel, json.loads(message)))
        return 1

    def pubsub(self) -> _FakePubSub:
        ps = _FakePubSub()
        self.pubsubs.append(ps)
        return ps

    def empty(self) -> bool:
        return not self.hashes and not self.strings


class _FakeWS:
    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []

    async def send_json(self, payload: dict[str, Any]) -> None:
        self.sent.append(payload)

    def of_type(self, frame_type: str) -> list[dict[str, Any]]:
        return [f for f in self.sent if f.get("type") == frame_type]


def _manager(*, target_connected: bool = True) -> Any:
    return SimpleNamespace(
        send_terminal=AsyncMock(return_value=target_connected),
        relay=SimpleNamespace(
            try_send_command_to_runner=AsyncMock(return_value=RunnerSend.SENT)
        ),
        send_terminal_response_to_mobiles=AsyncMock(),
        send_response_to_frontends=AsyncMock(),
        send_chat_response_to_mobiles=AsyncMock(),
        get_websocket=lambda _id: None,
        refresh_ttl=AsyncMock(),
    )


def _claims(**overrides: Any) -> dict[str, Any]:
    claims: dict[str, Any] = {
        "sub": "attach-grant:" + str(uuid4()),
        "sub_type": "attach_grant",
        "device_id": SOURCE_DEVICE,
        "user_id": str(uuid4()),
        "tenant_id": str(uuid4()),
        "attach": {
            "target_device_id": TARGET_DEVICE,
            "target_session_id": TARGET_SESSION,
            "terminal_id": None,
        },
        "iat": int(time.time()),
        "exp": int(time.time()) + 900,
        "jti": str(uuid4()),
    }
    claims.update(overrides)
    return claims


def _verify(result: Any) -> Any:
    """Patch the module's verifier: a dict is returned, an exception is raised."""
    if isinstance(result, BaseException):
        mock = AsyncMock(side_effect=result)
    else:
        mock = AsyncMock(return_value=result)
    return patch.object(rtr.coord_jwks_client, "verify_token", mock)


async def _attach(
    relay: RemoteTerminalRelay,
    ws: _FakeWS,
    manager: Any,
    claims: Any,
    *,
    request_id: str = "req-attach-1",
) -> None:
    with _verify(claims):
        await relay.handle_source_frame(
            {
                "type": "remote_terminal_attach",
                "request_id": request_id,
                "grant": "opaque.jwt.here",
                "cols": 120,
                "rows": 40,
            },
            SOURCE_DEVICE,
            manager,
            ws,
        )


def _forwarded_attaches(manager: Any) -> list[dict[str, Any]]:
    """Every ``terminal_attach`` frame the relay forwarded, in order.

    A list rather than a count, because the bounded re-present is pinned by
    comparing frame N+1 to frame N — same grant, same geometry, new wire id.
    """
    return [
        c.args[1]
        for c in manager.send_terminal.await_args_list
        if c.args[1].get("type") == "terminal_attach"
    ]


def _forwarded_attach(manager: Any) -> dict[str, Any]:
    """The last ``terminal_attach`` frame the relay forwarded to the target."""
    frames = _forwarded_attaches(manager)
    assert frames, manager.send_terminal.await_args_list
    return frames[-1]


async def _drain_background(relay: RemoteTerminalRelay) -> None:
    """Run every task the relay spawned to completion (the re-present timer)."""
    for _ in range(10):
        tasks = [t for t in list(relay._background) if not t.done()]
        if not tasks:
            break
        await asyncio.gather(*tasks, return_exceptions=True)
    await asyncio.sleep(0)


async def _attached(
    relay: RemoteTerminalRelay,
    ws: _FakeWS,
    manager: Any,
    *,
    terminal_id: str = "t1",
    request_id: str = "req-attach-1",
    claims: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Attach with a valid grant and let the target confirm ``terminal_id``.

    The target answers under the request id the RELAY put on the wire, which
    is read back off the forwarded frame — never the source's own.
    """
    claims = _claims() if claims is None else claims
    await _attach(relay, ws, manager, claims, request_id=request_id)
    assert ws.of_type("error") == [], ws.sent
    minted = _forwarded_attach(manager)["request_id"]
    session = relay._sessions[id(ws)]
    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_attached",
            "request_id": minted,
            "terminal_id": terminal_id,
            "data": "cmluZw==",
            "start_offset": 0,
            "total_bytes_produced": 4,
        },
    )
    assert routed is True
    return claims


async def _send(
    relay: RemoteTerminalRelay, ws: _FakeWS, manager: Any, msg: dict[str, Any]
) -> None:
    await relay.handle_source_frame(msg, SOURCE_DEVICE, manager, ws)


async def _settle(done: Callable[[], bool] | None = None) -> None:
    """Spin the loop until ``done()`` (or a bounded number of hops)."""
    for _ in range(200):
        await asyncio.sleep(0)
        if done is not None and done():
            return


@pytest.fixture
def redis() -> _FakeRedis:
    return _FakeRedis()


@pytest.fixture
def relay(redis: _FakeRedis) -> RemoteTerminalRelay:
    return RemoteTerminalRelay(redis_client=redis, subscriber_client=redis)


# ---------------------------------------------------------------------------
# Grant verification refusals — nothing is forwarded
# ---------------------------------------------------------------------------


# Each case is a FACTORY, not a value. `_claims()` stamps `exp = now + 900`, and
# a value built here is built at COLLECTION time — so on a full run (this suite
# takes over an hour) every claim in this list is already expired by the time
# the case executes, and the expiry check, which runs first, answers
# `attach_grant_expired` for cases asserting a different code. That is exactly
# how `[verifier_result5-attach_grant_invalid]` failed on CI while passing
# locally. Building inside the test keeps each claim fresh.
@pytest.mark.parametrize(
    ("make_verifier_result", "expected_code"),
    [
        (
            lambda: CoordTokenInvalidError("token verification failed: bad signature"),
            "attach_grant_invalid",
        ),
        (lambda: CoordTokenExpiredError("token expired"), "attach_grant_expired"),
        (lambda: _claims(exp=int(time.time()) - 5), "attach_grant_expired"),
        (lambda: _claims(device_id=str(uuid4())), "attach_grant_wrong_source"),
        (lambda: _claims(sub_type="device"), "attach_grant_invalid"),
        (
            lambda: _claims(attach={"target_device_id": "not-a-uuid"}),
            "attach_grant_invalid",
        ),
    ],
)
async def test_attach_refused_with_typed_code_and_nothing_forwarded(
    relay: RemoteTerminalRelay,
    redis: _FakeRedis,
    make_verifier_result: Any,
    expected_code: str,
) -> None:
    ws = _FakeWS()
    manager = _manager()

    await _attach(relay, ws, manager, make_verifier_result())

    errors = ws.of_type("error")
    assert len(errors) == 1, ws.sent
    assert errors[0]["code"] == expected_code
    assert errors[0]["request_id"] == "req-attach-1"
    manager.send_terminal.assert_not_called()
    manager.relay.try_send_command_to_runner.assert_not_called()
    assert redis.empty()
    assert redis.pubsubs == []


async def test_attach_grant_missing_is_invalid(relay: RemoteTerminalRelay) -> None:
    ws = _FakeWS()
    manager = _manager()
    await _send(
        relay,
        ws,
        manager,
        {"type": "remote_terminal_attach", "request_id": "r", "cols": 1, "rows": 1},
    )
    assert ws.of_type("error")[0]["code"] == "attach_grant_invalid"
    manager.send_terminal.assert_not_called()


# ---------------------------------------------------------------------------
# Valid grant — claimed, registered and forwarded with the remote block
# ---------------------------------------------------------------------------


async def test_valid_attach_registers_and_forwards_terminal_attach(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()

    await _attach(relay, ws, manager, claims)

    assert ws.of_type("error") == []
    manager.send_terminal.assert_awaited_once()
    target, frame = manager.send_terminal.await_args.args
    assert target == TARGET_DEVICE
    assert frame["type"] == "terminal_attach"
    # The id on the wire is the relay's, not the source's: the target's reply
    # channel is shared by every watcher of the target.
    assert isinstance(frame["request_id"], str)
    assert frame["request_id"] != "req-attach-1"
    assert len(frame["request_id"]) == 32
    assert (frame["cols"], frame["rows"]) == (120, 40)
    assert frame["remote"] == {
        "source_device_id": SOURCE_DEVICE,
        "grant_jti": claims["jti"],
        "session_id": TARGET_SESSION,
    }

    # Registry: the claim and the grant record exist and expire with the grant.
    claim = rtr.claim_key(claims["jti"])
    assert redis.strings[claim] == SOURCE_DEVICE
    assert redis.expiry[claim] == claims["exp"]
    key = rtr.grant_key(claims["jti"])
    assert redis.hashes[key]["source_device_id"] == SOURCE_DEVICE
    assert redis.hashes[key]["target_device_id"] == TARGET_DEVICE
    assert redis.hashes[key]["terminal_id"] == ""
    assert redis.expiry[key] == claims["exp"]
    # No terminal is bound yet, so no per-terminal route row.
    assert not any(
        k.startswith(f"remote_attach:{TARGET_DEVICE}:") for k in redis.hashes
    )

    # Return route: one listener on the target's response channels, and the
    # runner asked to start forwarding output (same as the mobile path).
    assert len(redis.pubsubs) == 1
    assert set(redis.pubsubs[0].channels) == {
        f"runner:terminal_response:{TARGET_DEVICE}",
        f"runner:remote_terminal_response:{TARGET_DEVICE}",
    }
    manager.relay.try_send_command_to_runner.assert_awaited_once_with(
        TARGET_DEVICE,
        {"type": "terminal_subscribe", "runner_id": TARGET_DEVICE},
        require_local_connection=True,
    )

    await relay.release_source(ws)


async def test_attach_to_disconnected_target_is_refused_and_unregistered(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager(target_connected=False)

    await _attach(relay, ws, manager, _claims())

    assert ws.of_type("error")[0]["code"] == "target_not_connected"
    assert redis.empty()
    assert relay._sessions[id(ws)].grants == {}
    assert relay._sessions[id(ws)].listeners == {}


async def test_grant_naming_a_terminal_binds_nothing_until_terminal_attached(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """A grant's ``terminal_id`` claim is a hint to the target, not a binding.

    Before the target answers ``terminal_attached`` there is no return route
    for the named terminal and no ``remote_terminal_input`` is admitted —
    otherwise the source could drive a terminal the target never accepted.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = _claims(
        attach={
            "target_device_id": TARGET_DEVICE,
            "target_session_id": TARGET_SESSION,
            "terminal_id": "t-pinned",
        }
    )

    await _attach(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    att = session.grants[claims["jti"]]

    # Forwarded as a hint...
    frame = _forwarded_attach(manager)
    assert frame["remote"]["terminal_id"] == "t-pinned"
    # ...but bound nowhere.
    assert att.requested_terminal_id == "t-pinned"
    assert att.terminal_id is None
    assert att.attached is False
    assert rtr.terminal_key(TARGET_DEVICE, "t-pinned") not in redis.hashes
    assert redis.hashes[rtr.grant_key(claims["jti"])]["terminal_id"] == ""

    # No return route yet.
    before = len(ws.sent)
    output = {"type": "terminal_output", "terminal_id": "t-pinned", "data": "aGk="}
    assert await relay.route_target_frame(session, TARGET_DEVICE, output) is False
    assert ws.sent[before:] == []

    # No input admitted yet.
    manager.send_terminal.reset_mock()
    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_input",
            "grant_jti": claims["jti"],
            "terminal_id": "t-pinned",
            "data": "bHM=",
        },
    )
    assert ws.of_type("error")[-1]["code"] == "attach_not_registered"
    manager.send_terminal.assert_not_called()

    # The target's terminal_attached is what binds.
    assert (
        await relay.route_target_frame(
            session,
            TARGET_DEVICE,
            {
                "type": "terminal_attached",
                "request_id": frame["request_id"],
                "terminal_id": "t-pinned",
                "data": "",
            },
        )
        is True
    )
    assert att.terminal_id == "t-pinned"
    assert att.attached is True
    route = redis.hashes[rtr.terminal_key(TARGET_DEVICE, "t-pinned")]
    assert route == {
        "source_device_id": SOURCE_DEVICE,
        "grant_jti": claims["jti"],
        "exp": str(claims["exp"]),
    }
    assert await relay.route_target_frame(session, TARGET_DEVICE, output) is True
    assert ws.of_type("remote_terminal_output")[-1]["data"] == "aGk="
    await relay.release_source(ws)


# ---------------------------------------------------------------------------
# The grant record is load-bearing: single use, one terminal per grant
# ---------------------------------------------------------------------------


async def test_second_presentation_on_same_socket_is_consumed(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)

    await _attach(relay, ws, manager, claims, request_id="req-attach-2")

    errors = ws.of_type("error")
    assert len(errors) == 1
    assert errors[0]["code"] == "attach_grant_consumed"
    assert errors[0]["request_id"] == "req-attach-2"
    assert errors[0]["grant_jti"] == claims["jti"]
    # The first attachment stands, and only one attach reached the target.
    assert list(relay._sessions[id(ws)].grants) == [claims["jti"]]
    assert manager.send_terminal.await_count == 1
    assert redis.strings[rtr.claim_key(claims["jti"])] == SOURCE_DEVICE
    await relay.release_source(ws)


async def test_second_socket_presenting_the_same_grant_is_consumed(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws_a = _FakeWS()
    ws_b = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws_a, manager, terminal_id="t1")
    manager.send_terminal.reset_mock()

    await _attach(relay, ws_b, manager, claims, request_id="req-b")

    assert ws_b.of_type("error") == [
        {
            "type": "error",
            "code": "attach_grant_consumed",
            "message": "grant is already held by a live attachment",
            "request_id": "req-b",
            "grant_jti": claims["jti"],
        }
    ]
    manager.send_terminal.assert_not_called()
    assert relay._sessions[id(ws_b)].grants == {}
    assert relay._sessions[id(ws_b)].listeners == {}
    # The first socket's route is intact.
    assert (
        redis.hashes[rtr.terminal_key(TARGET_DEVICE, "t1")]["grant_jti"]
        == (claims["jti"])
    )
    session_a = relay._sessions[id(ws_a)]
    output = {"type": "terminal_output", "terminal_id": "t1", "data": "aGk="}
    assert await relay.route_target_frame(session_a, TARGET_DEVICE, output) is True

    # Once the holder releases, the grant may be presented again (a fast
    # reconnect); a presentation that races the teardown reads consumed.
    await relay.release_source(ws_a)
    assert redis.empty()
    await _attach(relay, ws_b, manager, claims, request_id="req-b2")
    assert [e["request_id"] for e in ws_b.of_type("error")] == ["req-b"]
    assert claims["jti"] in relay._sessions[id(ws_b)].grants
    await relay.release_source(ws_b)


async def test_two_grants_cannot_hold_one_terminal(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws_a = _FakeWS()
    ws_b = _FakeWS()
    manager = _manager()
    claims_a = await _attached(relay, ws_a, manager, terminal_id="t1", request_id="ra")
    claims_b = _claims()
    await _attach(relay, ws_b, manager, claims_b, request_id="rb")
    minted_b = _forwarded_attach(manager)["request_id"]
    session_b = relay._sessions[id(ws_b)]
    manager.send_terminal.reset_mock()

    # The target binds B's grant to the terminal A already holds.
    routed = await relay.route_target_frame(
        session_b,
        TARGET_DEVICE,
        {"type": "terminal_attached", "request_id": minted_b, "terminal_id": "t1"},
    )

    assert routed is True
    assert ws_b.of_type("remote_terminal_attached") == []
    assert ws_b.of_type("error") == [
        {
            "type": "error",
            "code": "attach_terminal_busy",
            "message": "terminal is already held by another attachment",
            "request_id": "rb",
            "grant_jti": claims_b["jti"],
            "terminal_id": "t1",
        }
    ]
    # The target is told to unbind B, and B's attachment is gone...
    detach = manager.send_terminal.await_args.args[1]
    assert detach["type"] == "terminal_detach"
    assert detach["terminal_id"] == "t1"
    assert detach["remote"]["grant_jti"] == claims_b["jti"]
    assert session_b.grants == {}
    assert rtr.grant_key(claims_b["jti"]) not in redis.hashes
    # ...while A's route is exactly what it was.
    assert redis.hashes[rtr.terminal_key(TARGET_DEVICE, "t1")] == {
        "source_device_id": SOURCE_DEVICE,
        "grant_jti": claims_a["jti"],
        "exp": str(claims_a["exp"]),
    }
    session_a = relay._sessions[id(ws_a)]
    output = {"type": "terminal_output", "terminal_id": "t1", "data": "aGk="}
    assert await relay.route_target_frame(session_a, TARGET_DEVICE, output) is True
    await relay.release_source(ws_a)
    await relay.release_source(ws_b)


async def test_lazily_dropped_expired_attachment_does_not_release_the_new_holder(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """Dropping A after B has bound the same terminal must leave B's key alone.

    A's grant expires; its Redis keys expire with it, and B binds the now-free
    terminal. A is still in memory on its socket until something touches it —
    and that lazy drop deleted ``terminal_key(target, t1)`` unconditionally,
    which was B's freshly-bound key. The release is compare-and-delete.
    """
    ws_a = _FakeWS()
    ws_b = _FakeWS()
    manager = _manager()
    claims_a = await _attached(relay, ws_a, manager, terminal_id="t1", request_id="ra")
    session_a = relay._sessions[id(ws_a)]
    att_a = session_a.grants[claims_a["jti"]]
    key = rtr.terminal_key(TARGET_DEVICE, "t1")

    # A's grant runs out; Redis reaps A's keys (TTL) before anything on A's
    # socket notices.
    att_a.exp = int(time.time()) - 1
    await redis.delete(
        rtr.claim_key(claims_a["jti"]), rtr.grant_key(claims_a["jti"]), key
    )
    claims_b = await _attached(relay, ws_b, manager, terminal_id="t1", request_id="rb")
    assert redis.hashes[key]["grant_jti"] == claims_b["jti"]

    # Now A is touched and dropped.
    await relay.route_target_frame(
        session_a,
        TARGET_DEVICE,
        {"type": "terminal_output", "terminal_id": "t1", "data": "aGk="},
    )

    assert session_a.grants == {}
    # B still holds the terminal — in Redis and on its socket.
    assert redis.hashes[key]["grant_jti"] == claims_b["jti"]
    assert redis.expiry[key] == claims_b["exp"]
    session_b = relay._sessions[id(ws_b)]
    output = {"type": "terminal_output", "terminal_id": "t1", "data": "aGk="}
    assert await relay.route_target_frame(session_b, TARGET_DEVICE, output) is True
    await relay.release_source(ws_a)
    await relay.release_source(ws_b)


async def test_terminal_bind_is_one_atomic_round_trip(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """The bind runs inside the listener task, which teardown cancels.

    Four commands (HSETNX, HGET, HSET, EXPIREAT) could be cut between the
    claim and the TTL, leaving a busy terminal key that never expires. One
    server-side script cannot: the key is written with its TTL or not at all.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    key = rtr.terminal_key(TARGET_DEVICE, "t1")

    touches = [c for c in redis.commands if key in c]
    assert touches == [
        (
            "eval",
            rtr.BIND_TERMINAL_SCRIPT,
            key,
            SOURCE_DEVICE,
            claims["jti"],
            str(claims["exp"]),
        )
    ]
    assert redis.expiry[key] == claims["exp"]
    await relay.release_source(ws)
    # ...and the release is the compare-and-delete script, not a bare DEL.
    assert [c for c in redis.commands if key in c][1:] == [
        ("eval", rtr.RELEASE_TERMINAL_SCRIPT, key, claims["jti"])
    ]
    assert key not in redis.hashes and key not in redis.expiry


# ---------------------------------------------------------------------------
# Registry failure — a typed refusal on the socket, never an exception
# ---------------------------------------------------------------------------


class _BrokenRedis(_FakeRedis):
    def __init__(self, *, fail: str) -> None:
        super().__init__()
        self.fail = fail

    async def set(self, key: str, value: str, **kwargs: Any) -> bool | None:
        if self.fail == "set":
            raise ConnectionError("redis down")
        return await super().set(key, value, **kwargs)

    async def hset(self, key: str, mapping: dict[str, str]) -> int:
        if self.fail == "hset":
            raise ConnectionError("redis down")
        return await super().hset(key, mapping)

    def pubsub(self) -> _FakePubSub:
        if self.fail == "pubsub":
            raise ConnectionError("redis down")
        return super().pubsub()


@pytest.mark.parametrize("fail", ["set", "hset", "pubsub"])
async def test_registry_failure_is_a_typed_refusal_not_an_exception(
    fail: str,
) -> None:
    redis = _BrokenRedis(fail=fail)
    relay = RemoteTerminalRelay(redis_client=redis, subscriber_client=redis)
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()

    # Must not raise — an exception here ends the device socket's loop.
    await _attach(relay, ws, manager, claims)

    assert ws.of_type("error") == [
        {
            "type": "error",
            "code": "attach_registry_unavailable",
            "message": "attachment registry temporarily unavailable",
            "request_id": "req-attach-1",
            "grant_jti": claims["jti"],
        }
    ]
    manager.send_terminal.assert_not_called()
    session = relay._sessions[id(ws)]
    assert session.grants == {}
    assert session.pending_attach == {}
    assert session.listeners == {}
    # Nothing half-registered survives (the claim is rolled back when it
    # landed before the failure).
    assert redis.strings == {}


async def test_publish_target_frame_survives_a_dead_redis() -> None:
    relay = RemoteTerminalRelay(redis_client=None)
    with patch.object(rtr, "get_redis", AsyncMock(side_effect=ConnectionError("x"))):
        await relay.publish_target_frame(TARGET_DEVICE, {"type": "terminal_attached"})


# ---------------------------------------------------------------------------
# Return route — per terminal, to the one attached source
# ---------------------------------------------------------------------------


async def test_terminal_attached_binds_terminal_and_answers_source(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()

    claims = await _attached(relay, ws, manager, terminal_id="t1")

    attached = ws.of_type("remote_terminal_attached")
    # The source gets ITS request id back, not the minted one.
    assert attached == [
        {
            "type": "remote_terminal_attached",
            "request_id": "req-attach-1",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "buffer": "cmluZw==",
            "start_offset": 0,
            "ring_start_offset": None,
            "total_bytes_produced": 4,
        }
    ]
    route = redis.hashes[rtr.terminal_key(TARGET_DEVICE, "t1")]
    assert route["grant_jti"] == claims["jti"]
    assert route["source_device_id"] == SOURCE_DEVICE
    assert redis.expiry[rtr.terminal_key(TARGET_DEVICE, "t1")] == claims["exp"]
    assert redis.hashes[rtr.grant_key(claims["jti"])]["terminal_id"] == "t1"
    assert relay._sessions[id(ws)].pending_attach == {}
    await relay.release_source(ws)


async def test_output_routes_to_the_attached_source_only(
    relay: RemoteTerminalRelay,
) -> None:
    ws_a = _FakeWS()
    ws_b = _FakeWS()
    manager = _manager()
    claims_a = await _attached(relay, ws_a, manager, terminal_id="t1", request_id="ra")
    await _attached(relay, ws_b, manager, terminal_id="t2", request_id="rb")
    session_a = relay._sessions[id(ws_a)]
    session_b = relay._sessions[id(ws_b)]
    before_a, before_b = len(ws_a.sent), len(ws_b.sent)

    frame = {"type": "terminal_output", "terminal_id": "t1", "data": "aGk="}
    # Every source listener on the target's channel sees every frame; only
    # the one holding t1 delivers it.
    assert await relay.route_target_frame(session_a, TARGET_DEVICE, frame) is True
    assert await relay.route_target_frame(session_b, TARGET_DEVICE, frame) is False

    assert ws_a.sent[before_a:] == [
        {
            "type": "remote_terminal_output",
            "grant_jti": claims_a["jti"],
            "terminal_id": "t1",
            "data": "aGk=",
        }
    ]
    assert ws_b.sent[before_b:] == []
    await relay.release_source(ws_a)
    await relay.release_source(ws_b)


async def test_output_for_unattached_terminal_reaches_no_device_socket(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    before = len(ws.sent)

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {"type": "terminal_output", "terminal_id": "t-other", "data": "eA=="},
    )

    assert routed is False
    assert ws.sent[before:] == []
    await relay.release_source(ws)


async def test_output_stops_once_the_grant_expires(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    att = session.grants[claims["jti"]]
    frame = {"type": "terminal_output", "terminal_id": "t1", "data": "aGk="}
    assert await relay.route_target_frame(session, TARGET_DEVICE, frame) is True
    before = len(ws.sent)

    # The grant runs out while the terminal is still producing output.
    att.exp = int(time.time()) - 1

    assert await relay.route_target_frame(session, TARGET_DEVICE, frame) is False
    # No more output — the one frame after expiry is the expiry notice itself.
    assert ws.sent[before:] == [
        {
            "type": "remote_terminal_error",
            "grant_jti": claims["jti"],
            "code": "attach_grant_expired",
            "message": "grant expired",
            "terminal_id": "t1",
        }
    ]
    # The dead attachment is reclaimed, not left routing until the socket dies.
    assert session.grants == {}
    assert redis.empty()
    assert session.listeners == {}
    await relay.release_source(ws)


async def test_expired_unanswered_attach_is_reaped_on_the_next_unrelated_frame(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """An attach the target never answers must not hold the listener forever.

    Nothing ever touches such an attachment (no output names its terminal, no
    input is admitted for it), so without a sweep it would keep the per-target
    pubsub listener and the runner's ``terminal_subscribe`` alive for the
    socket's whole lifetime — days.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    att = session.grants[claims["jti"]]
    assert att.attached is False
    assert TARGET_DEVICE in session.listeners
    pubsub = redis.pubsubs[0]
    manager.send_terminal.reset_mock()
    manager.relay.try_send_command_to_runner.reset_mock()

    att.exp = int(time.time()) - 1
    # An unrelated source frame — a different (unknown) grant.
    await _send(
        relay,
        ws,
        manager,
        {"type": "remote_terminal_input", "grant_jti": "other", "data": "x"},
    )

    assert session.grants == {}
    assert session.pending_attach == {}
    assert session.listeners == {}
    assert redis.empty()
    assert pubsub.close_count == 1
    manager.relay.try_send_command_to_runner.assert_awaited_with(
        TARGET_DEVICE,
        {"type": "terminal_unsubscribe", "runner_id": TARGET_DEVICE},
        require_local_connection=False,
    )
    # The target is told to unbind the grant; the source learns the attach it
    # is still waiting on is over, under the attach's own request id.
    detach = manager.send_terminal.await_args.args[1]
    assert detach["type"] == "terminal_detach"
    assert detach["remote"]["grant_jti"] == claims["jti"]
    assert ws.of_type("remote_terminal_error") == [
        {
            "type": "remote_terminal_error",
            "grant_jti": claims["jti"],
            "code": "attach_grant_expired",
            "message": "grant expired",
            "request_id": "req-attach-1",
        }
    ]
    # The frame itself is then refused on its own merits.
    assert [e["code"] for e in ws.of_type("error")] == ["attach_not_registered"]
    await relay.release_source(ws)


async def test_expired_attach_is_reaped_on_the_next_target_frame(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """The same sweep runs on the return path — a frame for another terminal."""
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    session.grants[claims["jti"]].exp = int(time.time()) - 1

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {"type": "terminal_output", "terminal_id": "t-other", "data": "no"},
    )

    assert routed is False
    assert session.grants == {}
    assert session.listeners == {}
    assert redis.empty()
    assert [e["code"] for e in ws.of_type("remote_terminal_error")] == [
        "attach_grant_expired"
    ]
    await relay.release_source(ws)


async def test_frame_naming_the_expired_grant_is_refused_as_expired(
    relay: RemoteTerminalRelay,
) -> None:
    """The grant a frame NAMES is left to ``_authorize``: one typed refusal,
    correlated to the frame, rather than a sweep notice plus not_registered."""
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    session.grants[claims["jti"]].exp = int(time.time()) - 1
    manager.send_terminal.reset_mock()

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_input",
            "request_id": "in-1",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "data": "x",
        },
    )

    # The keystroke must NOT reach the target on an expired grant: the teardown
    # detach is the only frame. Since expiry is checked before anything else in
    # ``_authorize``, its ``return`` is the whole of that guarantee — a relay
    # that refused and then carried on would forward ``terminal_input`` here.
    assert [c.args[1]["type"] for c in manager.send_terminal.await_args_list] == [
        "terminal_detach"
    ]
    assert ws.of_type("remote_terminal_error") == []
    assert ws.of_type("error") == [
        {
            "type": "error",
            "code": "attach_grant_expired",
            "message": "grant expired",
            "request_id": "in-1",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
        }
    ]
    assert session.grants == {}
    await relay.release_source(ws)


async def test_terminal_exit_routes_then_drops_the_attachment(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]

    assert (
        await relay.route_target_frame(
            session,
            TARGET_DEVICE,
            {"type": "terminal_exit", "terminal_id": "t1", "exit_code": 3},
        )
        is True
    )

    assert ws.of_type("remote_terminal_exit") == [
        {
            "type": "remote_terminal_exit",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "exit_code": 3,
        }
    ]
    assert session.grants == {}
    assert redis.empty()
    # Last attachment to that target went away, so its listener did too.
    assert session.listeners == {}
    manager.relay.try_send_command_to_runner.assert_awaited_with(
        TARGET_DEVICE,
        {"type": "terminal_unsubscribe", "runner_id": TARGET_DEVICE},
        require_local_connection=False,
    )
    await relay.release_source(ws)


async def test_target_error_for_pending_attach_reaches_source_and_drops_grant(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """A SETTLED refusal of a pending attach is forwarded and tears down at once.

    Spelled with ``attach_terminal_mismatch`` rather than
    ``attach_grant_unknown``: the latter is the one code that now takes the
    bounded re-present first (see the re-present block below), and the property
    pinned here — forwarded verbatim, grant dropped, registry emptied — is the
    one every OTHER target refusal still has.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)
    minted = _forwarded_attach(manager)["request_id"]
    session = relay._sessions[id(ws)]

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "request_id": minted,
            "code": "attach_terminal_mismatch",
            "message": "no such grant",
        },
    )

    assert routed is True
    assert ws.of_type("remote_terminal_error") == [
        {
            "type": "remote_terminal_error",
            "grant_jti": claims["jti"],
            "code": "attach_terminal_mismatch",
            "message": "no such grant",
            "request_id": "req-attach-1",
        }
    ]
    assert session.grants == {}
    assert redis.empty()


# ---------------------------------------------------------------------------
# ``attach_grant_unknown`` — ONE bounded re-present of the SAME grant
# ---------------------------------------------------------------------------
# The target learns of a grant by a push and by a 60 s catch-up poll. Lose the
# push and it answers ``attach_grant_unknown`` about a grant coord has already
# written and that lives 15 minutes — a RACE, not a verdict. The source treats
# the code as fatal and every retry mints a FRESH jti, so the poll tick that
# finally lands records a jti no later frame presents. What these pin is the
# remedy and its bounds: the SAME jti, re-presented ONCE, only while the relay
# still holds the grant live, and never for a code that is a settled no.


async def test_attach_grant_unknown_is_represented_once_with_the_same_jti(
    relay: RemoteTerminalRelay, redis: _FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The delay is bounded from above by the SOURCE's 20 s ATTACH_TIMEOUT: a
    # re-present that outruns it buys nothing, so pin that it is well under.
    assert 0 < rtr.ATTACH_REPRESENT_DELAY_SECONDS <= 5.0
    monkeypatch.setattr(_ATTACH_DELAY_MODULE, "ATTACH_REPRESENT_DELAY_SECONDS", 0)

    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)
    first = _forwarded_attach(manager)
    session = relay._sessions[id(ws)]

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "request_id": first["request_id"],
            "code": "attach_grant_unknown",
            "message": "no such grant",
        },
    )

    # Nothing reaches the source: the pane stays open, and the grant, its
    # Redis claim and the listener stay exactly as the first forward left them.
    assert routed is True
    assert ws.of_type("remote_terminal_error") == []
    assert list(session.grants) == [claims["jti"]]
    assert not redis.empty()

    await _drain_background(relay)

    frames = _forwarded_attaches(manager)
    assert len(frames) == 2, frames
    second = frames[1]
    # The SAME grant — minting a fresh one is the defect, not the remedy.
    assert second["remote"]["grant_jti"] == claims["jti"]
    assert second["remote"] == first["remote"]
    # A fresh WIRE id, so a duplicate answer to the first frame cannot be
    # credited to this one.
    assert second["request_id"] != first["request_id"]
    assert second["request_id"] in session.pending_attach

    # ONE shot. The second ``attach_grant_unknown`` is the answer, on the
    # unchanged fatal path: forwarded to the source and torn down.
    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "request_id": second["request_id"],
            "code": "attach_grant_unknown",
            "message": "no such grant",
        },
    )
    await _drain_background(relay)

    assert routed is True
    assert ws.of_type("remote_terminal_error") == [
        {
            "type": "remote_terminal_error",
            "grant_jti": claims["jti"],
            "code": "attach_grant_unknown",
            "message": "no such grant",
            "request_id": "req-attach-1",
        }
    ]
    # Never a third attempt — bounded, not a retry loop.
    assert len(_forwarded_attaches(manager)) == 2
    assert session.grants == {}
    assert redis.empty()


@pytest.mark.parametrize(
    "code",
    [
        # The relay and the target agree the capability is spent.
        "attach_grant_expired",
        # Settled noes: re-offering the same grant cannot change any of them.
        "attach_terminal_mismatch",
        "remote_attach_disabled",
        "session_not_local",
        # A target spelling the relay's own wrong-source verdict is namespaced
        # by ``namespace_target_code`` and is not the race either.
        "attach_grant_wrong_source",
    ],
)
async def test_settled_attach_refusal_is_never_represented(
    relay: RemoteTerminalRelay,
    redis: _FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
    code: str,
) -> None:
    monkeypatch.setattr(_ATTACH_DELAY_MODULE, "ATTACH_REPRESENT_DELAY_SECONDS", 0)
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)
    minted = _forwarded_attach(manager)["request_id"]
    session = relay._sessions[id(ws)]

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "request_id": minted,
            "code": code,
            "message": "settled",
        },
    )
    await _drain_background(relay)

    assert routed is True
    errors = ws.of_type("remote_terminal_error")
    assert len(errors) == 1, ws.sent
    assert errors[0]["code"] == rtr.namespace_target_code(code)
    assert errors[0]["request_id"] == "req-attach-1"
    # The grant was NOT re-offered, and the attachment is gone.
    assert len(_forwarded_attaches(manager)) == 1
    assert session.grants == {}
    assert redis.empty()


async def test_represent_preserves_cols_rows_and_have_offset(
    relay: RemoteTerminalRelay, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Geometry and the replay cursor survive the re-present.

    Rebuilding the frame instead of re-sending the cached one would drop all
    three: ``cols``/``rows`` would resize the pane, and a missing
    ``have_offset`` makes the target ship the whole ring tail, which the source
    renders as a DATA-LOSS marker in a pane that lost nothing.
    """
    monkeypatch.setattr(_ATTACH_DELAY_MODULE, "ATTACH_REPRESENT_DELAY_SECONDS", 0)
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    with _verify(claims):
        await relay.handle_source_frame(
            {
                "type": "remote_terminal_attach",
                "request_id": "req-reattach-1",
                "grant": "opaque.jwt.here",
                "cols": 203,
                "rows": 61,
                "have_offset": 4096,
            },
            SOURCE_DEVICE,
            manager,
            ws,
        )
    first = _forwarded_attach(manager)
    assert (first["cols"], first["rows"], first["have_offset"]) == (203, 61, 4096)
    session = relay._sessions[id(ws)]

    await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "request_id": first["request_id"],
            "code": "attach_grant_unknown",
            "message": "no such grant",
        },
    )
    await _drain_background(relay)

    second = _forwarded_attaches(manager)[1]
    assert second["cols"] == 203
    assert second["rows"] == 61
    assert second["have_offset"] == 4096
    # Everything but the wire id and the stamp is byte-identical to what the
    # source asked for.
    assert {
        k: v for k, v in second.items() if k not in ("request_id", "timestamp")
    } == {k: v for k, v in first.items() if k not in ("request_id", "timestamp")}
    await relay.release_source(ws)


async def test_first_attach_without_have_offset_does_not_gain_one_on_represent(
    relay: RemoteTerminalRelay, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A FIRST attach takes the tail arm deliberately, on the re-present too."""
    monkeypatch.setattr(_ATTACH_DELAY_MODULE, "ATTACH_REPRESENT_DELAY_SECONDS", 0)
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)
    first = _forwarded_attach(manager)
    assert "have_offset" not in first
    session = relay._sessions[id(ws)]

    await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "request_id": first["request_id"],
            "code": "attach_grant_unknown",
            "message": "no such grant",
        },
    )
    await _drain_background(relay)

    assert "have_offset" not in _forwarded_attaches(manager)[1]
    await relay.release_source(ws)


async def test_represented_attach_can_still_be_answered_and_binds(
    relay: RemoteTerminalRelay, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The whole point: the second presentation lands and the pane attaches."""
    monkeypatch.setattr(_ATTACH_DELAY_MODULE, "ATTACH_REPRESENT_DELAY_SECONDS", 0)
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)
    first = _forwarded_attach(manager)
    session = relay._sessions[id(ws)]

    await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "request_id": first["request_id"],
            "code": "attach_grant_unknown",
            "message": "no such grant",
        },
    )
    await _drain_background(relay)
    second = _forwarded_attaches(manager)[1]

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_attached",
            "request_id": second["request_id"],
            "terminal_id": "t1",
            "data": "cmluZw==",
            "start_offset": 0,
            "total_bytes_produced": 4,
        },
    )

    assert routed is True
    assert ws.of_type("remote_terminal_error") == []
    att = session.grants[claims["jti"]]
    assert att.attached is True
    assert att.terminal_id == "t1"
    # The source's own attach request id is echoed, so its waiter settles.
    attached = ws.of_type("remote_terminal_attached")
    assert attached and attached[0]["request_id"] == "req-attach-1"
    await relay.release_source(ws)


# The arms below are the re-present's RE-CHECK after the delay: the timer is
# armed on one state of the world and fires on another. Each one pins a way that
# state can move in the gap, and what the relay must do about it.


async def _arm_represent(
    relay: RemoteTerminalRelay, ws: _FakeWS, manager: Any, claims: dict[str, Any]
) -> Any:
    """Attach, answer ``attach_grant_unknown`` once, and return the session.

    The re-present task is ARMED but not yet run: ``create_task`` schedules it,
    and nothing here yields to the loop before the caller does.
    """
    await _attach(relay, ws, manager, claims)
    first = _forwarded_attach(manager)
    session = relay._sessions[id(ws)]
    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "request_id": first["request_id"],
            "code": "attach_grant_unknown",
            "message": "no such grant",
        },
    )
    assert routed is True
    assert session.grants[claims["jti"]].represented is True
    assert ws.of_type("remote_terminal_error") == []
    return session


async def test_represent_skipped_when_source_released_during_delay(
    relay: RemoteTerminalRelay, redis: _FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A source that went away in the gap is not re-offered on its behalf."""
    monkeypatch.setattr(_ATTACH_DELAY_MODULE, "ATTACH_REPRESENT_DELAY_SECONDS", 0)
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _arm_represent(relay, ws, manager, claims)

    await relay.release_source(ws)
    await _drain_background(relay)

    assert len(_forwarded_attaches(manager)) == 1
    assert redis.empty()


async def test_represent_evicts_when_grant_expired_during_delay(
    relay: RemoteTerminalRelay, redis: _FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A grant that lapsed in the gap is evicted with its expiry code, not re-sent.

    The relay's own verifier now agrees with the target, so the source is told
    the settled answer — under its original attach ``request_id``, so its
    waiter settles instead of timing out.
    """
    monkeypatch.setattr(_ATTACH_DELAY_MODULE, "ATTACH_REPRESENT_DELAY_SECONDS", 0)
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    session = await _arm_represent(relay, ws, manager, claims)
    att = session.grants[claims["jti"]]
    att.exp = int(time.time()) - 1

    await _drain_background(relay)

    assert len(_forwarded_attaches(manager)) == 1
    errors = ws.of_type("remote_terminal_error")
    assert len(errors) == 1, ws.sent
    assert errors[0]["code"] == att.expired_code() == rtr.CODE_GRANT_EXPIRED
    assert errors[0]["grant_jti"] == claims["jti"]
    assert errors[0]["request_id"] == "req-attach-1"
    assert session.grants == {}
    assert redis.empty()


@pytest.mark.parametrize("failure", ["returns_false", "raises"])
async def test_represent_to_a_gone_target_evicts_as_not_connected(
    relay: RemoteTerminalRelay,
    redis: _FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
    failure: str,
) -> None:
    """A target that dropped in the gap is a refusal, not a silent 20 s wait.

    Both shapes of "the send did not land" — a ``False`` receipt from the
    liveness gate and an exception — take the same path: the attachment is
    evicted and the source gets ``target_not_connected`` under its own attach
    ``request_id``.
    """
    monkeypatch.setattr(_ATTACH_DELAY_MODULE, "ATTACH_REPRESENT_DELAY_SECONDS", 0)
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    session = await _arm_represent(relay, ws, manager, claims)
    if failure == "returns_false":
        manager.send_terminal.return_value = False
    else:
        manager.send_terminal.side_effect = RuntimeError("socket gone")

    await _drain_background(relay)

    # The re-present WAS attempted (the mock records the call either way)...
    assert len(_forwarded_attaches(manager)) == 2
    # ...and no wire id is left behind for a stray answer to be credited to.
    # (Both the explicit withdrawal and the eviction's own sweep of the grant's
    # pending entries guarantee this; the assertion pins the outcome, not which.)
    assert session.pending_attach == {}
    errors = ws.of_type("remote_terminal_error")
    assert len(errors) == 1, ws.sent
    assert errors[0]["code"] == rtr.CODE_TARGET_NOT_CONNECTED
    assert errors[0]["request_id"] == "req-attach-1"
    assert session.grants == {}
    assert redis.empty()


@pytest.mark.parametrize(
    "code", ["attach_grant_unknown", "remote_create_grant_unknown"]
)
async def test_refused_create_is_never_represented(
    relay: RemoteTerminalRelay,
    redis: _FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
    code: str,
) -> None:
    """A create is not idempotent: re-offering one risks a second PTY.

    Pinned for both spellings a target might use, including the attach one, so
    a target answering a create with the ATTACH code still lands on the fatal
    path. Several guards exclude a create independently (its kind, the RPC it
    correlates to, and the absence of a cached attach frame); this pins the
    outcome they jointly promise rather than any one of them.
    """
    monkeypatch.setattr(_ATTACH_DELAY_MODULE, "ATTACH_REPRESENT_DELAY_SECONDS", 0)
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _create(relay, ws, manager, claims)
    minted = _forwarded_create(manager)["request_id"]
    session = relay._sessions[id(ws)]

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "request_id": minted,
            "code": code,
            "message": "no such grant",
        },
    )
    await _drain_background(relay)

    assert routed is True
    assert len(_forwarded_creates(manager)) == 1
    assert _forwarded_attaches(manager) == []
    errors = ws.of_type("remote_terminal_error")
    assert len(errors) == 1, ws.sent
    assert errors[0]["code"] == rtr.namespace_target_code(code)
    assert errors[0]["request_id"] == "req-create-1"
    assert session.grants == {}
    _assert_only_the_create_claim_survives(redis, claims)


async def test_uncorrelated_grant_unknown_naming_a_pending_attach_is_not_represented(
    relay: RemoteTerminalRelay, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Only an answer to OUR attach RPC arms the re-present.

    A remote-marked refusal with no ``request_id`` of ours is resolved by the
    ``grant_jti`` the TARGET supplied (``_attachment_by_remote_mark``). That can
    name a pending, unattached attach grant, which passes every attachment-side
    check of ``_should_represent_attach``. What keeps it off the re-present is
    that it did not correlate off ``pending_attach``, and this is the one case
    where that guard is the only one.
    """
    monkeypatch.setattr(_ATTACH_DELAY_MODULE, "ATTACH_REPRESENT_DELAY_SECONDS", 0)
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    att = session.grants[claims["jti"]]
    assert att.attached is False and att.attach_frame is not None

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "code": "attach_grant_unknown",
            "message": "no such grant",
            "remote": {"grant_jti": claims["jti"]},
        },
    )
    await _drain_background(relay)

    assert routed is True
    assert att.represented is False
    assert len(_forwarded_attaches(manager)) == 1
    errors = ws.of_type("remote_terminal_error")
    assert len(errors) == 1, ws.sent
    assert errors[0]["code"] == "attach_grant_unknown"
    assert errors[0]["grant_jti"] == claims["jti"]
    await relay.release_source(ws)


async def test_unrelated_target_frames_are_ignored(relay: RemoteTerminalRelay) -> None:
    ws = _FakeWS()
    manager = _manager()
    await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    before = len(ws.sent)

    for frame in (
        {"type": "terminal_sessions", "request_id": "someone-elses"},
        {"type": "terminal_buffer_response", "request_id": "not-mine", "data": "x"},
        {"type": "error", "request_id": "not-mine", "message": "nope"},
        # A MOBILE watcher's own request-correlated error for OUR terminal:
        # not remote-marked, so never handed to the source.
        {
            "type": "error",
            "request_id": "mobile-1",
            "terminal_id": "t1",
            "message": "x",
        },
        {"type": "error", "message": "generic"},
        {"type": "terminal_attached", "request_id": "not-mine", "terminal_id": "t9"},
        # The source's OWN attach request id, replayed by someone else on the
        # channel: it was never on the wire, so it correlates nothing.
        {
            "type": "terminal_attached",
            "request_id": "req-attach-1",
            "terminal_id": "t9",
        },
    ):
        assert await relay.route_target_frame(session, TARGET_DEVICE, frame) is False
    assert ws.sent[before:] == []
    await relay.release_source(ws)


async def test_remote_marked_error_falls_back_to_the_terminal_route(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "terminal_id": "t1",
            "remote": {"source_device_id": SOURCE_DEVICE},
            "code": "attach_terminal_mismatch",
            "message": "wrong terminal",
        },
    )

    assert routed is True
    assert ws.of_type("remote_terminal_error") == [
        {
            "type": "remote_terminal_error",
            "grant_jti": claims["jti"],
            "code": "attach_terminal_mismatch",
            "message": "wrong terminal",
            "terminal_id": "t1",
        }
    ]
    await relay.release_source(ws)


async def test_remote_marked_error_naming_a_foreign_grant_is_ignored(
    relay: RemoteTerminalRelay,
) -> None:
    """A jti hint that matches no grant here is another source's refusal.

    Falling back to the terminal route would deliver that refusal to us under
    OUR grant's jti. Only a frame carrying no jti at all may use the terminal.
    """
    ws = _FakeWS()
    manager = _manager()
    await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]

    for frame in (
        {
            "type": "error",
            "terminal_id": "t1",
            "remote": {"source_device_id": SOURCE_DEVICE, "grant_jti": "not-ours"},
            "code": "attach_terminal_mismatch",
            "message": "wrong terminal",
        },
        {
            "type": "error",
            "terminal_id": "t1",
            "grant_jti": "not-ours-either",
            "code": "attach_terminal_mismatch",
            "message": "wrong terminal",
        },
    ):
        assert await relay.route_target_frame(session, TARGET_DEVICE, frame) is False

    assert ws.of_type("remote_terminal_error") == []
    await relay.release_source(ws)


# ---------------------------------------------------------------------------
# Post-attach frames — only for a registered, bound grant on this socket
# ---------------------------------------------------------------------------


async def test_input_for_unregistered_grant_is_refused(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_input",
            "grant_jti": str(uuid4()),
            "terminal_id": "t1",
            "data": "bHM=",
        },
    )

    errors = ws.of_type("error")
    assert len(errors) == 1
    assert errors[0]["code"] == "attach_not_registered"
    manager.send_terminal.assert_not_called()


async def test_input_before_terminal_bound_is_refused(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)
    manager.send_terminal.reset_mock()

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_input",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "data": "bHM=",
        },
    )

    assert ws.of_type("error")[0]["code"] == "attach_not_registered"
    manager.send_terminal.assert_not_called()
    await relay.release_source(ws)


async def test_input_after_attach_forwards_with_remote_block(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    manager.send_terminal.reset_mock()

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_input",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "data": "bHM=",
        },
    )
    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_resize",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "cols": 80,
            "rows": 24,
        },
    )
    # Wrong terminal for this grant: refused, not forwarded.
    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_input",
            "grant_jti": claims["jti"],
            "terminal_id": "t-other",
            "data": "bHM=",
        },
    )

    assert manager.send_terminal.await_count == 2
    remote = {"source_device_id": SOURCE_DEVICE, "grant_jti": claims["jti"]}
    input_frame = manager.send_terminal.await_args_list[0].args[1]
    assert input_frame["type"] == "terminal_input"
    assert input_frame["terminal_id"] == "t1"
    assert input_frame["data"] == "bHM="
    assert input_frame["remote"] == remote
    resize_frame = manager.send_terminal.await_args_list[1].args[1]
    assert resize_frame["type"] == "terminal_resize"
    assert (resize_frame["cols"], resize_frame["rows"]) == (80, 24)
    assert resize_frame["remote"] == remote
    assert ws.of_type("error")[-1]["code"] == "attach_not_registered"
    await relay.release_source(ws)


async def test_buffer_roundtrip_is_correlated_by_minted_request_id(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    manager.send_terminal.reset_mock()

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_buffer",
            "request_id": "buf-1",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "from_offset": 10,
        },
    )
    frame = manager.send_terminal.await_args.args[1]
    assert frame["type"] == "terminal_buffer"
    minted = frame["request_id"]
    assert isinstance(minted, str) and minted != "buf-1"
    assert (frame["terminal_id"], frame["from_offset"]) == ("t1", 10)
    assert frame["remote"]["grant_jti"] == claims["jti"]
    assert session.pending_buffer == {minted: ("buf-1", claims["jti"])}

    # The source's own id is not on the wire, so a reply under it is nobody's.
    assert (
        await relay.route_target_frame(
            session,
            TARGET_DEVICE,
            {"type": "terminal_buffer_response", "request_id": "buf-1", "data": "x"},
        )
        is False
    )
    # A reply under the minted id for a terminal this grant does not hold is
    # dropped, not handed over.
    assert (
        await relay.route_target_frame(
            session,
            TARGET_DEVICE,
            {
                "type": "terminal_buffer_response",
                "request_id": minted,
                "terminal_id": "t-other",
                "data": "x",
            },
        )
        is False
    )
    assert ws.of_type("remote_terminal_buffer") == []

    # Re-issue (the mismatch consumed the pending entry) and answer properly.
    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_buffer",
            "request_id": "buf-1",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "from_offset": 10,
        },
    )
    minted = manager.send_terminal.await_args.args[1]["request_id"]
    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_buffer_response",
            "request_id": minted,
            "terminal_id": "t1",
            "data": "YWJj",
            "start_offset": 10,
            "total_bytes_produced": 13,
        },
    )
    assert routed is True
    assert ws.of_type("remote_terminal_buffer") == [
        {
            "type": "remote_terminal_buffer",
            "request_id": "buf-1",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "data": "YWJj",
            "start_offset": 10,
            "ring_start_offset": None,
            "total_bytes_produced": 13,
        }
    ]
    assert session.pending_buffer == {}
    await relay.release_source(ws)


async def test_two_sources_with_equal_request_ids_do_not_cross_bind(
    relay: RemoteTerminalRelay,
) -> None:
    ws_a = _FakeWS()
    ws_b = _FakeWS()
    manager = _manager()
    claims_a = await _attached(relay, ws_a, manager, terminal_id="t1", request_id="r")
    claims_b = await _attached(relay, ws_b, manager, terminal_id="t2", request_id="r")
    session_a = relay._sessions[id(ws_a)]
    session_b = relay._sessions[id(ws_b)]
    manager.send_terminal.reset_mock()

    for ws, claims, terminal in ((ws_a, claims_a, "t1"), (ws_b, claims_b, "t2")):
        await _send(
            relay,
            ws,
            manager,
            {
                "type": "remote_terminal_buffer",
                "request_id": "buf-1",
                "grant_jti": claims["jti"],
                "terminal_id": terminal,
            },
        )
    minted_a = manager.send_terminal.await_args_list[0].args[1]["request_id"]
    minted_b = manager.send_terminal.await_args_list[1].args[1]["request_id"]
    assert minted_a != minted_b

    # The target answers A's request. Both listeners see it; only A delivers.
    reply = {
        "type": "terminal_buffer_response",
        "request_id": minted_a,
        "terminal_id": "t1",
        "data": "QQ==",
    }
    assert await relay.route_target_frame(session_a, TARGET_DEVICE, reply) is True
    assert await relay.route_target_frame(session_b, TARGET_DEVICE, reply) is False
    assert [f["request_id"] for f in ws_a.of_type("remote_terminal_buffer")] == [
        "buf-1"
    ]
    assert ws_a.of_type("remote_terminal_buffer")[0]["grant_jti"] == claims_a["jti"]
    assert ws_b.of_type("remote_terminal_buffer") == []
    assert session_b.pending_buffer == {minted_b: ("buf-1", claims_b["jti"])}
    await relay.release_source(ws_a)
    await relay.release_source(ws_b)


async def test_detach_forwards_and_drops(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    manager.send_terminal.reset_mock()

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_detach",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
        },
    )

    frame = manager.send_terminal.await_args.args[1]
    assert frame["type"] == "terminal_detach"
    assert frame["terminal_id"] == "t1"
    assert frame["remote"]["grant_jti"] == claims["jti"]
    assert session.grants == {}
    assert redis.empty()
    assert session.listeners == {}


async def test_detach_before_terminal_bound_releases_the_grant(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """A source may give up an attach the target never answered."""
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    manager.send_terminal.reset_mock()

    await _send(
        relay,
        ws,
        manager,
        {"type": "remote_terminal_detach", "grant_jti": claims["jti"]},
    )

    assert ws.of_type("error") == []
    frame = manager.send_terminal.await_args.args[1]
    assert frame["type"] == "terminal_detach"
    assert frame["terminal_id"] is None
    assert frame["remote"]["grant_jti"] == claims["jti"]
    assert session.grants == {}
    assert session.pending_attach == {}
    assert redis.empty()
    assert session.listeners == {}
    # The grant is free again.
    await _attach(relay, ws, manager, claims, request_id="req-attach-2")
    assert ws.of_type("error") == []
    await relay.release_source(ws)


async def test_release_source_detaches_and_reclaims_everything(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    pubsub = redis.pubsubs[0]
    manager.send_terminal.reset_mock()

    await relay.release_source(ws)

    detach = manager.send_terminal.await_args.args[1]
    assert detach["type"] == "terminal_detach"
    assert detach["remote"]["grant_jti"] == claims["jti"]
    assert redis.empty()
    assert id(ws) not in relay._sessions
    assert pubsub.closed is True
    assert pubsub.close_count == 1
    manager.relay.try_send_command_to_runner.assert_awaited_with(
        TARGET_DEVICE,
        {"type": "terminal_unsubscribe", "runner_id": TARGET_DEVICE},
        require_local_connection=False,
    )
    # A stranger socket is a no-op.
    await relay.release_source(_FakeWS())


# ---------------------------------------------------------------------------
# Listener task — frames off the pubsub reach the source; a dying listener
# cleans up after itself
# ---------------------------------------------------------------------------


async def test_listener_routes_pubsub_frames_to_the_source(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)
    pubsub = redis.pubsubs[0]
    minted = _forwarded_attach(manager)["request_id"]

    pubsub.push(
        {"type": "terminal_attached", "request_id": minted, "terminal_id": "t1"}
    )
    pubsub.push({"type": "terminal_output", "terminal_id": "t1", "data": "aGk="})
    pubsub.push({"type": "terminal_output", "terminal_id": "t-other", "data": "no"})
    await _settle(lambda: len(ws.sent) >= 2)

    assert [f["type"] for f in ws.sent] == [
        "remote_terminal_attached",
        "remote_terminal_output",
    ]
    assert ws.sent[0]["request_id"] == "req-attach-1"
    assert ws.sent[1]["data"] == "aGk="
    assert (
        redis.hashes[rtr.terminal_key(TARGET_DEVICE, "t1")]["grant_jti"]
        == (claims["jti"])
    )
    await relay.release_source(ws)
    assert pubsub.close_count == 1


async def test_dying_listener_closes_its_pubsub_and_unregisters(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    pubsub = redis.pubsubs[0]
    (_, task) = session.listeners[TARGET_DEVICE]
    manager.send_terminal.reset_mock()
    manager.relay.try_send_command_to_runner.reset_mock()

    pubsub.push(ConnectionError("pubsub connection lost"))
    await _settle(task.done)

    assert task.done()
    assert task.exception() is None  # swallowed and logged, not re-raised
    assert pubsub.closed is True
    assert session.listeners == {}
    # The route is dead, so the attachment it carried does not linger: the
    # source is told, the target is told to unbind, the registry is released
    # and the runner-side subscribe this listener opened is matched.
    assert ws.of_type("remote_terminal_error") == [
        {
            "type": "remote_terminal_error",
            "grant_jti": claims["jti"],
            "code": "listener_lost",
            "message": "return route to the target was lost",
            "terminal_id": "t1",
        }
    ]
    assert session.grants == {}
    assert redis.empty()
    detach = manager.send_terminal.await_args.args[1]
    assert detach["type"] == "terminal_detach"
    assert detach["remote"]["grant_jti"] == claims["jti"]
    manager.relay.try_send_command_to_runner.assert_awaited_once_with(
        TARGET_DEVICE,
        {"type": "terminal_unsubscribe", "runner_id": TARGET_DEVICE},
        require_local_connection=False,
    )
    # A later attach to the same target gets a fresh listener.
    await _attached(relay, ws, manager, terminal_id="t2", request_id="r2")
    assert TARGET_DEVICE in session.listeners
    assert len(redis.pubsubs) == 2
    await relay.release_source(ws)
    assert pubsub.close_count == 1
    assert redis.pubsubs[1].close_count == 1


async def test_listener_stopped_from_inside_itself_closes_once(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """``terminal_exit`` on the last attachment stops the listener routing it."""
    ws = _FakeWS()
    manager = _manager()
    await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    pubsub = redis.pubsubs[0]
    (_, task) = session.listeners[TARGET_DEVICE]

    pubsub.push({"type": "terminal_exit", "terminal_id": "t1", "exit_code": 0})
    await _settle(lambda: pubsub.close_count > 0 and not relay._background)

    assert ws.of_type("remote_terminal_exit")[0]["exit_code"] == 0
    assert task.done() and task.cancelled()
    assert session.listeners == {}
    assert pubsub.close_count == 1
    manager.relay.try_send_command_to_runner.assert_awaited_with(
        TARGET_DEVICE,
        {"type": "terminal_unsubscribe", "runner_id": TARGET_DEVICE},
        require_local_connection=False,
    )
    await relay.release_source(ws)


# ---------------------------------------------------------------------------
# Listener lifecycle — characterization (relay-split plan Phase 0)
# ---------------------------------------------------------------------------
# Plan ``2026-10-04-web-remote-terminal-relay-is-one-class-of-four-protocols``
# moves the listener group into its own collaborator. These pin the branches
# the suite above left uncovered, so the move is checked against behaviour and
# not only against the happy path.

OTHER_TARGET = str(uuid4())

# The stream terminator ``_RawPubSub.listen()`` returns on: the shape of a
# pubsub whose connection closed cleanly rather than raising.
_END_OF_STREAM = object()


class _RawPubSub(_FakePubSub):
    """``listen()`` yields the RAW messages pushed, not wrapped frames.

    So a test can deliver what a real pubsub also delivers (a ``subscribe``
    confirmation, a ``str`` payload, a non-object or unparseable body) and
    end the stream cleanly with ``_END_OF_STREAM``.
    """

    async def listen(self) -> AsyncIterator[dict[str, Any]]:
        while True:
            item = await self.queue.get()
            if item is _END_OF_STREAM:
                return
            if isinstance(item, Exception):
                raise item
            yield item


class _RawRedis(_FakeRedis):
    def pubsub(self) -> _FakePubSub:
        ps = _RawPubSub()
        self.pubsubs.append(ps)
        return ps


async def _attached_to(
    relay: RemoteTerminalRelay,
    ws: _FakeWS,
    manager: Any,
    target_device_id: str,
    *,
    terminal_id: str,
    request_id: str,
) -> dict[str, Any]:
    """``_attached`` against an explicit target device."""
    claims = _claims(
        attach={
            "target_device_id": target_device_id,
            "target_session_id": str(uuid4()),
            "terminal_id": None,
        }
    )
    await _attach(relay, ws, manager, claims, request_id=request_id)
    assert ws.of_type("error") == [], ws.sent
    minted = _forwarded_attach(manager)["request_id"]
    routed = await relay.route_target_frame(
        relay._sessions[id(ws)],
        target_device_id,
        {"type": "terminal_attached", "request_id": minted, "terminal_id": terminal_id},
    )
    assert routed is True
    return claims


async def test_listener_skips_unroutable_messages_and_keeps_routing() -> None:
    """A non-message, a non-object body or an unparseable one ends nothing."""
    redis = _RawRedis()
    relay = RemoteTerminalRelay(redis_client=redis, subscriber_client=redis)
    ws = _FakeWS()
    manager = _manager()
    await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    pubsub = redis.pubsubs[0]
    (_, task) = session.listeners[TARGET_DEVICE]

    pubsub.push({"type": "subscribe", "channel": "x", "data": 1})
    pubsub.push({"type": "message", "data": "not json"})
    pubsub.push({"type": "message", "data": json.dumps([1, 2])})
    # A ``str`` body (a pubsub with ``decode_responses``), not ``bytes``.
    pubsub.push(
        {
            "type": "message",
            "data": json.dumps(
                {"type": "terminal_output", "terminal_id": "t1", "data": "aGk="}
            ),
        }
    )
    await _settle(lambda: bool(ws.of_type("remote_terminal_output")))

    (out,) = ws.of_type("remote_terminal_output")
    assert out["data"] == "aGk="
    assert ws.of_type("remote_terminal_error") == []
    assert not task.done()
    assert session.listeners[TARGET_DEVICE][1] is task
    await relay.release_source(ws)
    assert pubsub.close_count == 1


async def test_listener_that_reconnected_is_lost_like_a_dead_one() -> None:
    """A repeated confirmation is a reconnect, so output may have been missed."""
    redis = _RawRedis()
    relay = RemoteTerminalRelay(redis_client=redis, subscriber_client=redis)
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    pubsub = redis.pubsubs[0]
    (_, task) = session.listeners[TARGET_DEVICE]

    # The first subscribe is confirmed once per channel.
    for number, channel in enumerate(pubsub.channels, start=1):
        pubsub.push({"type": "subscribe", "channel": channel, "data": number})
    pubsub.push({"type": "message", "data": "not json"})
    await _settle(pubsub.queue.empty)
    assert not task.done()

    pubsub.push({"type": "subscribe", "channel": pubsub.channels[0], "data": 1})
    await _settle(lambda: pubsub.closed)

    assert TARGET_DEVICE not in session.listeners
    assert [
        (error["code"], error["grant_jti"])
        for error in ws.of_type("remote_terminal_error") + ws.of_type("error")
    ] == [("listener_lost", claims["jti"])]


async def test_listener_whose_stream_ends_cleanly_is_lost_like_a_dead_one() -> None:
    """``listen()`` returning (no exception) still tears its route down."""
    redis = _RawRedis()
    relay = RemoteTerminalRelay(redis_client=redis, subscriber_client=redis)
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    pubsub = redis.pubsubs[0]
    (_, task) = session.listeners[TARGET_DEVICE]

    pubsub.push(_END_OF_STREAM)
    await _settle(task.done)

    assert task.done() and task.exception() is None
    assert session.listeners == {}
    assert pubsub.closed is True
    (err,) = ws.of_type("remote_terminal_error")
    assert err["code"] == "listener_lost"
    assert err["grant_jti"] == claims["jti"]
    assert session.grants == {}
    assert redis.empty()
    await relay.release_source(ws)


async def test_cancelled_pubsub_subscribe_closes_it(
    relay: RemoteTerminalRelay, redis: _FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    pubsub = _FakePubSub()
    monkeypatch.setattr(
        pubsub, "subscribe", AsyncMock(side_effect=asyncio.CancelledError)
    )
    monkeypatch.setattr(redis, "pubsub", lambda: pubsub)

    with pytest.raises(asyncio.CancelledError):
        await _attach(relay, _FakeWS(), _manager(), _claims())

    assert pubsub.closed is True


async def test_failed_pubsub_subscribe_closes_it_and_is_a_typed_refusal(
    relay: RemoteTerminalRelay, redis: _FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    pubsub = _FakePubSub()
    monkeypatch.setattr(
        pubsub, "subscribe", AsyncMock(side_effect=ConnectionError("redis down"))
    )
    monkeypatch.setattr(redis, "pubsub", lambda: pubsub)
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()

    await _attach(relay, ws, manager, claims)

    assert ws.of_type("error") == [
        {
            "type": "error",
            "code": "attach_registry_unavailable",
            "message": "attachment registry temporarily unavailable",
            "request_id": "req-attach-1",
            "grant_jti": claims["jti"],
        }
    ]
    assert pubsub.closed is True
    session = relay._sessions[id(ws)]
    assert session.listeners == {}
    assert session.subscriptions == {}
    assert session.grants == {}
    assert redis.empty()
    manager.send_terminal.assert_not_called()
    manager.relay.try_send_command_to_runner.assert_not_called()


async def test_failed_terminal_subscribe_leaves_the_attach_standing_unsubscribed(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """The runner-side subscribe is best effort; a failed one is never matched."""
    ws = _FakeWS()
    manager = _manager()
    manager.relay.try_send_command_to_runner = AsyncMock(
        side_effect=ConnectionError("runner channel down")
    )
    claims = _claims()

    await _attach(relay, ws, manager, claims)

    assert ws.of_type("error") == []
    assert _forwarded_attach(manager)["remote"]["grant_jti"] == claims["jti"]
    session = relay._sessions[id(ws)]
    assert TARGET_DEVICE in session.listeners
    assert session.subscriptions[TARGET_DEVICE].counted is False
    await relay.release_source(ws)
    # Only the failed subscribe: no unsubscribe for a count never raised.
    manager.relay.try_send_command_to_runner.assert_awaited_once()
    assert (
        manager.relay.try_send_command_to_runner.await_args.args[1]["type"]
        == "terminal_subscribe"
    )


async def test_pubsub_teardown_failures_are_swallowed(
    relay: RemoteTerminalRelay, redis: _FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    pubsub = _FakePubSub()
    aclose = AsyncMock(side_effect=ConnectionError("gone"))
    monkeypatch.setattr(pubsub, "aclose", aclose)
    monkeypatch.setattr(redis, "pubsub", lambda: pubsub)
    ws = _FakeWS()
    manager = _manager()
    await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    (_, task) = session.listeners[TARGET_DEVICE]

    await relay.release_source(ws)

    assert task.cancelled()
    assert session.listeners == {}
    aclose.assert_awaited()
    # The runner-side unsubscribe still went out after the failed close.
    assert (
        manager.relay.try_send_command_to_runner.await_args.args[1]["type"]
        == "terminal_unsubscribe"
    )
    assert redis.empty()


async def test_failed_terminal_unsubscribe_is_swallowed(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    sent: list[str] = []

    async def _publish(target: str, cmd: dict[str, Any], **_: Any) -> RunnerSend:
        sent.append(cmd["type"])
        if cmd["type"] == "terminal_unsubscribe":
            raise ConnectionError("runner channel down")
        return RunnerSend.SENT

    manager.relay.try_send_command_to_runner = AsyncMock(side_effect=_publish)
    await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]

    await relay.release_source(ws)

    assert sent == ["terminal_subscribe", "terminal_unsubscribe"]
    assert session.subscriptions == {}
    assert session.listeners == {}
    assert redis.empty()


async def test_a_failing_eviction_still_closes_the_lost_listener(
    relay: RemoteTerminalRelay, redis: _FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    ws = _FakeWS()
    await _attached(relay, ws, _manager())
    session = relay._sessions[id(ws)]
    pubsub, task = session.listeners[TARGET_DEVICE]
    monkeypatch.setattr(relay, "_evict", AsyncMock(side_effect=ValueError("bad frame")))

    pubsub.push(ConnectionError("pubsub died"))
    await asyncio.gather(task, return_exceptions=True)

    assert pubsub.closed is True


async def test_cancelling_the_stop_still_closes_the_listener(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    await _attached(relay, ws, _manager())
    session = relay._sessions[id(ws)]
    pubsub, _ = session.listeners[TARGET_DEVICE]

    stop = asyncio.create_task(relay.listeners._stop_listener(session, TARGET_DEVICE))
    await asyncio.sleep(0)
    stop.cancel()
    await asyncio.gather(stop, return_exceptions=True)

    assert stop.cancelled()
    assert pubsub.closed is True


async def test_listener_lost_evicts_only_that_targets_attachments(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    lost = await _attached_to(
        relay, ws, manager, TARGET_DEVICE, terminal_id="t1", request_id="r1"
    )
    kept = await _attached_to(
        relay, ws, manager, OTHER_TARGET, terminal_id="t2", request_id="r2"
    )
    session = relay._sessions[id(ws)]
    (_, task) = session.listeners[TARGET_DEVICE]
    (_, other_task) = session.listeners[OTHER_TARGET]

    redis.pubsubs[0].push(ConnectionError("pubsub connection lost"))
    await _settle(task.done)

    (err,) = ws.of_type("remote_terminal_error")
    assert err["code"] == "listener_lost"
    assert err["grant_jti"] == lost["jti"]
    assert list(session.grants) == [kept["jti"]]
    assert list(session.listeners) == [OTHER_TARGET]
    assert not other_task.done()
    assert rtr.terminal_key(OTHER_TARGET, "t2") in redis.hashes
    assert rtr.terminal_key(TARGET_DEVICE, "t1") not in redis.hashes
    await relay.release_source(ws)


# ---------------------------------------------------------------------------
# A registration that outlived its socket — the forward must not claim success
# ---------------------------------------------------------------------------
#
# The device-WS teardown SKIPS ``manager.unregister`` whenever a newer
# connection already claimed the key (``devices_ws_skip_unregister_superseded``,
# which exists so an old handler cannot cancel the live connection's listener).
# Under reconnect churn that leaves a registered socket whose ASGI handler has
# exited, and ``is_runner_connected`` — registration, not liveness — kept
# answering True for it. ``send_terminal`` then returned True, the attach was
# LOGGED as forwarded, and ``target_not_connected`` (the refusal that exists
# for exactly this case) could never fire, so the source sat through its own
# 20s timeout in silence.


class _DeadWS(_FakeWS):
    """A registered socket whose handler has exited.

    ``client_state`` is DISCONNECTED while ``application_state`` is still
    CONNECTED, which is the shape Starlette actually leaves behind: its
    ``send`` never reads ``client_state``, so the send reaches the server and
    raises there (uvicorn's ``Unexpected ASGI message 'websocket.send', after
    sending 'websocket.close'`` — the line the incident logged seven of at the
    millisecond of the forward). A guard on ``application_state`` alone would
    read this socket as live, which is why the check is on ``client_state``.
    """

    def __init__(self) -> None:
        super().__init__()
        self.client_state = WebSocketState.DISCONNECTED
        self.application_state = WebSocketState.CONNECTED


class _LiveWS(_FakeWS):
    """The same socket before its handler exited — the positive control."""

    def __init__(self) -> None:
        super().__init__()
        self.client_state = WebSocketState.CONNECTED
        self.application_state = WebSocketState.CONNECTED


def _manager_over(registry: Any, redis: _FakeRedis) -> Any:
    """``_manager()`` with the REAL forward path behind ``send_terminal``.

    ``_manager()`` stubs that bool to a fixed value, which is precisely the
    assumption under test: the bool is produced by
    ``TerminalRelayService.send_terminal_to_runner`` off the connection
    registry, and the defect was that it said True for a socket that was gone.
    """
    manager = _manager()
    terminal = TerminalRelayService(redis, redis, registry)
    manager.send_terminal = AsyncMock(side_effect=terminal.send_terminal_to_runner)
    return manager


def _runner_direction(redis: _FakeRedis) -> list[dict[str, Any]]:
    """Everything published onto the target's mobile→runner terminal channel."""
    channel = f"runner:terminal:{TARGET_DEVICE}"
    return [msg for ch, msg in redis.published if ch == channel]


async def test_attach_to_a_registration_that_outlived_its_socket_is_refused(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    registry = WebSocketConnectionRegistry()
    registry.register_runner(TARGET_DEVICE, _DeadWS())
    manager = _manager_over(registry, redis)
    ws = _FakeWS()

    # The stale entry is still there — this test is not about removing it.
    assert registry.is_runner_connected(TARGET_DEVICE) is True
    assert registry.is_runner_socket_live(TARGET_DEVICE) is False

    await _attach(relay, ws, manager, _claims())

    # Refused, correlated to the source's own request id, and nothing reached
    # the target's runner-direction channel.
    assert [e["code"] for e in ws.of_type("error")] == ["target_not_connected"]
    assert ws.of_type("error")[0]["request_id"] == "req-attach-1"
    assert manager.send_terminal.await_args.args[1]["type"] == "terminal_attach"
    assert _runner_direction(redis) == []
    # Said plainly: the forward does not report success into a dead socket.
    assert await manager.send_terminal(TARGET_DEVICE, {"type": "probe"}) is False
    # Nothing is left registered: no grant, no listener, no Redis rows.
    assert relay._sessions[id(ws)].grants == {}
    assert relay._sessions[id(ws)].listeners == {}
    assert redis.empty()
    # And the ratchet does not tighten: reaching the refusal reaches
    # ``_drop_attachment``, so the ``terminal_subscribe`` ``_ensure_listener``
    # sent is matched on the way out. While the forward reported success this
    # never ran, and every failed attach left the target's device-wide output
    # firehose switched on for good.
    assert [
        c.args[1]["type"]
        for c in manager.relay.try_send_command_to_runner.await_args_list
    ] == ["terminal_subscribe", "terminal_unsubscribe"]


async def test_attach_over_a_live_socket_still_forwards(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """The positive control for the check above — it must not refuse everything."""
    registry = WebSocketConnectionRegistry()
    registry.register_runner(TARGET_DEVICE, _LiveWS())
    manager = _manager_over(registry, redis)
    ws = _FakeWS()

    assert registry.is_runner_socket_live(TARGET_DEVICE) is True

    await _attach(relay, ws, manager, _claims())

    assert ws.of_type("error") == [], ws.sent
    assert [f["type"] for f in _runner_direction(redis)] == ["terminal_attach"]
    assert relay._sessions[id(ws)].grants != {}
    await relay.release_source(ws)


async def test_runner_disconnected_settles_the_pending_attach_and_unsubscribes(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """The target's socket dies with the attach unanswered.

    ``RunnerWebSocketManager.unregister`` publishes ``runner_disconnected`` on
    the target's response channel; before the arm that consumes it, the frame
    fell off the end of the dispatch and the source waited out its own
    timeout. Two things are pinned here: the pending attach is SETTLED (the
    reply carries the source's own ``request_id``, via ``_evict``'s
    unanswered-attach fallback), and the runner-side ``terminal_subscribe``
    ``_ensure_listener`` sent is MATCHED by an unsubscribe — which is what
    stops each failed attach ratcheting the target's device-wide output
    firehose permanently on.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    pubsub = redis.pubsubs[0]
    (_, task) = session.listeners[TARGET_DEVICE]
    # Forwarded and unanswered: exactly the state the incident left behind.
    assert session.grants[claims["jti"]].attached is False
    assert session.pending_attach != {}
    manager.relay.try_send_command_to_runner.assert_awaited_once_with(
        TARGET_DEVICE,
        {"type": "terminal_subscribe", "runner_id": TARGET_DEVICE},
        require_local_connection=True,
    )
    manager.relay.try_send_command_to_runner.reset_mock()
    manager.send_terminal.reset_mock()

    pubsub.push(
        {
            "type": "runner_disconnected",
            "runner_id": TARGET_DEVICE,
            "timestamp": "2026-09-20T00:00:00+00:00",
        }
    )
    await _settle(lambda: pubsub.close_count > 0 and not relay._background)

    assert ws.of_type("remote_terminal_error") == [
        {
            "type": "remote_terminal_error",
            "grant_jti": claims["jti"],
            "code": "target_not_connected",
            "message": "target device's relay socket disconnected",
            "request_id": "req-attach-1",
        }
    ]
    assert task.done() and task.cancelled()
    assert session.grants == {}
    assert session.pending_attach == {}
    assert session.listeners == {}
    assert redis.empty()
    # The ratchet: one subscribe in, one unsubscribe out.
    manager.relay.try_send_command_to_runner.assert_awaited_once_with(
        TARGET_DEVICE,
        {"type": "terminal_unsubscribe", "runner_id": TARGET_DEVICE},
        require_local_connection=False,
    )
    await relay.release_source(ws)


async def test_unsubscribe_is_published_cross_replica_on_every_teardown_path(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """The ``terminal_unsubscribe`` never rides the in-process runner gate.

    The runner's ``terminal_subscriber_count`` is process-lifetime and
    forwarding latches on ``count > 0``, so an unsubscribe dropped because the
    target's socket moved to another replica (or was momentarily deregistered
    here) leaves that device's terminal firehose on for good. Both teardown
    paths — ``_stop_listener`` via the last detach, and ``_listener_lost`` via
    a self-terminated listener — must publish with
    ``require_local_connection=False`` so Redis carries it to whichever replica
    holds the socket. The subscribe stays locally gated, by decision: the
    attach already fails closed when the target is not local.
    """
    # Path 1: the last attachment to the target is dropped -> _stop_listener.
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager)
    manager.relay.try_send_command_to_runner.assert_awaited_once_with(
        TARGET_DEVICE,
        {"type": "terminal_subscribe", "runner_id": TARGET_DEVICE},
        require_local_connection=True,
    )
    manager.relay.try_send_command_to_runner.reset_mock()
    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_detach",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
        },
    )
    await _settle(lambda: not relay._background)
    assert ws.of_type("remote_terminal_error") == [], ws.sent
    assert relay._sessions[id(ws)].listeners == {}
    assert relay._sessions[id(ws)].subscriptions == {}
    manager.relay.try_send_command_to_runner.assert_awaited_once_with(
        TARGET_DEVICE,
        {"type": "terminal_unsubscribe", "runner_id": TARGET_DEVICE},
        require_local_connection=False,
    )
    await relay.release_source(ws)

    # Path 2: the listener dies on its own -> _listener_lost.
    ws2 = _FakeWS()
    manager2 = _manager()
    await _attached(relay, ws2, manager2)
    session = relay._sessions[id(ws2)]
    pubsub, task = session.listeners[TARGET_DEVICE]
    manager2.relay.try_send_command_to_runner.reset_mock()
    pubsub.push(RuntimeError("pubsub connection lost"))
    await _settle(lambda: task.done() and not relay._background)
    assert session.listeners == {}
    assert session.subscriptions == {}
    manager2.relay.try_send_command_to_runner.assert_awaited_once_with(
        TARGET_DEVICE,
        {"type": "terminal_unsubscribe", "runner_id": TARGET_DEVICE},
        require_local_connection=False,
    )
    await relay.release_source(ws2)


async def test_no_unsubscribe_without_a_published_subscribe(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """One unsubscribe per PUBLISHED subscribe — never one for a dropped one.

    The subscribe rides the local gate and the unsubscribe does not, and the
    runner's counter is shared by every subscriber. So a socket whose
    subscribe was dropped (target not local: ``try_send_command_to_runner``
    answered NOT_CONNECTED) must send NO unsubscribe on teardown — published
    cross-replica, that frame would decrement a count a PEER subscriber on
    the replica holding the socket is relying on, and switch that peer's
    output off. Drives two of the teardown routes: the attach refused for a
    non-local target (``_drop_attachment`` -> ``_stop_listener``), and
    ``release_source`` on a socket that was attached over a dropped
    subscribe. Every other route (``_evict``, ``_reap_expired``,
    ``runner_disconnected``, ``_listener_lost``) reaches the same
    ``_unsubscribe_runner`` gate.
    """
    # Route 1: the subscribe is dropped and the attach is refused.
    ws = _FakeWS()
    manager = _manager(target_connected=False)
    manager.relay.try_send_command_to_runner.return_value = RunnerSend.NOT_CONNECTED
    await _attach(relay, ws, manager, _claims())
    await _settle(lambda: not relay._background)
    assert [f["code"] for f in ws.of_type("error")] == ["target_not_connected"]
    session = relay._sessions[id(ws)]
    assert session.grants == {} and session.listeners == {}
    assert session.subscriptions == {}
    assert [
        c.args[1]["type"]
        for c in manager.relay.try_send_command_to_runner.await_args_list
    ] == ["terminal_subscribe"]
    await relay.release_source(ws)
    assert [
        c.args[1]["type"]
        for c in manager.relay.try_send_command_to_runner.await_args_list
    ] == ["terminal_subscribe"]

    # Route 2: the subscribe is dropped but the attach goes through (the two
    # gates differ: a registered-but-dead socket can pass one and not the
    # other, and the target's subscription can come back in between). Release must still
    # send nothing.
    ws2 = _FakeWS()
    manager2 = _manager()
    manager2.relay.try_send_command_to_runner.return_value = RunnerSend.NOT_CONNECTED
    await _attached(relay, ws2, manager2)
    assert relay._sessions[id(ws2)].subscriptions[TARGET_DEVICE].counted is False
    await relay.release_source(ws2)
    await _settle(lambda: not relay._background)
    assert [
        c.args[1]["type"]
        for c in manager2.relay.try_send_command_to_runner.await_args_list
    ] == ["terminal_subscribe"]


async def test_subscribe_landing_after_its_listener_is_gone_is_matched_at_once(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """A listener torn down during the subscribe's own await orphans nothing.

    ``_ensure_listener`` registers the listener, then awaits the publish. If
    the listener is stopped during that await, its teardown's unsubscribe
    finds no record and sends nothing — and had the publish then merely
    recorded the subscribe, nothing later would ever match that increment.
    The publish must notice the listener is gone and send the matching
    unsubscribe immediately.
    """
    ws = _FakeWS()
    manager = _manager()
    sent: list[str] = []

    async def _publish(target: str, cmd: dict[str, Any], **_: Any) -> RunnerSend:
        sent.append(cmd["type"])
        if cmd["type"] == "terminal_subscribe":
            # Tear the listener down while the subscribe is in flight.
            session = relay._sessions[id(ws)]
            await relay.listeners._stop_listener(session, target)
        return RunnerSend.SENT

    manager.relay.try_send_command_to_runner = AsyncMock(side_effect=_publish)
    await _attach(relay, ws, manager, _claims())
    await _settle(lambda: not relay._background)

    session = relay._sessions[id(ws)]
    assert session.listeners == {}
    assert session.subscriptions == {}
    assert sent == ["terminal_subscribe", "terminal_unsubscribe"]
    assert manager.relay.try_send_command_to_runner.await_args_list[-1].kwargs == {
        "require_local_connection": False
    }
    await relay.release_source(ws)
    assert sent == ["terminal_subscribe", "terminal_unsubscribe"]


async def test_runner_disconnected_for_a_target_we_hold_nothing_on_is_not_ours(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """It is a device-wide notice every watcher of the channel sees."""
    ws = _FakeWS()
    manager = _manager()
    session = relay._session_for(ws, SOURCE_DEVICE, manager)

    routed = await relay.route_target_frame(
        session, TARGET_DEVICE, {"type": "runner_disconnected"}
    )

    assert routed is False
    assert ws.sent == []


async def test_every_target_frame_leaves_a_positive_routing_receipt(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """The success path logs, so a reply that never came is readable as such.

    Nothing logged a target frame arriving or being routed, so the only
    evidence a refusal had been delivered was a DOWNSTREAM side effect
    (``remote_terminal_listener_cancelled``) — and reading an absence as a
    verdict is how the silent attach stayed invisible. ``terminal_output`` is
    the firehose and stays at debug; everything else is an info line.
    """
    ws = _FakeWS()
    manager = _manager()
    await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]

    def receipts(method: Any) -> list[tuple[Any, Any]]:
        return [
            (c.kwargs["frame_type"], c.kwargs["routed"])
            for c in method.call_args_list
            if c.args and c.args[0] == "remote_terminal_target_frame_routed"
        ]

    with patch.object(relay_target_frames, "logger", MagicMock()) as log:
        ours = await relay.route_target_frame(
            session,
            TARGET_DEVICE,
            {"type": "terminal_output", "terminal_id": "t1", "data": "x"},
        )
        stranger = await relay.route_target_frame(
            session,
            TARGET_DEVICE,
            {"type": "terminal_output", "terminal_id": "someone-elses", "data": "x"},
        )
        uncorrelated = await relay.route_target_frame(
            session,
            TARGET_DEVICE,
            {"type": "terminal_attached", "request_id": "never-minted"},
        )
        # A target-supplied type is admitted only as a string: a log field is
        # not a transfer channel.
        nonsense = await relay.route_target_frame(session, TARGET_DEVICE, {"type": 42})

    assert (ours, stranger, uncorrelated, nonsense) == (True, False, False, False)
    assert receipts(log.debug) == [
        ("terminal_output", True),
        ("terminal_output", False),
    ]
    assert receipts(log.info) == [("terminal_attached", False), (None, False)]
    await relay.release_source(ws)


# ---------------------------------------------------------------------------
# devices_ws wiring — the new family goes through the relay, the old path is
# byte-for-byte what it was
# ---------------------------------------------------------------------------


async def test_router_hands_source_frames_to_the_relay() -> None:
    manager = _manager()
    ws = _FakeWS()
    msg = {"type": "remote_terminal_attach", "request_id": "r", "grant": "x"}
    with patch.object(
        devices_ws.remote_terminal_relay, "handle_source_frame", AsyncMock()
    ) as h:
        await devices_ws._route_device_message(msg, "dev-1", "user-1", manager, 7, ws)
    h.assert_awaited_once_with(msg, "dev-1", manager, ws)
    manager.send_terminal_response_to_mobiles.assert_not_called()


async def test_router_survives_a_relay_exception() -> None:
    """A defect in the relay must not end the SOURCE device's socket loop."""
    manager = _manager()
    ws = _FakeWS()
    msg = {"type": "remote_terminal_attach", "request_id": "r", "grant": "x"}
    with patch.object(
        devices_ws.remote_terminal_relay,
        "handle_source_frame",
        AsyncMock(side_effect=RuntimeError("boom")),
    ):
        await devices_ws._route_device_message(msg, "dev-1", "user-1", manager, 7, ws)
    with patch.object(
        devices_ws.remote_terminal_relay,
        "publish_target_frame",
        AsyncMock(side_effect=RuntimeError("boom")),
    ):
        await devices_ws._route_device_message(
            {"type": "terminal_attached", "request_id": "r"}, "dev-1", "user-1", manager
        )


async def test_router_publishes_terminal_attached_on_the_remote_only_channel() -> None:
    manager = _manager()
    msg = {
        "type": "terminal_attached",
        "request_id": "r",
        "terminal_id": "t1",
        "data": "",
    }
    with patch.object(
        devices_ws.remote_terminal_relay, "publish_target_frame", AsyncMock()
    ) as p:
        await devices_ws._route_device_message(msg, "dev-1", "user-1", manager)
    p.assert_awaited_once_with("dev-1", msg)
    # Mobile watchers never see it — the mobile path is unchanged.
    manager.send_terminal_response_to_mobiles.assert_not_called()


async def test_router_leaves_terminal_output_on_the_mobile_path_only() -> None:
    """``terminal_output`` is NOT handed to any device socket by the router.

    The existing publish to ``runner:terminal_response:{device}`` is the only
    thing that happens; the source's own listener filters that channel by
    terminal id. A terminal nobody attached therefore reaches no device.
    """
    manager = _manager()
    msg = {"type": "terminal_output", "terminal_id": "t1", "data": "aGk="}
    with (
        patch.object(
            devices_ws.remote_terminal_relay, "handle_source_frame", AsyncMock()
        ) as h,
        patch.object(
            devices_ws.remote_terminal_relay, "publish_target_frame", AsyncMock()
        ) as p,
    ):
        await devices_ws._route_device_message(msg, "dev-1", "user-1", manager)
    manager.send_terminal_response_to_mobiles.assert_awaited_once_with("dev-1", msg)
    h.assert_not_called()
    p.assert_not_called()


async def test_router_remote_marked_error_without_request_id_goes_remote_only() -> None:
    manager = _manager()
    msg = {
        "type": "error",
        "code": "attach_grant_expired",
        "remote": {"grant_jti": "j"},
    }
    with patch.object(
        devices_ws.remote_terminal_relay, "publish_target_frame", AsyncMock()
    ) as p:
        await devices_ws._route_device_message(msg, "dev-1", "user-1", manager)
    p.assert_awaited_once_with("dev-1", msg)
    manager.send_terminal_response_to_mobiles.assert_not_called()


async def test_publish_target_frame_uses_the_remote_only_channel(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    msg = {"type": "terminal_attached", "request_id": "r", "terminal_id": "t1"}
    await relay.publish_target_frame(TARGET_DEVICE, msg)
    assert redis.published == [
        (f"runner:remote_terminal_response:{TARGET_DEVICE}", msg)
    ]


async def test_remote_only_target_frame_predicate() -> None:
    assert rtr.is_remote_only_target_frame({"type": "terminal_attached"}) is True
    assert rtr.is_remote_only_target_frame({"type": "error", "grant_jti": "j"}) is True
    assert (
        rtr.is_remote_only_target_frame({"type": "error", "remote": {"grant_jti": "j"}})
        is True
    )
    # Request-correlated errors keep their existing route (mobile channel).
    assert (
        rtr.is_remote_only_target_frame(
            {"type": "error", "request_id": "r", "remote": {}}
        )
        is False
    )
    # A generic error stays dropped, exactly as before.
    assert rtr.is_remote_only_target_frame({"type": "error", "message": "x"}) is False
    assert rtr.is_remote_only_target_frame({"type": "terminal_output"}) is False
    # A refusal the target typed `remote_terminal_error` is admitted on every
    # shape, correlated or not, marked or not — nothing else consumes that
    # type, and the shape the runner's `AttachRefusal::SessionNotLocal`
    # actually sends (a MINTED request_id, no `remote` block) is precisely the
    # one the two `error` conditions would have gone on discarding.
    assert rtr.is_remote_only_target_frame({"type": "remote_terminal_error"}) is True
    assert (
        rtr.is_remote_only_target_frame(
            {"type": "remote_terminal_error", "request_id": "r", "code": "x"}
        )
        is True
    )


# ---------------------------------------------------------------------------
# Phase 5 backpressure + reattach offset — the two translations the runner side
# documented as OWED by the relay and covered only defensively on its end.
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_flow_frame_is_admitted_and_retyped_to_terminal_flow(
    relay: RemoteTerminalRelay,
) -> None:
    """A source's `remote_terminal_flow` must REACH the target as `terminal_flow`.

    Fails on the unfixed relay for the reason that matters: the frame was not in
    `SOURCE_FRAME_TYPES` at all, so it was refused as an unknown source type and
    the target never learned to withhold output. Backpressure existed on the
    source's `EmissionGate` and stopped at the wire.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    manager.send_terminal.reset_mock()

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_flow",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "paused": True,
        },
    )

    assert manager.send_terminal.await_count == 1
    frame = manager.send_terminal.await_args_list[0].args[1]
    assert frame["type"] == "terminal_flow"
    assert frame["terminal_id"] == "t1"
    assert frame["paused"] is True
    # The target refuses a flow frame carrying no remote block
    # (`remote_block_required`), so the block is not optional here.
    assert frame["remote"]["grant_jti"] == claims["jti"]
    assert frame["remote"]["source_device_id"] == SOURCE_DEVICE


@pytest.mark.asyncio
async def test_flow_resume_is_forwarded_verbatim(relay: RemoteTerminalRelay) -> None:
    """`paused: false` must travel too — a resume that never lands is a pane
    silenced forever, which is strictly worse than no backpressure at all."""
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    manager.send_terminal.reset_mock()

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_flow",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "paused": False,
        },
    )

    frame = manager.send_terminal.await_args_list[0].args[1]
    assert frame["type"] == "terminal_flow"
    assert frame["paused"] is False


@pytest.mark.asyncio
async def test_flow_for_a_terminal_this_grant_does_not_hold_is_refused(
    relay: RemoteTerminalRelay,
) -> None:
    """Gated exactly like `terminal_input`. Without this, one attachment could
    pause a pane belonging to another."""
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    manager.send_terminal.reset_mock()

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_flow",
            "grant_jti": claims["jti"],
            "terminal_id": "t-other",
            "paused": True,
        },
    )

    assert manager.send_terminal.await_count == 0


@pytest.mark.asyncio
async def test_reattach_preserves_have_offset(relay: RemoteTerminalRelay) -> None:
    """`have_offset` must survive the `remote_terminal_attach` -> `terminal_attach`
    retype.

    Fails on the unfixed relay, which never named the field. The target reads its
    absence as "this source holds nothing", ships the whole ring tail, and the
    source then sees a gap where none existed and writes a DATA-LOSS marker into
    a pane that lost nothing.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    with _verify(claims):
        await relay.handle_source_frame(
            {
                "type": "remote_terminal_attach",
                "request_id": "req-reattach",
                "grant": "opaque.jwt.here",
                "cols": 120,
                "rows": 40,
                "have_offset": 4096,
            },
            SOURCE_DEVICE,
            manager,
            ws,
        )

    assert ws.of_type("error") == [], ws.sent
    frame = _forwarded_attach(manager)
    assert frame["have_offset"] == 4096


@pytest.mark.asyncio
async def test_first_attach_omits_have_offset_rather_than_sending_null(
    relay: RemoteTerminalRelay,
) -> None:
    """A FIRST attach genuinely has nothing, and must take the tail arm
    deliberately — by the field's absence, not by a null the target would have to
    special-case."""
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)

    assert ws.of_type("error") == [], ws.sent
    frame = _forwarded_attach(manager)
    assert "have_offset" not in frame


# ---------------------------------------------------------------------------
# Phase 5, the other half — what the relay must carry BACK once the flow frame
# and the reattach offset reach the target at all. Admitting the pause without
# routing the resume's resync loses exactly the output the pause withheld.
# ---------------------------------------------------------------------------


def _resync(claims: dict[str, Any], **overrides: Any) -> dict[str, Any]:
    """The ring the target volunteers after a flow RESUME that skipped frames.

    Shaped from the runner's own emitter (``handle_terminal_flow``,
    ``FlowTransition::Resumed { skipped: true }``): marked with the grant and
    a ``remote`` echo, and correlated by NOTHING — ``terminal_flow`` is
    fire-and-forget, so ``request_id`` echoes back null.
    """
    frame: dict[str, Any] = {
        "type": "terminal_buffer_response",
        "terminal_id": "t1",
        "grant_jti": claims["jti"],
        "remote": {"source_device_id": SOURCE_DEVICE, "grant_jti": claims["jti"]},
        "data": "cmVzeW5j",
        # The resync ships the WHOLE ring, so the emitter sets both offsets from
        # the same `get_scrollback_buffer()` value — unlike the attach reply,
        # which ships a bounded tail and so reports a `ring_start_offset` BELOW
        # its `start_offset`. Kept equal here because this fixture is the only
        # description of the wire shape in this repo, and a divergence in it
        # would be read as the contract.
        "start_offset": 100,
        "ring_start_offset": 100,
        "total_bytes_produced": 106,
        "request_id": None,
    }
    frame.update(overrides)
    return frame


@pytest.mark.asyncio
async def test_flow_resume_resync_reaches_the_source(
    relay: RemoteTerminalRelay,
) -> None:
    """The resume's ring must reach the source, correlated by GRANT not by id.

    Fails on the unfixed relay: ``terminal_buffer_response`` was
    correlate-or-drop against ``pending_buffer``, and this frame answers a
    ``terminal_flow`` the relay sent with no request id at all. So the bytes the
    target withheld while paused were discarded at the relay — the one failure
    backpressure exists to prevent, reachable only because #1294 admitted the
    flow frame that closes the target's gate in the first place.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    before = len(ws.sent)

    routed = await relay.route_target_frame(session, TARGET_DEVICE, _resync(claims))

    assert routed is True
    assert ws.sent[before:] == [
        {
            "type": "remote_terminal_buffer",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "data": "cmVzeW5j",
            "start_offset": 100,
            "ring_start_offset": 100,
            "total_bytes_produced": 106,
        }
    ]
    # No request_id, and that absence is the routing instruction: the source
    # splices an uncorrelated ring from its own offset, and resolves a
    # `history:` waiter only for one it asked for.
    assert "request_id" not in ws.sent[before]
    assert session.pending_buffer == {}
    await relay.release_source(ws)


@pytest.mark.asyncio
async def test_flow_resume_resync_naming_a_foreign_grant_is_ignored(
    relay: RemoteTerminalRelay,
) -> None:
    """Every source listening to this target sees every frame on its channel.

    A resync marked with a grant this socket does not hold is another source's
    withheld output; delivering it under OUR jti would splice a stranger's bytes
    into this pane. Same rule the remote-marked ``error`` route already applies.

    A REGRESSION GUARD, not evidence: on the unfixed relay both frames are
    refused for the trivial reason that correlate-or-drop refused EVERYTHING, so
    this passes either way and says nothing about the arm it names. Its siblings
    below — the cross-target and unbound-grant cases — DO fail without their
    fixes, and those are the ones that pin this arm's scoping.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    before = len(ws.sent)

    for frame in (
        _resync(claims, grant_jti="not-ours", remote={"grant_jti": "not-ours"}),
        # Marked with our grant but naming a terminal it does not hold: a target
        # defect, and splicing it would corrupt the pane that IS ours.
        _resync(claims, terminal_id="t-other"),
    ):
        assert await relay.route_target_frame(session, TARGET_DEVICE, frame) is False

    assert ws.sent[before:] == []
    await relay.release_source(ws)


@pytest.mark.asyncio
async def test_unmarked_buffer_response_is_left_to_the_mobile_path(
    relay: RemoteTerminalRelay,
) -> None:
    """The mobile watchers share this channel and their replies carry no mark.

    The runner adds ``grant_jti`` / ``remote`` to a ``terminal_buffer_response``
    only for a remote request, so an unmarked one belongs to the operator-web
    path. It passed before this change and must keep passing: the point of the
    new arm is that it does not widen what the relay claims.
    """
    ws = _FakeWS()
    manager = _manager()
    await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    before = len(ws.sent)

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_buffer_response",
            "terminal_id": "t1",
            "data": "bW9iaWxl",
            "request_id": "a-mobile-watchers-own-id",
        },
    )

    assert routed is False
    assert ws.sent[before:] == []
    await relay.release_source(ws)


@pytest.mark.asyncio
async def test_ring_start_offset_survives_the_attach_reply(
    relay: RemoteTerminalRelay,
) -> None:
    """``ring_start_offset`` is the source's ``history_start``.

    Fails on the unfixed relay, which copied a known field set and did not name
    this one. The attach reply ships only a bounded TAIL, and this says where the
    ring actually begins — so without it ``RemotePaneIo::history_range()``
    returns ``None`` for every pane and the operator can never fetch the earlier
    output the target still holds. Not a degraded lazy scrollback: an absent one,
    with nothing in either log to say so.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    minted = _forwarded_attach(manager)["request_id"]

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_attached",
            "request_id": minted,
            "terminal_id": "t1",
            "data": "dGFpbA==",
            "start_offset": 900,
            "ring_start_offset": 40,
            "total_bytes_produced": 904,
        },
    )

    assert routed is True
    attached = ws.of_type("remote_terminal_attached")[0]
    assert (attached["start_offset"], attached["ring_start_offset"]) == (900, 40)
    await relay.release_source(ws)


@pytest.mark.asyncio
async def test_history_request_forwards_both_ends_of_the_range(
    relay: RemoteTerminalRelay,
) -> None:
    """Lazy scrollback asks for a HALF-OPEN ``[from, to)`` and the target reads
    both ends.

    Fails on the unfixed relay, which forwarded only the lower bound — turning a
    request for the window above the attach seed into "everything from `from` to
    the end of the ring", which is the whole ring the tail arm existed to avoid
    shipping.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    manager.send_terminal.reset_mock()

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_buffer",
            "request_id": "history:1",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "from_offset": 40,
            "to_offset": 900,
        },
    )

    frame = manager.send_terminal.await_args.args[1]
    assert frame["type"] == "terminal_buffer"
    assert (frame["from_offset"], frame["to_offset"]) == (40, 900)
    await relay.release_source(ws)


@pytest.mark.asyncio
async def test_attach_buffer_request_omits_bounds_it_was_not_given(
    relay: RemoteTerminalRelay,
) -> None:
    """A whole-ring request must send neither bound rather than two nulls.

    The target branches on presence (``data.get("to_offset")``), and a null
    would be indistinguishable from an omission only by luck of that spelling.
    Passes either way — a guard on the new loop, not evidence for it.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    manager.send_terminal.reset_mock()

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_buffer",
            "request_id": "buf-whole",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
        },
    )

    frame = manager.send_terminal.await_args.args[1]
    assert "from_offset" not in frame
    assert "to_offset" not in frame
    await relay.release_source(ws)


@pytest.mark.asyncio
async def test_resync_on_another_targets_channel_is_not_routed_by_grant_alone(
    relay: RemoteTerminalRelay,
) -> None:
    """One socket, two targets, and the same terminal id on both.

    Terminal ids are per-DEVICE, so two machines both calling a pane `t1` is
    ordinary rather than unlikely. Resolving a marked frame by `grant_jti` alone
    therefore is not merely loose — it hands a frame that arrived on target B's
    channel to the attachment on target A, whose terminal check then PASSES
    because both are `t1`, and the source splices B's scrollback into A's pane.

    The terminal route always filtered on the channel (`by_terminal`); the grant
    route did not, and that asymmetry is what this pins.
    """
    ws = _FakeWS()
    manager = _manager()
    other_target = str(uuid4())
    claims_a = await _attached(relay, ws, manager, terminal_id="t1", request_id="ra")
    claims_b = _claims(
        attach={
            "target_device_id": other_target,
            "target_session_id": TARGET_SESSION,
            "terminal_id": None,
        }
    )
    await _attach(relay, ws, manager, claims_b, request_id="rb")
    session = relay._sessions[id(ws)]
    minted_b = _forwarded_attach(manager)["request_id"]
    assert (
        await relay.route_target_frame(
            session,
            other_target,
            {
                "type": "terminal_attached",
                "request_id": minted_b,
                "terminal_id": "t1",
                "data": "",
                "start_offset": 0,
                "total_bytes_produced": 0,
            },
        )
        is True
    )
    before = len(ws.sent)

    # B's channel, A's grant, a terminal id both of them hold.
    routed = await relay.route_target_frame(
        session, other_target, _resync(claims_a, data="Yi1zZWNyZXQ=")
    )

    assert routed is False
    assert ws.sent[before:] == []
    # The same rule on the error route, which shares the resolver.
    assert (
        await relay.route_target_frame(
            session,
            other_target,
            {
                "type": "error",
                "terminal_id": "t1",
                "grant_jti": claims_a["jti"],
                "code": "boom",
                "message": "b's refusal",
            },
        )
        is False
    )
    assert ws.sent[before:] == []
    await relay.release_source(ws)


@pytest.mark.asyncio
async def test_resync_for_a_grant_the_target_has_not_bound_is_refused(
    relay: RemoteTerminalRelay,
) -> None:
    """A registered-but-UNBOUND grant has `terminal_id is None`.

    So a marked frame naming that grant and no terminal cleared the guard on
    `None == None` and was forwarded with `terminal_id: None`. The correlated
    arm can never reach this — `pending_buffer` is written only after
    `_authorize(require_bound=True)` — so it is surface the unsolicited arm
    added, and the guard has to test boundness rather than equality.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)  # no terminal_attached: unbound
    session = relay._sessions[id(ws)]
    assert session.grants[claims["jti"]].attached is False
    before = len(ws.sent)

    for frame in (
        {
            "type": "terminal_buffer_response",
            "grant_jti": claims["jti"],
            "remote": {"grant_jti": claims["jti"]},
            "data": "aGk=",
        },
        _resync(claims, terminal_id=None),
    ):
        assert await relay.route_target_frame(session, TARGET_DEVICE, frame) is False

    assert ws.sent[before:] == []
    await relay.release_source(ws)


# ---------------------------------------------------------------------------
# Remote CREATE (plan `2026-09-11-headless-runner-parity-from-a-headed-runner`)
#
# What is pinned here is the SEPARATION of the two capabilities. A create
# grant is addressed by DEVICE and carries no session, so it must travel a
# door that does not require one; and it buys exactly one spawn, so it must
# not be spendable on the frames an attach grant buys. Where the terminal
# LANDS is the target's decision and is pinned on the target
# (`mcp::remote_terminal::create_gate_tests` in qontinui-runner) — this relay
# deliberately carries the caller's preference through rather than deciding
# it here.
# ---------------------------------------------------------------------------


def _assert_only_the_create_claim_survives(
    redis: _FakeRedis, claims: dict[str, Any]
) -> None:
    """A finished CREATE leaves its single-use claim behind — and nothing else.

    Review finding 4. ``_drop_attachment`` is shared with attach, where
    re-presenting a grant is the legitimate reattach path, so it deleted
    ``claim_key`` for a create too — freeing the jti for the rest of its
    15-minute life. The barriers left were a PROCESS-LOCAL tombstone on the
    target and coord's ``consumed_at``, set by a detached single-attempt POST:
    a coord blip during it plus a target restart inside the TTL let the source
    replay the identical frame into a second PTY, once per restart.

    The claim was written ``SET NX EXAT``, so leaving it IS the single-use
    window — it cannot outlive the grant it guards.
    """
    assert redis.hashes == {}, redis.hashes
    assert set(redis.strings) == {rtr.claim_key(claims["jti"])}, redis.strings
    assert redis.expiry[rtr.claim_key(claims["jti"])] == claims["exp"]


def _create_claims(**overrides: Any) -> dict[str, Any]:
    """A CREATE grant: a target DEVICE and, deliberately, no session at all."""
    claims: dict[str, Any] = {
        "sub": "create-grant:" + str(uuid4()),
        "sub_type": "create_grant",
        "device_id": SOURCE_DEVICE,
        "user_id": str(uuid4()),
        "tenant_id": str(uuid4()),
        "create": {"target_device_id": TARGET_DEVICE},
        "iat": int(time.time()),
        "exp": int(time.time()) + 900,
        "jti": str(uuid4()),
    }
    claims.update(overrides)
    return claims


async def _create(
    relay: RemoteTerminalRelay,
    ws: _FakeWS,
    manager: Any,
    claims: Any,
    *,
    request_id: str = "req-create-1",
    **frame: Any,
) -> None:
    with _verify(claims):
        await relay.handle_source_frame(
            {
                "type": "remote_terminal_create",
                "request_id": request_id,
                "grant": "opaque.jwt.here",
                **frame,
            },
            SOURCE_DEVICE,
            manager,
            ws,
        )


def _forwarded_creates(manager: Any) -> list[dict[str, Any]]:
    """Every ``terminal_create`` frame the relay forwarded, in order."""
    return [
        c.args[1]
        for c in manager.send_terminal.await_args_list
        if c.args[1].get("type") == "terminal_create"
    ]


def _forwarded_create(manager: Any) -> dict[str, Any]:
    frames = _forwarded_creates(manager)
    assert frames, manager.send_terminal.await_args_list
    return frames[-1]


# Factories, not values — see the note on the attach parametrisation above.
@pytest.mark.parametrize(
    ("make_verifier_result", "expected_code"),
    [
        (
            lambda: CoordTokenInvalidError("token verification failed: bad signature"),
            "create_grant_invalid",
        ),
        (lambda: CoordTokenExpiredError("token expired"), "create_grant_expired"),
        (lambda: _create_claims(exp=int(time.time()) - 5), "create_grant_expired"),
        (lambda: _create_claims(device_id=str(uuid4())), "create_grant_wrong_source"),
        (lambda: _create_claims(create={}), "create_grant_invalid"),
        (
            lambda: _create_claims(create={"target_device_id": "not-a-uuid"}),
            "create_grant_invalid",
        ),
    ],
)
async def test_create_refused_with_typed_code_and_nothing_forwarded(
    relay: RemoteTerminalRelay,
    redis: _FakeRedis,
    make_verifier_result: Any,
    expected_code: str,
) -> None:
    ws = _FakeWS()
    manager = _manager()

    await _create(relay, ws, manager, make_verifier_result())

    errors = ws.of_type("error")
    assert len(errors) == 1, ws.sent
    assert errors[0]["code"] == expected_code
    assert errors[0]["request_id"] == "req-create-1"
    manager.send_terminal.assert_not_called()
    assert redis.empty()


async def test_an_attach_grant_cannot_send_a_create_frame(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """A NON-create grant may not spawn a PTY, whatever door it knocks on.

    The attach grant here is entirely valid — right source device, unexpired,
    coord-signed. It is refused on its ``sub_type`` alone, because spawning is
    a capability it was never minted for.
    """
    ws = _FakeWS()
    manager = _manager()

    await _create(relay, ws, manager, _claims())

    errors = ws.of_type("error")
    assert len(errors) == 1, ws.sent
    assert errors[0]["code"] == "create_grant_invalid"
    assert "not a create grant" in errors[0]["message"]
    manager.send_terminal.assert_not_called()
    assert redis.empty()


async def test_valid_create_forwards_terminal_create_under_a_create_block(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()

    await _create(
        relay,
        ws,
        manager,
        claims,
        cols=100,
        rows=30,
        title="headless",
        working_dir_key="workspace_root",
        working_dir="/somewhere/the/caller/likes",
        intent_repo="qontinui-runner",
    )

    assert ws.of_type("error") == [], ws.sent
    target, frame = manager.send_terminal.await_args.args
    assert target == TARGET_DEVICE
    assert frame["type"] == "terminal_create"
    # The id on the wire is the relay's, as for every other forwarded RPC.
    assert isinstance(frame["request_id"], str)
    assert frame["request_id"] != "req-create-1"
    # The block tells the target WHICH capability this is. Without the kind the
    # target reads it as an attach grant and refuses to spawn.
    assert frame["remote"] == {
        "source_device_id": SOURCE_DEVICE,
        "grant_jti": claims["jti"],
        "kind": "create",
    }
    # The caller's PREFERENCES ride through untouched — the target, which owns
    # the PTY, is the one that accepts or refuses them.
    assert frame["title"] == "headless"
    assert (frame["cols"], frame["rows"]) == (100, 30)
    assert frame["working_dir_key"] == "workspace_root"
    assert frame["working_dir"] == "/somewhere/the/caller/likes"
    assert frame["intent_repo"] == "qontinui-runner"

    # Registered like any other grant, and single use.
    record = await redis.hgetall(rtr.grant_key(claims["jti"]))
    assert record["kind"] == "create"
    # No session: the one the create is about does not exist yet.
    assert record["target_session_id"] == ""
    assert record["target_device_id"] == TARGET_DEVICE


async def test_an_attach_block_is_not_stamped_kind(
    relay: RemoteTerminalRelay,
) -> None:
    """The attach wire is unchanged: ``kind`` appears only for a create."""
    ws = _FakeWS()
    manager = _manager()
    await _attach(relay, ws, manager, _claims())
    assert "kind" not in _forwarded_attach(manager)["remote"]


async def test_a_create_grant_cannot_send_session_scoped_frames(
    relay: RemoteTerminalRelay,
) -> None:
    """The converse separation: a create grant holds no session and no PTY.

    Every frame below is one an ATTACH grant buys. Presented under the create
    grant's own jti — a grant this socket really does hold — each is refused as
    the wrong CAPABILITY rather than as an unknown grant, and none reaches the
    target.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _create(relay, ws, manager, claims)
    assert ws.of_type("error") == [], ws.sent
    manager.send_terminal.reset_mock()

    for msg in (
        {"type": "remote_terminal_input", "data": "eA=="},
        {"type": "remote_terminal_resize", "cols": 10, "rows": 10},
        {"type": "remote_terminal_buffer"},
        {"type": "remote_terminal_flow", "paused": True},
    ):
        ws.sent.clear()
        await _send(
            relay,
            ws,
            manager,
            {
                **msg,
                "request_id": "req-abuse",
                "grant_jti": claims["jti"],
                "terminal_id": "t1",
            },
        )
        errors = ws.of_type("error")
        assert len(errors) == 1, (msg["type"], ws.sent)
        assert errors[0]["code"] == "grant_wrong_kind", msg["type"]
        manager.send_terminal.assert_not_called()


async def test_terminal_created_routes_back_and_spends_the_grant(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _create(relay, ws, manager, claims)
    minted = _forwarded_create(manager)["request_id"]
    session = relay._sessions[id(ws)]

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_created",
            "request_id": minted,
            "terminal": {"id": "t-new", "title": "headless"},
        },
    )

    assert routed is True
    created = ws.of_type("remote_terminal_created")
    assert len(created) == 1, ws.sent
    assert created[0]["request_id"] == "req-create-1"
    assert created[0]["grant_jti"] == claims["jti"]
    assert created[0]["terminal_id"] == "t-new"
    # Spent: driving the new terminal needs an ATTACH grant, which coord mints
    # against the target's own attach preference.
    assert session.grants == {}
    _assert_only_the_create_claim_survives(redis, claims)


async def test_created_carries_coord_session_id_as_a_first_class_field(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """The source needs the coord session id to mint the ATTACH grant that
    drives what it just created, and the attach mint is session-addressed.

    It rides as a declared top-level field. The only zero-relay-change route
    was an undeclared key on ``terminal`` -- an object this relay forwards
    verbatim today, so it works right up until something validates that
    object, at which point create-then-attach breaks SILENTLY.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _create(relay, ws, manager, claims)
    minted = _forwarded_create(manager)["request_id"]
    session = relay._sessions[id(ws)]

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_created",
            "request_id": minted,
            "coord_session_id": SESSION_OF_NEW_TERMINAL,
            "terminal": {"id": "t-new", "title": "headless"},
        },
    )

    assert routed is True
    created = ws.of_type("remote_terminal_created")[0]
    assert created["coord_session_id"] == SESSION_OF_NEW_TERMINAL


async def test_created_still_reads_coord_session_id_from_the_terminal_object(
    relay: RemoteTerminalRelay,
) -> None:
    """A target that predates the declared field put it inside ``terminal``.

    Reading either place keeps that target working while the top-level field
    is the contract.
    """
    ws = _FakeWS()
    manager = _manager()
    await _create(relay, ws, manager, _create_claims())
    minted = _forwarded_create(manager)["request_id"]
    session = relay._sessions[id(ws)]

    await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_created",
            "request_id": minted,
            "terminal": {"id": "t-new", "coordSessionId": SESSION_OF_NEW_TERMINAL},
        },
    )
    assert (
        ws.of_type("remote_terminal_created")[0]["coord_session_id"]
        == SESSION_OF_NEW_TERMINAL
    )


async def test_a_created_with_no_coord_session_stays_absent_not_guessed(
    relay: RemoteTerminalRelay,
) -> None:
    """ "Created but not addressable" is the honest report.

    Inventing an id here would send the source off to mint an attach grant for
    a session that does not exist.
    """
    ws = _FakeWS()
    manager = _manager()
    await _create(relay, ws, manager, _create_claims())
    minted = _forwarded_create(manager)["request_id"]
    session = relay._sessions[id(ws)]

    await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_created",
            "request_id": minted,
            "terminal": {"id": "t-new"},
        },
    )
    created = ws.of_type("remote_terminal_created")[0]
    assert created["coord_session_id"] is None


async def test_a_terminal_created_we_did_not_mint_is_not_ours(
    relay: RemoteTerminalRelay,
) -> None:
    """The mobile path creates terminals on this same channel."""
    ws = _FakeWS()
    manager = _manager()
    await _create(relay, ws, manager, _create_claims())
    session = relay._sessions[id(ws)]

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_created",
            "request_id": "some-mobile-id",
            "terminal": {"id": "t-mobile"},
        },
    )
    assert routed is False
    assert ws.of_type("remote_terminal_created") == []


async def test_a_created_on_another_targets_channel_is_not_the_answer(
    relay: RemoteTerminalRelay,
) -> None:
    """Review finding 3, relay half.

    ``pending_create`` is keyed by request id ALONE. Without the target check a
    ``terminal_created`` arriving on device C's channel under a request id
    minted for device B correlated to B's attachment and was answered as B's —
    so the source minted an attach grant against whatever ``coord_session_id``
    that frame carried, labelled the tab B, and typed into a session on C. One
    socket routinely holds grants on several targets.

    The correlation is also put BACK: this frame was not the answer, and the
    device the grant actually names may still reply.
    """
    ws = _FakeWS()
    manager = _manager()
    await _create(relay, ws, manager, _create_claims())
    minted = _forwarded_create(manager)["request_id"]
    session = relay._sessions[id(ws)]
    other_device = str(uuid4())

    routed = await relay.route_target_frame(
        session,
        other_device,
        {
            "type": "terminal_created",
            "request_id": minted,
            "coord_session_id": SESSION_OF_NEW_TERMINAL,
            "terminal": {"id": "t-elsewhere"},
        },
    )

    assert routed is False
    assert ws.of_type("remote_terminal_created") == []
    assert minted in session.pending_create, "the real target may still answer"

    # …and the real target's reply still lands.
    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_created",
            "request_id": minted,
            "coord_session_id": SESSION_OF_NEW_TERMINAL,
            "terminal": {"id": "t-new"},
        },
    )
    assert routed is True
    assert ws.of_type("remote_terminal_created")[0]["terminal_id"] == "t-new"


@pytest.mark.parametrize(
    "reported",
    ["sess-abc", "", "   ", 7, None, {"id": str(uuid4())}, str(uuid4()) + "x"],
)
async def test_a_coord_session_id_that_is_not_a_uuid_is_dropped(
    relay: RemoteTerminalRelay, reported: Any
) -> None:
    """Review finding 3, relay half.

    The source turns this field straight into
    ``POST /coord/sessions/{id}/attach-grants``. Anything that is not a session
    uuid is "created but not addressable" — which the source already reports —
    rather than a value that travels on into a coord URL path.
    """
    ws = _FakeWS()
    manager = _manager()
    await _create(relay, ws, manager, _create_claims())
    minted = _forwarded_create(manager)["request_id"]
    session = relay._sessions[id(ws)]

    await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_created",
            "request_id": minted,
            "coord_session_id": reported,
            "terminal": {"id": "t-new"},
        },
    )
    assert ws.of_type("remote_terminal_created")[0]["coord_session_id"] is None


async def test_an_attached_on_another_targets_channel_is_not_the_answer(
    relay: RemoteTerminalRelay,
) -> None:
    """Review round 2, finding 4 — ``terminal_created``'s sibling.

    ``pending_attach`` is keyed by request id ALONE, on the same per-session
    dict and the same socket that ``terminal_created`` was fixed on in round 1.
    One socket routinely holds listeners for several targets, so the binding
    check belongs on both arms or on neither.

    Minted ids are ``uuid4().hex`` and only ever reach the device they were
    minted for, so a sibling target cannot guess one — this is defence-in-depth
    symmetry rather than a reachable hole, and it is applied because
    "unguessable" is a property of the id generator while this is a property of
    the router.
    """
    ws = _FakeWS()
    manager = _manager()
    await _attach(relay, ws, manager, _claims(), request_id="ra")
    minted = _forwarded_attach(manager)["request_id"]
    session = relay._sessions[id(ws)]
    other_device = str(uuid4())

    routed = await relay.route_target_frame(
        session,
        other_device,
        {
            "type": "terminal_attached",
            "request_id": minted,
            "terminal_id": "t-elsewhere",
            "data": "",
            "start_offset": 0,
            "total_bytes_produced": 0,
        },
    )

    assert routed is False
    assert ws.of_type("remote_terminal_attached") == []
    assert minted in session.pending_attach, "the real target may still answer"

    # …and the device the grant names still lands.
    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_attached",
            "request_id": minted,
            "terminal_id": "t1",
            "data": "",
            "start_offset": 0,
            "total_bytes_produced": 0,
        },
    )
    assert routed is True
    assert ws.of_type("remote_terminal_attached")[0]["terminal_id"] == "t1"
    await relay.release_source(ws)


async def test_a_target_error_on_another_targets_channel_is_not_the_answer(
    relay: RemoteTerminalRelay,
) -> None:
    """Review round 2, finding 4 — ``_route_target_error``'s three pops.

    ``pending_attach`` / ``pending_create`` / ``pending_buffer`` were all popped
    on the minted id alone, so an ``error`` arriving on another target's
    channel resolved the source's waiter — and, for the attach and create arms,
    dropped the grant on the socket as a "failed attach". All three now go
    through ``_pop_correlated``.
    """
    other_device = str(uuid4())

    # --- pending_attach -------------------------------------------------
    ws = _FakeWS()
    manager = _manager()
    await _attach(relay, ws, manager, _claims(), request_id="ra")
    minted = _forwarded_attach(manager)["request_id"]
    session = relay._sessions[id(ws)]

    assert (
        await relay.route_target_frame(
            session,
            other_device,
            {
                "type": "error",
                "request_id": minted,
                "code": "boom",
                "message": "not mine",
            },
        )
        is False
    )
    assert ws.of_type("remote_terminal_error") == []
    assert minted in session.pending_attach, "the grant must not be dropped"
    await relay.release_source(ws)

    # --- pending_create -------------------------------------------------
    ws = _FakeWS()
    manager = _manager()
    await _create(relay, ws, manager, _create_claims())
    minted = _forwarded_create(manager)["request_id"]
    session = relay._sessions[id(ws)]

    assert (
        await relay.route_target_frame(
            session,
            other_device,
            {
                "type": "error",
                "request_id": minted,
                "code": "boom",
                "message": "not mine",
            },
        )
        is False
    )
    assert ws.of_type("remote_terminal_error") == []
    assert minted in session.pending_create
    await relay.release_source(ws)

    # --- pending_buffer -------------------------------------------------
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    manager.send_terminal.reset_mock()
    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_buffer",
            "request_id": "buf-1",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "from_offset": 0,
        },
    )
    minted = manager.send_terminal.await_args.args[1]["request_id"]

    assert (
        await relay.route_target_frame(
            session,
            other_device,
            {
                "type": "error",
                "request_id": minted,
                "code": "boom",
                "message": "not mine",
            },
        )
        is False
    )
    assert ws.of_type("remote_terminal_error") == []
    assert minted in session.pending_buffer

    # The same rule on the buffer RESPONSE route, which shares the resolver.
    assert (
        await relay.route_target_frame(
            session,
            other_device,
            {
                "type": "terminal_buffer_response",
                "request_id": minted,
                "terminal_id": "t1",
                "data": "YWJj",
            },
        )
        is False
    )
    assert ws.of_type("remote_terminal_buffer") == []
    assert minted in session.pending_buffer

    # …and the device the grant names still gets its answer.
    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_buffer_response",
            "request_id": minted,
            "terminal_id": "t1",
            "data": "YWJj",
            "start_offset": 0,
            "total_bytes_produced": 3,
        },
    )
    assert routed is True
    assert ws.of_type("remote_terminal_buffer")[0]["data"] == "YWJj"
    await relay.release_source(ws)


async def test_a_target_may_not_spell_a_relay_code() -> None:
    """Review finding 8.

    ``code`` on a ``remote_terminal_error`` was taken straight off the target's
    frame, so a target could emit the RELAY's own verdicts — ``listener_lost``
    most plainly, a claim only the relay is in a position to make.

    ``attach_grant_expired`` is in BOTH vocabularies and stays pass-through on
    purpose, so the codes pinned here are every relay code but that one. The
    trade that carve-out makes is stated at ``TARGET_ERROR_CODES``: a target
    can close the source's pane repeatably by claiming the grant is gone, which
    is a pane-level DoS by the party you chose to attach to and not a privilege
    gain. An earlier draft of this
    docstring called it "discard live grants and re-mint in a loop"; there is
    no auto-remint path, and that claim was simply wrong (review round 4,
    item 4).
    """
    # Derived, not hand-listed: a hand list missed ``end_reply_timeout`` and
    # ``end_already_pending`` when #1593 added them, and still missed
    # ``create_grant_consumed``, ``buffer_backlog`` and the inline
    # ``attach_terminal_missing`` after that was fixed.
    # ``RELAY_ERROR_CODES`` sweeps every ``CODE_*`` constant, so a relay code
    # added later is pinned here without anyone remembering to.
    shared = {rtr.CODE_GRANT_EXPIRED}
    assert rtr.RELAY_ERROR_CODES & rtr.TARGET_ERROR_CODES == shared
    relay_only = sorted(rtr.RELAY_ERROR_CODES - shared)
    for code in relay_only:
        assert code not in rtr.TARGET_ERROR_CODES, code
        namespaced = rtr.namespace_target_code(code)
        assert namespaced == f"{rtr.TARGET_CODE_PREFIX}{code}", code
        assert namespaced not in relay_only

    # The target's own closed set passes through untouched.
    for code in rtr.TARGET_ERROR_CODES:
        assert rtr.namespace_target_code(code) == code, code
    # Spelled out, so dropping one from the set reddens this: the runner's
    # drain and dispatch-role refusals of a remote create, which its source UI
    # explains by name (``remoteCreate.ts``).
    for code in ["device_drained", "drain_unreadable", "role_closes_agent_lane"]:
        assert rtr.namespace_target_code(code) == code, code

    # Unusable input is a code, not a crash and not a blank.
    for junk in [None, 7, "", "   ", "!!!", {"code": "x"}]:
        assert rtr.namespace_target_code(junk) == rtr.TARGET_CODE_FALLBACK, junk

    # Structure cannot be smuggled through the field, and it is capped.
    assert rtr.namespace_target_code('a"b\nc') == f"{rtr.TARGET_CODE_PREFIX}a_b_c"
    assert (
        len(rtr.namespace_target_code("x" * 5000)) == len(rtr.TARGET_CODE_PREFIX) + 64
    )


async def test_the_namespacing_branch_never_produces_a_relay_code() -> None:
    """Review round 2, finding 3 — the assertion the test above lacked.

    Named for what it actually checks (review round 4, item 4). It used to be
    ``test_no_target_input_can_produce_a_relay_code``, which its own sweep
    contradicts three paragraphs down: a candidate in ``TARGET_ERROR_CODES`` is
    EXCUSED, because those two codes pass through by design. The property is
    about the namespacing branch, not about target input in general.

    The old test asserted every relay code maps to ``target_<code>``. It never
    asserted the REVERSE: that the namespacing branch cannot *produce* a relay
    code. It could not have, because one did — ``CODE_TARGET_NOT_CONNECTED`` is
    ``target_not_connected``, so a connected target answering ``not_connected``
    forged the relay's own "the target is not connected" verdict under the old
    ``target_`` prefix, and the docstring's claim that collision was impossible
    "by construction" was false.

    The property, stated exactly: the NAMESPACING branch never yields a relay
    code. The pass-through branch may — ``attach_grant_expired`` is in both
    vocabularies on purpose — so the documented intersection is the only
    permitted overlap.
    """
    # The collision itself, in every spelling that reduces to the same slug.
    for forgery in [
        "not_connected",
        "Not Connected",
        "not-connected",
        "  NOT CONNECTED  ",
    ]:
        assert rtr.namespace_target_code(forgery) != rtr.CODE_TARGET_NOT_CONNECTED, (
            forgery
        )
        assert rtr.namespace_target_code(forgery) not in rtr.RELAY_ERROR_CODES, forgery

    # The general property, swept over every relay code and a battery of
    # manglings a target could send in the hope of landing on one.
    def manglings(code: str) -> list[str]:
        out = [code, code.upper(), code.replace("_", "-"), f"  {code}  ", f"{code}!"]
        prefix = rtr.TARGET_CODE_PREFIX
        if code.startswith(prefix):
            out.append(code[len(prefix) :])
        # Every proper suffix, so a code whose tail follows the prefix is
        # caught however the prefix is later spelled.
        out.extend(code[i:] for i in range(1, len(code)))
        return out

    for code in rtr.RELAY_ERROR_CODES:
        for candidate in manglings(code):
            produced = rtr.namespace_target_code(candidate)
            if produced in rtr.RELAY_ERROR_CODES:
                assert candidate.strip() in rtr.TARGET_ERROR_CODES, (
                    f"target input {candidate!r} produced relay code {produced!r} "
                    "outside the documented shared vocabulary"
                )

    # …and the standing invariant the import-time guard enforces.
    assert rtr._prefix_is_disjoint_from_relay_codes()
    assert not any(c.startswith(rtr.TARGET_CODE_PREFIX) for c in rtr.RELAY_ERROR_CODES)
    assert rtr.TARGET_CODE_FALLBACK not in rtr.RELAY_ERROR_CODES


async def test_a_target_error_is_namespaced_and_its_message_capped(
    relay: RemoteTerminalRelay,
) -> None:
    """Review finding 8, end to end through ``_route_target_error``."""
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _create(relay, ws, manager, claims)
    minted = _forwarded_create(manager)["request_id"]
    session = relay._sessions[id(ws)]

    await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "request_id": minted,
            "code": rtr.CODE_LISTENER_LOST,
            "message": "A" * 10_000,
            "remote": {"grant_jti": claims["jti"]},
        },
    )
    err = ws.of_type("remote_terminal_error")[0]
    assert err["code"] == f"{rtr.TARGET_CODE_PREFIX}{rtr.CODE_LISTENER_LOST}"
    assert len(err["message"]) == rtr.TARGET_MESSAGE_MAX


# ---------------------------------------------------------------------------
# Every refusal a target can emit must REACH the source.
# ---------------------------------------------------------------------------


async def test_every_target_refusal_type_and_code_reaches_the_source(
    relay: RemoteTerminalRelay, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The invariant a whole refusal SPELLING slipped through unnoticed.

    qontinui-runner's ``AttachRefusal::SessionNotLocal`` types its refusal
    ``remote_terminal_error`` while every other target refusal goes through
    ``refusal_frame`` and types it ``error``. One frame type, on one arm, was
    unroutable end to end — ``devices_ws`` discarded it as
    ``devices_ws_unhandled_message`` and ``route_target_frame`` would have
    answered ``False`` even if it had not. A refusal class the source could
    not be told about under any conditions.

    It is LATENT and this test claims nothing more: no observed attach failure
    is attributed to the gap. What makes it worth a sweep is how it was found
    — by reading the emitter, after hours of log work on an unrelated failure
    — and how cheaply it would have been found by a test that simply asked
    whether every refusal a target can emit arrives.

    Nothing caught it because every existing test names a type and a code by
    hand, so a spelling nobody thought to name is a spelling nobody covers.
    This test names none of them: it SWEEPS the product of
    ``TARGET_REFUSAL_FRAME_TYPES`` and ``TARGET_ERROR_CODES``, so a refusal
    spelling added to either set is covered the moment it is declared, and a
    spelling that exists on the wire without being declared here is the real
    defect this pins the shape of.

    Two independent halves per case, because the bug needed both:

    * the ``devices_ws`` seam hands the frame to one of the two channels the
      relay's listener subscribes to, rather than dropping it;
    * ``route_target_frame`` routes it and the SOURCE is actually told.
    """
    # A refusal type that is also a SOURCE type would be swallowed by the
    # source arm in `devices_ws`, which runs first — the target's refusal
    # would be handled as if the target had originated an attach.
    assert not (rtr.TARGET_REFUSAL_FRAME_TYPES & rtr.SOURCE_FRAME_TYPES)
    # `attach_grant_unknown` reaches the source ONE re-present later rather
    # than immediately (see
    # `test_attach_grant_unknown_is_represented_once_with_the_same_jti`), so
    # the sweep drives it through that re-present with no delay.
    monkeypatch.setattr(_ATTACH_DELAY_MODULE, "ATTACH_REPRESENT_DELAY_SECONDS", 0)

    for frame_type in sorted(rtr.TARGET_REFUSAL_FRAME_TYPES):
        for code in sorted(rtr.TARGET_ERROR_CODES):
            ws = _FakeWS()
            manager = _manager()
            claims = _claims()
            await _attach(relay, ws, manager, claims)
            assert ws.of_type("error") == [], ws.sent
            minted = _forwarded_attach(manager)["request_id"]
            session = relay._sessions[id(ws)]
            frame: dict[str, Any] = {
                "type": frame_type,
                "request_id": minted,
                "code": code,
                "message": "target refused the remote frame",
            }

            # Half 1 — the seam. `publish_target_frame` is the remote-only
            # channel; `send_terminal_response_to_mobiles` publishes on the
            # target's ordinary response channel, which `_ensure_listener`
            # subscribes to as well. Either is a route; neither is the
            # discard.
            router_manager = _manager()
            with patch.object(
                devices_ws.remote_terminal_relay, "publish_target_frame", AsyncMock()
            ) as published:
                await devices_ws._route_device_message(
                    frame, "dev-1", "user-1", router_manager
                )
            to_mobiles = router_manager.send_terminal_response_to_mobiles
            assert published.await_count + to_mobiles.await_count == 1, (
                f"{frame_type}/{code} reached no channel the relay listens on — "
                "devices_ws discarded it"
            )

            # Half 2 — the route, and the delivery it exists for.
            routed = await relay.route_target_frame(session, TARGET_DEVICE, frame)
            assert routed is True, (frame_type, code)
            if code == rtr.TARGET_CODE_ATTACH_GRANT_UNKNOWN:
                # The race arm: re-presented once, not yet surfaced. The
                # SECOND unknown, answering the re-present, is the delivery.
                assert ws.of_type("remote_terminal_error") == [], (frame_type, code)
                await _drain_background(relay)
                represented = _forwarded_attaches(manager)
                assert len(represented) == 2, (frame_type, code, represented)
                frame = {**frame, "request_id": represented[1]["request_id"]}
                routed = await relay.route_target_frame(session, TARGET_DEVICE, frame)
                await _drain_background(relay)
                assert routed is True, (frame_type, code)
            errors = ws.of_type("remote_terminal_error")
            assert len(errors) == 1, (frame_type, code, ws.sent)
            # Every member of `TARGET_ERROR_CODES` is the target's own
            # vocabulary and passes through un-namespaced, which is what lets
            # the source recognise `session_not_local` at all.
            assert errors[0]["code"] == code, (frame_type, code)
            assert errors[0]["grant_jti"] == claims["jti"]
            assert errors[0]["request_id"] == "req-attach-1"
            await relay.release_source(ws)


async def test_a_refusal_typed_remote_terminal_error_is_namespaced_like_any_other(
    relay: RemoteTerminalRelay,
) -> None:
    """The synonym buys no authority.

    A frame arriving typed ``remote_terminal_error`` wears the relay's own
    OUTBOUND type, so the tempting shortcut is to forward it as already
    translated. That would hand the target the relay's voice —
    ``listener_lost`` says the RELAY lost its route to the device, a claim
    only the relay is in a position to make. The inbound type decides routing
    and is then discarded; ``code`` goes through ``namespace_target_code``
    exactly as it does for an ``error``, and the outbound type is the relay's
    literal.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)
    minted = _forwarded_attach(manager)["request_id"]
    session = relay._sessions[id(ws)]

    assert (
        await relay.route_target_frame(
            session,
            TARGET_DEVICE,
            {
                "type": "remote_terminal_error",
                "request_id": minted,
                "code": rtr.CODE_LISTENER_LOST,
                "message": "A" * 10_000,
                # Forwarding wholesale would let the target set these too.
                "grant_jti": "not-ours",
                "type_confusion": {"nested": "structure"},
            },
        )
        is True
    )
    err = ws.of_type("remote_terminal_error")[0]
    assert err["type"] == "remote_terminal_error"
    assert err["code"] == f"{rtr.TARGET_CODE_PREFIX}{rtr.CODE_LISTENER_LOST}"
    assert err["code"] not in rtr.RELAY_ERROR_CODES
    assert err["grant_jti"] == claims["jti"]
    assert len(err["message"]) == rtr.TARGET_MESSAGE_MAX
    assert "type_confusion" not in err
    await relay.release_source(ws)


async def test_a_refused_create_reaches_the_source_and_drops_the_grant(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """The target's own refusal — e.g. a working dir it does not offer."""
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _create(relay, ws, manager, claims)
    minted = _forwarded_create(manager)["request_id"]
    session = relay._sessions[id(ws)]

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "request_id": minted,
            "code": "remote_create_working_dir_not_allowed",
            "message": "not one this device offers",
            "remote": {"grant_jti": claims["jti"]},
        },
    )

    assert routed is True
    errors = ws.of_type("remote_terminal_error")
    assert len(errors) == 1, ws.sent
    assert errors[0]["code"] == "remote_create_working_dir_not_allowed"
    assert errors[0]["request_id"] == "req-create-1"
    assert session.grants == {}
    # Even a REFUSED create keeps its claim: a create grant buys one
    # presentation, and coord's single-use ledger is what a retry re-mints
    # against. Freeing it here would be the replay window finding 4 names.
    _assert_only_the_create_claim_survives(redis, claims)


async def test_a_refusal_forwards_the_targets_remedy_fields(
    relay: RemoteTerminalRelay,
) -> None:
    """A refusal that cannot say what IS allowed is an error, not a remedy.

    This payload is REBUILT rather than forwarded, so anything not explicitly
    named is dropped -- and the two fields the target puts on a create refusal
    are exactly the ones that let the source say "here is what you may ask for
    instead" rather than only "refused".
    """
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _create(relay, ws, manager, claims)
    minted = _forwarded_create(manager)["request_id"]
    session = relay._sessions[id(ws)]

    await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "request_id": minted,
            "code": "remote_create_working_dir_not_allowed",
            "message": "not one this device offers",
            "allowed_working_dir_keys": ["workspace_root", "scratch"],
            "allowed_intent_repos": ["qontinui-web"],
            "remote": {"grant_jti": claims["jti"]},
        },
    )

    err = ws.of_type("remote_terminal_error")[0]
    assert err["allowed_working_dir_keys"] == ["workspace_root", "scratch"]
    assert err["allowed_intent_repos"] == ["qontinui-web"]


async def test_a_refusal_cannot_smuggle_routing_fields_through_the_remedy(
    relay: RemoteTerminalRelay,
) -> None:
    """The TARGET controls this frame, so the forward is a bounded allowlist.

    A blanket merge would let it set ``code``, ``grant_jti`` or ``request_id``
    on a payload the source trusts for routing. Non-list values, non-string
    members and over-long members are dropped rather than trusted.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _create(relay, ws, manager, claims)
    minted = _forwarded_create(manager)["request_id"]
    session = relay._sessions[id(ws)]

    await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "request_id": minted,
            "code": "remote_create_working_dir_not_allowed",
            "message": "no",
            "grant_jti": "not-the-real-grant",
            "allowed_working_dir_keys": "not-a-list",
            "allowed_intent_repos": [{"nested": "object"}, "x" * 300, "ok"],
            "remote": {"grant_jti": claims["jti"]},
        },
    )

    err = ws.of_type("remote_terminal_error")[0]
    # Routing fields come from the relay's own state, never the target's frame.
    assert err["grant_jti"] == claims["jti"]
    # A non-list is dropped entirely rather than coerced.
    assert "allowed_working_dir_keys" not in err
    # Only the well-formed member survives.
    assert err["allowed_intent_repos"] == ["ok"]


async def test_a_create_grant_is_single_use(relay: RemoteTerminalRelay) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _create(relay, ws, manager, claims)
    assert ws.of_type("error") == [], ws.sent

    await _create(relay, ws, manager, claims, request_id="req-create-2")
    errors = ws.of_type("error")
    assert len(errors) == 1, ws.sent
    # A create's refusal names a CREATE grant, never an attach one.
    assert errors[0]["code"] == "create_grant_consumed"


async def test_a_create_grant_held_on_another_socket_is_consumed(
    relay: RemoteTerminalRelay,
) -> None:
    """The cross-socket arm of single use: the Redis claim, not this socket."""
    manager = _manager()
    claims = _create_claims()
    first = _FakeWS()
    await _create(relay, first, manager, claims)
    # A FAILED first create also leaves its claim behind, so without this the
    # test would pass against a relay that never forwarded anything.
    assert first.of_type("error") == [], first.sent

    other = _FakeWS()
    await _create(relay, other, manager, claims, request_id="req-create-2")

    assert [e["code"] for e in other.of_type("error")] == ["create_grant_consumed"]
    await relay.release_source(first)
    await relay.release_source(other)


async def test_an_unanswered_create_is_reaped_as_an_expired_create_grant(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """A create the target never answers expires in its OWN vocabulary.

    The sweep used to evict every grant as ``attach_grant_expired``, so the
    source's create waiter — correlated by the create's request id — was told
    an ATTACH grant had lapsed, which is the confusion the separate
    ``create_grant_*`` spelling exists to prevent.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _create(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    session.grants[claims["jti"]].exp = int(time.time()) - 1
    manager.send_terminal.reset_mock()

    await _send(
        relay,
        ws,
        manager,
        {"type": "remote_terminal_input", "grant_jti": "other", "data": "x"},
    )

    assert session.grants == {}
    assert session.pending_create == {}
    assert session.listeners == {}
    assert ws.of_type("remote_terminal_error") == [
        {
            "type": "remote_terminal_error",
            "grant_jti": claims["jti"],
            "code": "create_grant_expired",
            "message": "grant expired",
            "request_id": "req-create-1",
        }
    ]
    # A create bound no terminal, so there is nothing to detach on the target.
    assert [c.args[1]["type"] for c in manager.send_terminal.await_args_list] == []
    _assert_only_the_create_claim_survives(redis, claims)
    await relay.release_source(ws)


async def test_detaching_an_expired_create_grant_is_refused_as_create_expired(
    relay: RemoteTerminalRelay,
) -> None:
    """``_authorize``'s expiry arm speaks the grant's kind too."""
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _create(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    session.grants[claims["jti"]].exp = int(time.time()) - 1

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_detach",
            "request_id": "req-detach",
            "grant_jti": claims["jti"],
        },
    )

    # A detach ABANDONS the create, so its waiter is not told — the same as a
    # live detach, which tells it nothing.
    assert ws.of_type("remote_terminal_error") == []
    assert ws.of_type("error") == [
        {
            "type": "error",
            "code": "create_grant_expired",
            "message": "grant expired",
            "request_id": "req-detach",
            "grant_jti": claims["jti"],
        }
    ]
    assert session.grants == {}
    await relay.release_source(ws)


async def test_an_expired_create_grant_is_refused_as_expired_not_wrong_kind(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """Expiry is decided before capability, so the stale grant is also DROPPED.

    ``_authorize`` used to check the kind first: a session-scoped frame naming
    an expired create grant read ``grant_wrong_kind`` and the grant stayed
    registered, holding its listener, until another frame's sweep found it.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _create(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    session.grants[claims["jti"]].exp = int(time.time()) - 1
    manager.send_terminal.reset_mock()

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_input",
            "request_id": "req-abuse",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "data": "eA==",
        },
    )

    # Exactly one refusal — expiry — and no second ``grant_wrong_kind``.
    assert [e["code"] for e in ws.of_type("error")] == ["create_grant_expired"]
    # The still-pending create's waiter hears about it under its own id.
    assert [
        (e["code"], e["request_id"]) for e in ws.of_type("remote_terminal_error")
    ] == [("create_grant_expired", "req-create-1")]
    # Nothing reaches the target: no input, and no detach for a create.
    assert manager.send_terminal.await_args_list == []
    assert session.grants == {}
    assert session.listeners == {}
    _assert_only_the_create_claim_survives(redis, claims)
    await relay.release_source(ws)


class _YieldingWS(_FakeWS):
    """A socket whose send yields once, as a real one does."""

    async def send_json(self, payload: dict[str, Any]) -> None:
        await asyncio.sleep(0)
        self.sent.append(payload)


@pytest.mark.parametrize("kind", ["attach", "create"])
async def test_an_expiring_waiter_is_told_once_despite_a_concurrent_sweep(
    relay: RemoteTerminalRelay, redis: _FakeRedis, kind: str
) -> None:
    """``_authorize``'s expiry arm and the listener's sweep race for one grant.

    The arm used to await its notice while the grant was still registered, so
    a target frame's sweep running on the listener task found it and ``_evict``
    told the same waiter again. Both paths now claim the grant before awaiting.
    Parametrised over both kinds so an attach waiter is pinned as well.
    """
    ws = _YieldingWS()
    manager = _manager()
    if kind == "attach":
        claims = _claims()
        await _attach(relay, ws, manager, claims)
        waiter = "req-attach-1"
    else:
        claims = _create_claims()
        await _create(relay, ws, manager, claims)
        waiter = "req-create-1"
    session = relay._sessions[id(ws)]
    session.grants[claims["jti"]].exp = int(time.time()) - 1

    # ``gather`` starts the source frame first, so this pins the interleaving
    # where ``_authorize`` claims the grant and the sweep then finds nothing. The
    # reverse order is ``_evict`` first, covered by ``_evict``'s own claim.
    await asyncio.gather(
        relay.handle_source_frame(
            {
                "type": "remote_terminal_input",
                "request_id": "in-1",
                "grant_jti": claims["jti"],
                "terminal_id": "t1",
                "data": "x",
            },
            SOURCE_DEVICE,
            manager,
            ws,
        ),
        relay.route_target_frame(
            session, TARGET_DEVICE, {"type": "terminal_output", "terminal_id": "zz"}
        ),
    )

    notices = [f for f in ws.sent if f.get("request_id") == waiter]
    assert [f["type"] for f in notices] == ["remote_terminal_error"], ws.sent
    assert [e["request_id"] for e in ws.of_type("error")] == ["in-1"], ws.sent
    # Teardown actually ran — ``session.grants == {}`` alone would hold after the
    # early claim whether or not it did.
    assert session.pending_attach == {}
    assert session.pending_create == {}
    assert session.listeners == {}
    if kind == "attach":
        assert redis.empty()
    else:
        _assert_only_the_create_claim_survives(redis, claims)
    await relay.release_source(ws)


async def test_a_frame_under_the_waiters_own_id_gets_one_refusal_not_two(
    relay: RemoteTerminalRelay,
) -> None:
    """When the expiring frame IS the waiter's id, the refusal settles it."""
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    session.grants[claims["jti"]].exp = int(time.time()) - 1

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_input",
            "request_id": "req-attach-1",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "data": "x",
        },
    )

    assert ws.of_type("remote_terminal_error") == []
    assert [(e["code"], e["request_id"]) for e in ws.of_type("error")] == [
        ("attach_grant_expired", "req-attach-1")
    ]


async def test_an_attached_grants_expiry_notice_carries_no_request_id(
    relay: RemoteTerminalRelay,
) -> None:
    """A BOUND attach's request id is never echoed at expiry.

    Its waiter was settled when the terminal bound, so echoing that id would hand
    it a second, contradictory answer. The outstanding scrollback request is a
    regression guard: it keeps a ``pending_buffer`` entry naming the grant, so a
    future "is a waiter pending" check that wrongly counted scrollback would
    fail here.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_buffer",
            "request_id": "buf-1",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "from_offset": 0,
            "to_offset": 4,
        },
    )
    assert session.pending_buffer, ws.sent
    session.grants[claims["jti"]].exp = int(time.time()) - 1

    await _send(
        relay,
        ws,
        manager,
        {"type": "remote_terminal_input", "request_id": "in-1", "grant_jti": "other"},
    )

    notices = ws.of_type("remote_terminal_error")
    assert [n["code"] for n in notices] == ["attach_grant_expired"], ws.sent
    assert "request_id" not in notices[0]
    await relay.release_source(ws)


async def test_detaching_an_expired_unanswered_attach_tells_no_waiter(
    relay: RemoteTerminalRelay,
) -> None:
    """The detach exemption holds for an ATTACH grant, not only a create."""
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _attach(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    session.grants[claims["jti"]].exp = int(time.time()) - 1

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_detach",
            "request_id": "req-detach",
            "grant_jti": claims["jti"],
        },
    )

    assert ws.of_type("remote_terminal_error") == []
    assert [e["code"] for e in ws.of_type("error")] == ["attach_grant_expired"]
    assert session.grants == {}
    await relay.release_source(ws)


async def test_remote_terminal_create_is_a_source_frame() -> None:
    assert rtr.is_source_frame("remote_terminal_create") is True


async def test_create_target_device_id_reads_both_spellings() -> None:
    device = str(uuid4())
    assert (
        rtr.create_target_device_id({"create": {"target_device_id": device}}) == device
    )
    assert rtr.create_target_device_id({"target_device_id": device}) == device
    assert rtr.create_target_device_id({"create": {}}) is None
    assert rtr.create_target_device_id({}) is None


async def test_a_create_grant_may_still_be_detached(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """Giving up a registration is not a session operation.

    A source that no longer wants a create it presented must be able to
    release the Redis claim and the per-target listener it is holding —
    otherwise an abandoned create stays pinned until the grant expires.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _create(relay, ws, manager, claims)
    assert ws.of_type("error") == [], ws.sent
    session = relay._sessions[id(ws)]
    manager.send_terminal.reset_mock()

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_detach",
            "request_id": "req-detach",
            "grant_jti": claims["jti"],
        },
    )

    assert ws.of_type("error") == [], ws.sent
    assert session.grants == {}
    _assert_only_the_create_claim_survives(redis, claims)
    # No `terminal_detach` is sent: the target bound no terminal under a create
    # grant, and admits no such frame under one.
    manager.send_terminal.assert_not_called()


# ---------------------------------------------------------------------------
# Review round 4
# ---------------------------------------------------------------------------


async def test_a_dead_correlations_teardown_is_not_applied_to_a_live_attachment(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """Review round 4, item 2 — ``_pop_correlated``'s third outcome.

    ``_pop_correlated`` returns ``(correlated, None)`` for "this correlation is
    ours, but the grant is no longer on this socket". ``_route_target_error``
    broke out of its loop on that with ``correlated`` set and
    ``failed_attach = True`` — and then fell straight into the
    ``_is_remote_marked`` fallback, which re-resolves ``att`` from a
    TARGET-SUPPLIED ``grant_jti``. Every downstream use of ``correlated`` and
    ``failed_attach`` was then applied to that unrelated attachment.

    The reachable shape, reproduced here: one socket holds G2 (attached, bound
    to ``t1``) and G1 (attach still pending under minted id ``m1``). G1 enters
    ``_evict``, which claims the grant out of ``session.grants`` BEFORE its
    first await while ``pending_attach[m1]`` is still live. A per-target
    listener then processes ``{"type": "error", "request_id": m1,
    "grant_jti": <G2>}``. G1's waiter was resolved by an error naming G2, and
    G2's live bound attachment was torn down as a failed attach — the
    operator's working pane dies and its Redis rows are released.
    """
    ws = _FakeWS()
    manager = _manager()

    # G2: attached and bound to `t1`.
    g2 = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    assert g2["jti"] in session.grants
    assert session.by_terminal(TARGET_DEVICE, "t1") is not None

    # G1: a second grant on the same socket and target; attach still pending.
    g1 = _claims()
    await _attach(relay, ws, manager, g1, request_id="req-attach-2")
    assert ws.of_type("error") == [], ws.sent
    minted = _forwarded_attach(manager)["request_id"]
    assert minted in session.pending_attach

    # G1 is mid-`_evict`: the grant is gone from `session.grants`, its pending
    # entry is not.
    session.grants.pop(g1["jti"])
    ws.sent.clear()
    redis_rows_before = {k: dict(v) for k, v in redis.hashes.items()}

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "request_id": minted,
            "grant_jti": g2["jti"],
            "code": "boom",
            "message": "this is about G2, not G1",
        },
    )

    # G2 survives. This is the whole point: a correlation that resolved nothing
    # may not tear down an attachment it never named.
    assert g2["jti"] in session.grants, (
        "a dead correlation's teardown was applied to a live attachment"
    )
    assert session.by_terminal(TARGET_DEVICE, "t1") is not None
    assert redis.hashes == redis_rows_before, "G2's registry rows were released"

    # The frame IS remote-marked for G2, so forwarding it to the source as an
    # unsolicited error for G2 is correct — but WITHOUT G1's request id, which
    # would resolve the wrong waiter.
    assert routed is True
    errors = ws.of_type("remote_terminal_error")
    assert len(errors) == 1, ws.sent
    assert errors[0]["grant_jti"] == g2["jti"]
    assert "request_id" not in errors[0], (
        "G1's minted correlation must not echo a request id onto G2's error"
    )
    await relay.release_source(ws)


async def test_relay_error_codes_is_derived_and_covers_every_inline_literal() -> None:
    """Review round 4, item 3 — the list that must not be hand-maintained.

    ``RELAY_ERROR_CODES`` used to be a literal transcription of the ``CODE_*``
    constants plus one inline string. The next ``CODE_*`` added without a
    matching line would be invisible to both
    ``_prefix_is_disjoint_from_relay_codes`` and ``namespace_target_code``'s
    re-check, re-introducing exactly the collision round 2 closed.

    Two halves, checked against their two real sources: the constants are swept
    out of ``remote_relay.protocol``'s namespace, and every
    ``"code": "<literal>"`` in the relay's own source must appear in the set.
    """
    import ast
    import importlib
    import inspect
    import pkgutil

    from app.services.runner import remote_relay
    from app.services.runner.remote_relay import protocol as relay_protocol

    # Half one: the sweep agrees with the actual CODE_* constants. They are
    # read from ``protocol``, the module that defines them and that
    # ``RELAY_ERROR_CODES`` sweeps — not from the facade, which re-exports only
    # the codes something reads through it.
    constants = {
        value
        for name, value in vars(relay_protocol).items()
        if name.startswith("CODE_") and isinstance(value, str)
    }
    assert constants, "no CODE_* constants found — the sweep is broken, not the set"
    assert constants <= rtr.RELAY_ERROR_CODES
    assert rtr.RELAY_ERROR_CODES == constants | rtr._INLINE_RELAY_ERROR_CODES

    # Since the split the sweep runs over ``protocol``'s namespace only, so a
    # ``CODE_*`` constant defined in any other module of the package would
    # escape it, and so would a reference to it in a payload (half two sees only
    # literals). Pin the invariant the sweep relies on: ``protocol`` is the one
    # module that defines ``CODE_*`` constants.
    for mod_info in pkgutil.iter_modules(remote_relay.__path__):
        if mod_info.name == "protocol":
            continue
        mod = importlib.import_module(f"{remote_relay.__name__}.{mod_info.name}")
        stray = sorted(
            name
            for name, value in vars(mod).items()
            if name.startswith("CODE_")
            and isinstance(value, str)
            and getattr(remote_relay.protocol, name, None) is not value
        )
        assert not stray, (
            f"remote_relay.{mod_info.name} defines {stray}; CODE_* constants "
            "belong in remote_relay.protocol, where RELAY_ERROR_CODES sweeps them"
        )

    # Half two: no inline literal escapes the set. This is the mechanical
    # tripwire — mint a code as a bare string in a payload anywhere in the
    # relay without declaring it and this fails. "The relay" is the facade
    # module plus every module of the ``remote_relay`` package it was split
    # into: an inline code moves with the method that mints it.
    #
    # Walked as an AST, not grepped. A regex over the source also matches the
    # module's own PROSE about this pattern — a first cut did exactly that and
    # failed on a docstring, which is a test failing for a reason unrelated to
    # what it claims. The AST sees dict literals and not comments.
    from pathlib import Path

    relay_module = Path(inspect.getfile(rtr))
    sources = [
        relay_module,
        *sorted((relay_module.parent / "remote_relay").glob("*.py")),
    ]
    literals: set[str] = set()
    for node in (
        found
        for source in sources
        for found in ast.walk(ast.parse(source.read_text(encoding="utf-8")))
    ):
        if not isinstance(node, ast.Dict):
            continue
        for key, value in zip(node.keys, node.values, strict=False):
            if (
                isinstance(key, ast.Constant)
                and key.value == "code"
                and isinstance(value, ast.Constant)
                and isinstance(value.value, str)
            ):
                literals.add(value.value)
    assert literals, "the AST scan found no inline code literals — it is broken"
    escaped = literals - rtr.RELAY_ERROR_CODES
    assert not escaped, (
        f"inline code literal(s) {sorted(escaped)} are not in RELAY_ERROR_CODES — "
        "add them to _INLINE_RELAY_ERROR_CODES or mint them as a CODE_* constant"
    )
    # …and the declared inline set is not carrying entries nothing mints.
    assert rtr._INLINE_RELAY_ERROR_CODES <= literals, (
        "_INLINE_RELAY_ERROR_CODES declares a code no literal in the module mints"
    )


async def test_pending_buffer_is_capped_and_expires(
    relay: RemoteTerminalRelay,
) -> None:
    """Review round 4, item 5 — ``pending_buffer`` was unbounded.

    Every ``remote_terminal_buffer`` mints a fresh id and inserts; entries leave
    only on a matching reply or ``_drop_attachment``. A target that simply DROPS
    ``terminal_buffer`` frames therefore grew the dict for the grant's whole
    life (~15 min), renewed on every reattach — memory growth in a shared
    backend replica driven by one authenticated device.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]

    async def ask(request_id: str) -> None:
        await _send(
            relay,
            ws,
            manager,
            {
                "type": "remote_terminal_buffer",
                "request_id": request_id,
                "grant_jti": claims["jti"],
                "terminal_id": "t1",
                "from_offset": 0,
            },
        )

    # A target that answers nothing cannot grow the dict past the cap…
    for i in range(rtr.PENDING_BUFFER_MAX * 3):
        await ask(f"buf-{i}")
    assert len(session.pending_buffer) == rtr.PENDING_BUFFER_MAX
    assert len(session.pending_buffer_deadline) == rtr.PENDING_BUFFER_MAX

    # …and past it the frame is REFUSED rather than an older correlation
    # evicted: an evicted one's late reply would splice stale scrollback into
    # a live pane through the unsolicited arm.
    refusals = [
        f for f in ws.of_type("error") if f.get("code") == rtr.CODE_BUFFER_BACKLOG
    ]
    assert refusals, ws.sent
    assert refusals[0]["request_id"] == f"buf-{rtr.PENDING_BUFFER_MAX}"
    assert refusals[0]["grant_jti"] == claims["jti"]

    # The TTL is what self-heals: age every outstanding entry past it and the
    # next request is served again.
    for rid in session.pending_buffer_deadline:
        session.pending_buffer_deadline[rid] = time.monotonic() - 1
    ws.sent.clear()
    await ask("buf-after-ttl")
    assert ws.of_type("error") == [], ws.sent
    assert len(session.pending_buffer) == 1
    assert list(session.pending_buffer.values())[0][0] == "buf-after-ttl"
    # The parallel deadline map never outlives its entries.
    assert set(session.pending_buffer_deadline) == set(session.pending_buffer)
    await relay.release_source(ws)


# ---------------------------------------------------------------------------
# Input acknowledgement (plan
# `2026-09-20-remote-session-interactivity-is-a-query-and-both-halves-hold`,
# Phase A1): the forward copies the whole source frame, and the target's
# `terminal_input_ack` is published, retyped and routed back by grant.
# ---------------------------------------------------------------------------


def _ack(claims: dict[str, Any], **overrides: Any) -> dict[str, Any]:
    """A target ``terminal_input_ack`` as the runner emits it (wire contract A1)."""
    frame: dict[str, Any] = {
        "type": "terminal_input_ack",
        "remote": {"source_device_id": SOURCE_DEVICE, "grant_jti": claims["jti"]},
        "terminal_id": "t1",
        "seq": 7,
        "bytes": 2,
        "accepted": True,
        "via": "traffic",
        "accepted_at": "2026-09-27T12:00:00Z",
    }
    frame.update(overrides)
    return frame


async def test_forwarded_input_carries_seq_probe_and_unknown_fields(
    relay: RemoteTerminalRelay,
) -> None:
    """The forward copies the WHOLE source frame minus the relay-owned keys.

    Fails on the unfixed relay, which rebuilt ``terminal_input`` from
    ``{"data": ...}`` alone: ``seq`` would never reach the target (so no ack
    could be matched to its keystroke) and ``probe`` would be dropped, turning
    every liveness probe into a real zero-byte input.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    manager.send_terminal.reset_mock()

    for frame in (
        {
            "type": "remote_terminal_input",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "request_id": "src-req",
            "data": "bHM=",
            "seq": 41,
            "future_field": {"nested": [1, 2]},
        },
        {
            "type": "remote_terminal_input",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "data": "",
            "seq": 42,
            "probe": True,
            # A source may not name its own authority block to the target.
            "remote": {"source_device_id": "forged", "grant_jti": "forged"},
        },
    ):
        await _send(relay, ws, manager, frame)

    assert ws.of_type("error") == []
    assert manager.send_terminal.await_count == 2
    remote = {"source_device_id": SOURCE_DEVICE, "grant_jti": claims["jti"]}
    traffic, probe = (c.args[1] for c in manager.send_terminal.await_args_list)

    assert traffic["type"] == "terminal_input"
    assert traffic["terminal_id"] == "t1"
    assert traffic["data"] == "bHM="
    assert traffic["seq"] == 41
    assert traffic["future_field"] == {"nested": [1, 2]}
    assert traffic["remote"] == remote
    assert "probe" not in traffic
    # Relay-owned: never forwarded. A forwarded request_id would route the
    # target's refusal of this keystroke onto the mobile path.
    assert "request_id" not in traffic
    assert "grant_jti" not in traffic

    assert probe["type"] == "terminal_input"
    assert probe["data"] == ""
    assert probe["seq"] == 42
    assert probe["probe"] is True
    assert probe["remote"] == remote
    await relay.release_source(ws)


async def test_input_ack_reaches_the_source_retyped_with_unknown_fields_intact(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    before = len(ws.sent)

    accepted = _ack(claims, from_the_future={"k": "v"})
    refused = _ack(
        claims,
        seq=8,
        bytes=0,
        accepted=False,
        error="input_write_failed: broken pipe",
        via="probe",
    )
    assert await relay.route_target_frame(session, TARGET_DEVICE, accepted) is True
    assert await relay.route_target_frame(session, TARGET_DEVICE, refused) is True

    assert ws.sent[before:] == [
        {
            "type": "remote_terminal_input_ack",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "seq": 7,
            "bytes": 2,
            "accepted": True,
            "via": "traffic",
            "accepted_at": "2026-09-27T12:00:00Z",
            "from_the_future": {"k": "v"},
        },
        {
            "type": "remote_terminal_input_ack",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "seq": 8,
            "bytes": 0,
            "accepted": False,
            "error": "input_write_failed: broken pipe",
            "via": "probe",
            "accepted_at": "2026-09-27T12:00:00Z",
        },
    ]
    await relay.release_source(ws)


async def test_input_ack_with_null_seq_from_an_old_source_still_routes(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]

    assert (
        await relay.route_target_frame(session, TARGET_DEVICE, _ack(claims, seq=None))
        is True
    )
    delivered = ws.of_type("remote_terminal_input_ack")
    assert len(delivered) == 1
    assert "seq" in delivered[0] and delivered[0]["seq"] is None
    await relay.release_source(ws)


async def test_input_ack_for_an_unknown_or_unbound_grant_is_dropped(
    relay: RemoteTerminalRelay,
) -> None:
    """Dropped (``False``, nothing sent) exactly as sibling return frames are.

    Never a refusal: the source asked nothing the relay could answer, and
    every source listening on the target's channel sees every ack.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    # A second grant on the same socket, registered but NOT yet bound.
    unbound = _claims()
    await _attach(relay, ws, manager, unbound, request_id="req-attach-2")
    session = relay._sessions[id(ws)]
    before = len(ws.sent)

    for frame in (
        # A grant this socket does not hold (another source's ack).
        _ack(claims, remote={"grant_jti": "not-ours"}),
        _ack(claims, remote=None, grant_jti="not-ours-either"),
        # Our grant, but the target has not bound it yet.
        _ack(unbound, terminal_id=None),
        _ack(unbound),
        # Our grant naming a terminal it does not hold: a target defect.
        _ack(claims, terminal_id="t-other"),
        # Unmarked: the target acks only frames that carried a `remote` block.
        {k: v for k, v in _ack(claims).items() if k != "remote"},
    ):
        assert await relay.route_target_frame(session, TARGET_DEVICE, frame) is False

    # And our grant's ack on ANOTHER target's channel is not ours either.
    assert await relay.route_target_frame(session, str(uuid4()), _ack(claims)) is False
    assert ws.sent[before:] == []
    await relay.release_source(ws)


async def test_input_ack_under_an_expired_grant_is_reaped_not_delivered(
    relay: RemoteTerminalRelay,
) -> None:
    """Expiry is the dispatch's reap, not the ack arm's: the grant is evicted
    (the source hears the expiry) and the ack finds nothing to route to."""
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    session.grants[claims["jti"]].exp = int(time.time()) - 1

    assert await relay.route_target_frame(session, TARGET_DEVICE, _ack(claims)) is False
    assert ws.of_type("remote_terminal_input_ack") == []
    assert claims["jti"] not in session.grants
    await relay.release_source(ws)


async def test_input_ack_routes_by_the_remote_block_over_a_foreign_top_level_jti(
    relay: RemoteTerminalRelay,
) -> None:
    """``remote.grant_jti`` is the routing mark; a top-level ``grant_jti``
    naming another source's grant neither misroutes nor leaks through."""
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]

    frame = _ack(claims, grant_jti="another-sources-grant")
    assert await relay.route_target_frame(session, TARGET_DEVICE, frame) is True
    (delivered,) = ws.of_type("remote_terminal_input_ack")
    assert delivered["grant_jti"] == claims["jti"]
    await relay.release_source(ws)


async def test_input_ack_cannot_speak_in_the_relays_voice(
    relay: RemoteTerminalRelay,
) -> None:
    """``code`` / ``request_id`` are stripped and ``error`` is capped."""
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]

    long_error = "input_write_failed: " + "x" * 5000
    frames = (
        _ack(
            claims,
            accepted=False,
            error=long_error,
            code="listener_lost",
            request_id="history:1",
        ),
        _ack(claims, seq=8, accepted=False, error={"not": "a string"}),
    )
    for frame in frames:
        assert await relay.route_target_frame(session, TARGET_DEVICE, frame) is True

    capped, non_string = ws.of_type("remote_terminal_input_ack")
    assert "code" not in capped and "request_id" not in capped
    assert capped["error"] == long_error[: rtr.TARGET_MESSAGE_MAX]
    assert capped["error"].startswith("input_write_failed: ")
    assert "error" not in non_string and non_string["accepted"] is False
    await relay.release_source(ws)


async def test_input_ack_terminal_mismatch_warns_once_per_grant(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]

    with (
        patch.object(relay_target_frames.logger, "warning") as warning,
        patch.object(relay_target_frames.logger, "debug") as debug,
    ):
        for _ in range(3):
            assert (
                await relay.route_target_frame(
                    session, TARGET_DEVICE, _ack(claims, terminal_id="t-other")
                )
                is False
            )
    mismatch = "remote_terminal_input_ack_terminal_mismatch"
    assert [c.args[0] for c in warning.call_args_list].count(mismatch) == 1
    assert [c.args[0] for c in debug.call_args_list].count(mismatch) == 2
    await relay.release_source(ws)


async def test_forward_keeps_relay_owned_keys_whatever_extra_carries(
    relay: RemoteTerminalRelay,
) -> None:
    """Relay-owned keys win in ``_forward`` even if ``extra`` names them."""
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    att = session.grants[claims["jti"]]
    manager.send_terminal.reset_mock()

    sent = await relay._forward(
        session,
        {},
        att,
        "terminal_input",
        {
            "type": "terminal_create",
            "terminal_id": "t-forged",
            "timestamp": "1970-01-01T00:00:00Z",
            "remote": {"grant_jti": "forged"},
            "data": "eA==",
        },
    )
    assert sent is True
    frame = manager.send_terminal.await_args.args[1]
    assert frame["type"] == "terminal_input"
    assert frame["terminal_id"] == "t1"
    assert frame["remote"] == att.remote_block()
    assert frame["timestamp"] != "1970-01-01T00:00:00Z"
    assert frame["data"] == "eA=="
    await relay.release_source(ws)


async def test_source_input_cannot_override_type_or_timestamp(
    relay: RemoteTerminalRelay,
) -> None:
    """Through the source path the relay's ``type`` and ``timestamp`` win.

    ``terminal_id`` cannot be exercised here: a source naming a terminal other
    than the bound one is refused by ``_authorize`` before any forward, which
    the second half pins. The ``_forward`` ordering for ``terminal_id`` is
    covered directly by
    ``test_forward_keeps_relay_owned_keys_whatever_extra_carries``.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    manager.send_terminal.reset_mock()

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_input",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "timestamp": "1970-01-01T00:00:00Z",
            "data": "eA==",
            "seq": 1,
        },
    )
    frame = manager.send_terminal.await_args.args[1]
    assert frame["type"] == "terminal_input"
    assert frame["timestamp"] != "1970-01-01T00:00:00Z"

    manager.send_terminal.reset_mock()
    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_input",
            "grant_jti": claims["jti"],
            "terminal_id": "t-other",
            "data": "eA==",
            "seq": 2,
        },
    )
    manager.send_terminal.assert_not_called()
    assert ws.of_type("error")[-1]["code"] == "attach_not_registered"
    await relay.release_source(ws)


async def test_remote_only_predicate_admits_terminal_input_ack() -> None:
    assert rtr.is_remote_only_target_frame({"type": "terminal_input_ack"}) is True
    assert (
        rtr.is_remote_only_target_frame(
            {"type": "terminal_input_ack", "remote": {"grant_jti": "j"}}
        )
        is True
    )


async def test_router_publishes_terminal_input_ack_on_the_remote_only_channel() -> None:
    manager = _manager()
    msg = {
        "type": "terminal_input_ack",
        "remote": {"grant_jti": "j", "source_device_id": SOURCE_DEVICE},
        "terminal_id": "t1",
        "seq": 1,
        "bytes": 1,
        "accepted": True,
        "via": "traffic",
        "accepted_at": "2026-09-27T12:00:00Z",
    }
    with patch.object(
        devices_ws.remote_terminal_relay, "publish_target_frame", AsyncMock()
    ) as p:
        await devices_ws._route_device_message(msg, "dev-1", "user-1", manager)
    p.assert_awaited_once_with("dev-1", msg)
    manager.send_terminal_response_to_mobiles.assert_not_called()


# ---------------------------------------------------------------------------
# Remote END (plan ``2026-09-30-close-remote-sessions-from-the-local-runner``,
# Phase 2)
# ---------------------------------------------------------------------------
# ``remote_terminal_end`` travels two SEPARATE paths: an open tab's bound grant
# (authorized like input, attachment left alone) and a fresh grant for a
# session this socket never attached to (verified, claimed, listened for, and
# ALWAYS released once the round trip settles). What is pinned: both forward
# ``terminal_end`` with the attach-shaped ``remote`` block under a minted id;
# ``force`` survives; the target's ``terminal_ended`` comes back rebuilt as
# ``remote_terminal_ended``; a target refusal reaches the source correlated by
# the source's request id; and an unanswered end is a TYPED timeout, not
# silence.


def _forwarded_ends(manager: Any) -> list[dict[str, Any]]:
    return [
        c.args[1]
        for c in manager.send_terminal.await_args_list
        if c.args[1].get("type") == "terminal_end"
    ]


async def _fresh_end(
    relay: RemoteTerminalRelay,
    ws: _FakeWS,
    manager: Any,
    claims: Any,
    *,
    request_id: str = "req-end-1",
    **extra: Any,
) -> None:
    with _verify(claims):
        await relay.handle_source_frame(
            {
                "type": "remote_terminal_end",
                "request_id": request_id,
                "grant": "opaque.jwt.here",
                **extra,
            },
            SOURCE_DEVICE,
            manager,
            ws,
        )


async def test_source_sent_door_and_origin_never_reach_the_target(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """The forwarded end is rebuilt: a device-socket ``door`` / ``origin`` dies."""
    ws = _FakeWS()
    manager = _manager()
    await _fresh_end(
        relay, ws, manager, _claims(), door="operator_single", origin="user_session"
    )
    (frame,) = _forwarded_ends(manager)
    assert "door" not in frame
    assert "origin" not in frame


async def test_remote_terminal_end_is_a_source_frame() -> None:
    assert rtr.is_source_frame("remote_terminal_end") is True
    assert rtr.is_remote_only_target_frame({"type": "terminal_ended"}) is True


async def test_end_ladder_sits_between_target_and_source_deadlines() -> None:
    # target graceful-exit deadline 60 s < relay 75 s < source 90 s, and NOT
    # the buffer TTL, which equals the target's deadline.
    assert relay_end.PENDING_END_TTL_SECONDS == 75.0
    assert 60.0 < relay_end.PENDING_END_TTL_SECONDS < 90.0
    assert relay_end.PENDING_END_TTL_SECONDS != rtr.PENDING_BUFFER_TTL_SECONDS


async def test_open_tab_end_forwards_terminal_end_with_the_remote_block(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    attach_remote = _forwarded_attach(manager)["remote"]
    session = relay._sessions[id(ws)]

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_end",
            "request_id": "req-end-1",
            "grant_jti": claims["jti"],
            "terminal_id": "t1",
            "force": True,
        },
    )

    assert ws.of_type("error") == [], ws.sent
    (frame,) = _forwarded_ends(manager)
    assert frame["terminal_id"] == "t1"
    assert frame["force"] is True
    # The SAME remote block terminal_attach carried — session_id included.
    assert frame["remote"] == attach_remote
    assert frame["remote"]["session_id"] == TARGET_SESSION
    assert frame["remote"]["grant_jti"] == claims["jti"]
    assert frame["remote"]["source_device_id"] == SOURCE_DEVICE
    # The wire id is the relay's, never the source's own.
    assert frame["request_id"] != "req-end-1"
    assert session.pending_end == {
        frame["request_id"]: rtr._PendingEnd(
            source_request_id="req-end-1",
            grant_jti=claims["jti"],
            target_device_id=TARGET_DEVICE,
            target_session_id=TARGET_SESSION,
            terminal_id="t1",
            end_only=False,
        )
    }
    await relay.release_source(ws)


async def test_open_tab_end_without_terminal_id_means_the_bound_terminal(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")

    await _send(
        relay,
        ws,
        manager,
        {"type": "remote_terminal_end", "request_id": "r", "grant_jti": claims["jti"]},
    )

    (frame,) = _forwarded_ends(manager)
    assert frame["terminal_id"] == "t1"
    # Absent / non-boolean force fails toward the GRACEFUL end.
    assert frame["force"] is False
    await relay.release_source(ws)


async def test_open_tab_end_naming_another_terminal_is_refused(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_end",
            "request_id": "r",
            "grant_jti": claims["jti"],
            "terminal_id": "t-other",
        },
    )

    assert _forwarded_ends(manager) == []
    assert ws.of_type("error")[-1]["code"] == "attach_not_registered"
    await relay.release_source(ws)


async def test_end_for_an_unregistered_grant_jti_is_refused(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    await _send(
        relay,
        ws,
        manager,
        {"type": "remote_terminal_end", "request_id": "r", "grant_jti": "nope"},
    )
    manager.send_terminal.assert_not_called()
    assert ws.of_type("error") == [
        {
            "type": "error",
            "code": "attach_not_registered",
            "message": "no attachment registered for this grant on this socket",
            "request_id": "r",
            "grant_jti": "nope",
        }
    ]


async def test_open_tab_ended_reply_routes_to_source_and_keeps_the_attachment(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_end",
            "request_id": "req-end-1",
            "grant_jti": claims["jti"],
        },
    )
    minted = _forwarded_ends(manager)[0]["request_id"]

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_ended",
            "request_id": minted,
            "session_id": TARGET_SESSION,
            "terminal_id": "t1",
            "outcome": "refused",
            "reason": "Refused: unsent draft in the prompt",
            "remote_echo": {"grant_jti": claims["jti"]},
        },
    )

    assert routed is True
    assert ws.of_type("remote_terminal_ended") == [
        {
            "type": "remote_terminal_ended",
            "request_id": "req-end-1",
            "grant_jti": claims["jti"],
            "session_id": TARGET_SESSION,
            "terminal_id": "t1",
            "outcome": "refused",
            "reason": "Refused: unsent draft in the prompt",
        }
    ]
    # An open tab survives its own end round trip: a refused end leaves the
    # pane live, and an ended one is retired by terminal_exit, not here.
    assert claims["jti"] in session.grants
    assert session.pending_end == {}
    assert session.pending_end_timers == {}
    assert not redis.empty()

    # ...and terminal_exit then retires it through the existing arm.
    await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {"type": "terminal_exit", "terminal_id": "t1", "exit_code": 0},
    )
    assert ws.of_type("remote_terminal_exit")
    assert session.grants == {}
    assert redis.empty()


async def test_second_end_while_one_is_pending_is_refused(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    frame = {"type": "remote_terminal_end", "grant_jti": claims["jti"]}
    await _send(relay, ws, manager, {**frame, "request_id": "a"})
    await _send(relay, ws, manager, {**frame, "request_id": "b"})

    assert len(_forwarded_ends(manager)) == 1
    assert ws.of_type("error")[-1]["code"] == rtr.CODE_END_PENDING
    assert ws.of_type("error")[-1]["request_id"] == "b"
    await relay.release_source(ws)


async def test_fresh_grant_end_claims_listens_and_forwards(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _fresh_end(relay, ws, manager, claims, force=True, terminal_id="t9")

    assert ws.of_type("error") == [], ws.sent
    (frame,) = _forwarded_ends(manager)
    assert frame["force"] is True
    assert frame["terminal_id"] == "t9"
    assert frame["remote"] == {
        "source_device_id": SOURCE_DEVICE,
        "grant_jti": claims["jti"],
        "session_id": TARGET_SESSION,
    }
    session = relay._sessions[id(ws)]
    att = session.grants[claims["jti"]]
    assert att.end_only is True
    assert att.attached is False
    # Claimed, and a return route exists for the reply.
    assert rtr.claim_key(claims["jti"]) in redis.strings
    assert TARGET_DEVICE in session.listeners
    # Never asked the target to BIND anything.
    assert _forwarded_attaches(manager) == []
    await relay.release_source(ws)


async def test_fresh_grant_admits_no_post_attach_frame(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _fresh_end(relay, ws, manager, claims)
    manager.send_terminal.reset_mock()

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_input",
            "grant_jti": claims["jti"],
            "terminal_id": None,
            "data": "eA==",
        },
    )
    manager.send_terminal.assert_not_called()
    # The reason (an end is in flight), not the symptom (nothing bound).
    assert ws.of_type("error")[-1]["code"] == "end_already_pending"
    assert claims["jti"] in relay._sessions[id(ws)].grants
    await relay.release_source(ws)


@pytest.mark.parametrize("outcome", ["ended", "refused"])
async def test_fresh_grant_claim_dropped_after_the_reply(
    relay: RemoteTerminalRelay, redis: _FakeRedis, outcome: str
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _fresh_end(relay, ws, manager, claims)
    minted = _forwarded_ends(manager)[0]["request_id"]
    session = relay._sessions[id(ws)]

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_ended",
            "request_id": minted,
            "session_id": TARGET_SESSION,
            "terminal_id": "t7",
            "outcome": outcome,
            "via": "no_live_claude" if outcome == "ended" else None,
        },
    )

    assert routed is True
    (reply,) = ws.of_type("remote_terminal_ended")
    assert reply["request_id"] == "req-end-1"
    assert reply["outcome"] == outcome
    assert reply["session_id"] == TARGET_SESSION
    assert reply["terminal_id"] == "t7"
    if outcome == "ended":
        assert reply["via"] == "no_live_claude"
    else:
        assert "via" not in reply
    # Released whatever the outcome: claim, record, listener, timer.
    assert session.grants == {}
    assert session.pending_end == {}
    assert session.pending_end_timers == {}
    assert redis.empty()
    assert session.listeners == {}


async def test_fresh_grant_claim_dropped_after_a_target_error(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _fresh_end(relay, ws, manager, claims)
    minted = _forwarded_ends(manager)[0]["request_id"]
    session = relay._sessions[id(ws)]

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "request_id": minted,
            "code": "attach_grant_unknown",
            "message": "no such grant",
        },
    )

    assert routed is True
    assert ws.of_type("remote_terminal_error") == [
        {
            "type": "remote_terminal_error",
            "grant_jti": claims["jti"],
            "code": "attach_grant_unknown",
            "message": "no such grant",
            "request_id": "req-end-1",
        }
    ]
    assert session.grants == {}
    assert session.pending_end_timers == {}
    assert redis.empty()
    # An end is never re-presented: that remedy belongs to a pending ATTACH.
    assert len(_forwarded_ends(manager)) == 1


async def test_remote_marked_uncorrelated_refusal_settles_a_fresh_end(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _fresh_end(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "code": "remote_block_required",
            "message": "refused",
            "remote": {"grant_jti": claims["jti"]},
        },
    )

    assert routed is True
    (err,) = ws.of_type("remote_terminal_error")
    assert err["request_id"] == "req-end-1"
    # A target refusal from the runner's own vocabulary passes through.
    assert err["code"] == "remote_block_required"
    assert session.grants == {}
    assert redis.empty()


async def test_open_tab_target_error_routes_via_pending_end_and_keeps_the_tab(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_end",
            "request_id": "req-end-1",
            "grant_jti": claims["jti"],
        },
    )
    minted = _forwarded_ends(manager)[0]["request_id"]

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "request_id": minted,
            "code": "remote_type_not_admitted",
            "message": "terminal_end not admitted",
        },
    )

    assert routed is True
    (err,) = ws.of_type("remote_terminal_error")
    assert err["request_id"] == "req-end-1"
    assert err["code"] == "remote_type_not_admitted"
    assert err["terminal_id"] == "t1"
    assert claims["jti"] in session.grants
    assert session.pending_end == {}
    assert session.pending_end_timers == {}
    await relay.release_source(ws)


async def test_ended_outcome_outside_the_closed_set_reads_unknown(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    await _fresh_end(relay, ws, manager, _claims())
    minted = _forwarded_ends(manager)[0]["request_id"]
    session = relay._sessions[id(ws)]

    await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {"type": "terminal_ended", "request_id": minted, "outcome": "totally_ended"},
    )

    (reply,) = ws.of_type("remote_terminal_ended")
    assert reply["outcome"] == "unknown"
    assert reply["terminal_id"] is None


async def test_ended_reply_on_another_targets_channel_is_not_ours(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    await _fresh_end(relay, ws, manager, _claims())
    minted = _forwarded_ends(manager)[0]["request_id"]
    session = relay._sessions[id(ws)]

    routed = await relay.route_target_frame(
        session,
        str(uuid4()),
        {"type": "terminal_ended", "request_id": minted, "outcome": "ended"},
    )

    assert routed is False
    assert ws.of_type("remote_terminal_ended") == []
    assert minted in session.pending_end
    await relay.release_source(ws)


@pytest.mark.parametrize(
    ("make_verifier_result", "expected_code"),
    [
        (lambda: CoordTokenInvalidError("bad signature"), "attach_grant_invalid"),
        (lambda: CoordTokenExpiredError("token expired"), "attach_grant_expired"),
        (lambda: _claims(device_id=str(uuid4())), "attach_grant_wrong_source"),
        (lambda: _claims(sub_type="create_grant"), "attach_grant_invalid"),
        (
            lambda: _claims(attach={"target_device_id": "not-a-uuid"}),
            "attach_grant_invalid",
        ),
    ],
)
async def test_fresh_grant_end_refused_with_typed_code_and_nothing_forwarded(
    relay: RemoteTerminalRelay,
    redis: _FakeRedis,
    make_verifier_result: Any,
    expected_code: str,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    await _fresh_end(relay, ws, manager, make_verifier_result())

    manager.send_terminal.assert_not_called()
    (err,) = ws.of_type("error")
    assert err["code"] == expected_code
    assert err["request_id"] == "req-end-1"
    assert redis.empty()


async def test_fresh_grant_already_claimed_elsewhere_is_consumed(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    claims = _claims()
    other_ws = _FakeWS()
    await _attach(relay, other_ws, _manager(), claims)

    ws = _FakeWS()
    manager = _manager()
    await _fresh_end(relay, ws, manager, claims)

    assert _forwarded_ends(manager) == []
    assert ws.of_type("error")[-1]["code"] == "attach_grant_consumed"
    await relay.release_source(other_ws)


async def test_fresh_grant_end_to_a_disconnected_target_is_refused_and_released(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager(target_connected=False)
    await _fresh_end(relay, ws, manager, _claims())

    assert ws.of_type("error")[-1]["code"] == "target_not_connected"
    session = relay._sessions[id(ws)]
    assert session.grants == {}
    assert session.pending_end == {}
    assert session.pending_end_timers == {}
    assert redis.empty()


async def test_unanswered_fresh_end_expires_with_a_typed_error(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    with patch.object(relay_end, "PENDING_END_TTL_SECONDS", 0.0):
        await _fresh_end(relay, ws, manager, claims)
        await _drain_background(relay)

    assert ws.of_type("remote_terminal_error") == [
        {
            "type": "remote_terminal_error",
            "grant_jti": claims["jti"],
            "code": "end_reply_timeout",
            "message": "target did not answer the end request in time; "
            "its outcome is unknown",
            "request_id": "req-end-1",
        }
    ]
    session = relay._sessions[id(ws)]
    assert session.grants == {}
    assert session.pending_end == {}
    assert session.pending_end_timers == {}
    assert redis.empty()
    assert ws.of_type("remote_terminal_ended") == []


async def test_unanswered_open_tab_end_expires_typed_and_keeps_the_tab(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    with patch.object(relay_end, "PENDING_END_TTL_SECONDS", 0.0):
        await _send(
            relay,
            ws,
            manager,
            {
                "type": "remote_terminal_end",
                "request_id": "r",
                "grant_jti": claims["jti"],
            },
        )
        await _drain_background(relay)

    (err,) = ws.of_type("remote_terminal_error")
    assert err["code"] == "end_reply_timeout"
    assert err["request_id"] == "r"
    assert err["terminal_id"] == "t1"
    session = relay._sessions[id(ws)]
    assert claims["jti"] in session.grants
    assert session.pending_end == {}
    await relay.release_source(ws)


async def test_a_settled_end_disarms_its_timer(relay: RemoteTerminalRelay) -> None:
    ws = _FakeWS()
    manager = _manager()
    await _fresh_end(relay, ws, manager, _claims())
    session = relay._sessions[id(ws)]
    minted = _forwarded_ends(manager)[0]["request_id"]
    timer = session.pending_end_timers[minted]

    await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {"type": "terminal_ended", "request_id": minted, "outcome": "ended"},
    )
    await asyncio.sleep(0)

    assert timer.cancelled()
    assert ws.of_type("remote_terminal_error") == []


async def test_release_source_disarms_pending_end_timers(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    await _fresh_end(relay, ws, manager, _claims())
    session = relay._sessions[id(ws)]
    (timer,) = session.pending_end_timers.values()

    await relay.release_source(ws)
    await asyncio.sleep(0)

    assert timer.cancelled()
    assert redis.empty()


async def test_router_publishes_terminal_ended_on_the_remote_only_channel() -> None:
    manager = _manager()
    msg = {
        "type": "terminal_ended",
        "request_id": "r",
        "session_id": TARGET_SESSION,
        "terminal_id": "t1",
        "outcome": "ended",
    }
    with patch.object(
        devices_ws.remote_terminal_relay, "publish_target_frame", AsyncMock()
    ) as p:
        await devices_ws._route_device_message(msg, "dev-1", "user-1", manager)
    p.assert_awaited_once_with("dev-1", msg)
    manager.send_terminal_response_to_mobiles.assert_not_called()


async def test_router_hands_remote_terminal_end_to_the_relay() -> None:
    manager = _manager()
    ws = _FakeWS()
    msg = {"type": "remote_terminal_end", "grant_jti": "j", "request_id": "r"}
    with patch.object(
        devices_ws.remote_terminal_relay, "handle_source_frame", AsyncMock()
    ) as h:
        await devices_ws._route_device_message(msg, "dev-1", "user-1", manager, 7, ws)
    h.assert_awaited_once_with(msg, "dev-1", manager, ws)
    manager.send_terminal_response_to_mobiles.assert_not_called()


async def test_open_tab_end_reply_after_terminal_exit_still_reaches_the_source(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """The COMMON order: the PTY closes (``terminal_exit``) before the reply.

    ``terminal_exit`` retires the tab and drops its attachment; the in-flight
    end must survive that and still be answered under the source's request id.
    """
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_end",
            "request_id": "req-end-1",
            "grant_jti": claims["jti"],
            "force": True,
        },
    )
    minted = _forwarded_ends(manager)[0]["request_id"]

    await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {"type": "terminal_exit", "terminal_id": "t1", "exit_code": 0},
    )
    assert session.grants == {}
    assert minted in session.pending_end
    # The return route stays up for the reply the end still owes.
    assert TARGET_DEVICE in session.listeners
    manager.relay.try_send_command_to_runner.reset_mock()

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_ended",
            "request_id": minted,
            "terminal_id": "t1",
            "outcome": "ended",
        },
    )

    assert routed is True
    assert ws.of_type("remote_terminal_ended") == [
        {
            "type": "remote_terminal_ended",
            "request_id": "req-end-1",
            "grant_jti": claims["jti"],
            "session_id": TARGET_SESSION,
            "terminal_id": "t1",
            "outcome": "ended",
        }
    ]
    assert session.pending_end == {}
    assert session.pending_end_timers == {}
    assert redis.empty()
    # Settled: now nothing needs the route, so it goes, unsubscribe matched.
    await _settle(lambda: TARGET_DEVICE not in session.listeners)
    assert session.listeners == {}
    manager.relay.try_send_command_to_runner.assert_awaited_with(
        TARGET_DEVICE,
        {"type": "terminal_unsubscribe", "runner_id": TARGET_DEVICE},
        require_local_connection=False,
    )


async def test_end_reply_after_terminal_exit_arrives_through_the_listener(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """The same order, end to end through the pubsub listener itself."""
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    await _send(
        relay,
        ws,
        manager,
        {"type": "remote_terminal_end", "request_id": "r", "grant_jti": claims["jti"]},
    )
    minted = _forwarded_ends(manager)[0]["request_id"]
    (pubsub,) = redis.pubsubs

    pubsub.push({"type": "terminal_exit", "terminal_id": "t1", "exit_code": 0})
    pubsub.push({"type": "terminal_ended", "request_id": minted, "outcome": "ended"})
    await _settle(lambda: bool(ws.of_type("remote_terminal_ended")))

    (reply,) = ws.of_type("remote_terminal_ended")
    assert reply["request_id"] == "r"
    assert reply["outcome"] == "ended"
    assert reply["terminal_id"] == "t1"
    session = relay._sessions[id(ws)]
    await _settle(lambda: pubsub.closed)
    assert session.listeners == {}
    assert pubsub.closed


async def test_open_tab_end_ttl_after_exit_stops_the_listener(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    with patch.object(relay_end, "PENDING_END_TTL_SECONDS", 0.05):
        await _send(
            relay,
            ws,
            manager,
            {
                "type": "remote_terminal_end",
                "request_id": "r",
                "grant_jti": claims["jti"],
            },
        )
        await relay.route_target_frame(
            session,
            TARGET_DEVICE,
            {"type": "terminal_exit", "terminal_id": "t1", "exit_code": 0},
        )
        assert TARGET_DEVICE in session.listeners
        await _drain_background(relay)

    assert ws.of_type("remote_terminal_error")[-1]["code"] == "end_reply_timeout"
    assert session.listeners == {}


async def test_open_tab_end_refusal_after_eviction_still_reaches_the_source(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    await _send(
        relay,
        ws,
        manager,
        {"type": "remote_terminal_end", "request_id": "r", "grant_jti": claims["jti"]},
    )
    minted = _forwarded_ends(manager)[0]["request_id"]
    await relay._evict(
        session, session.grants[claims["jti"]], code="listener_lost", message="x"
    )

    await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {"type": "error", "request_id": minted, "code": "session_not_local"},
    )

    errors = [e for e in ws.of_type("remote_terminal_error") if e.get("request_id")]
    assert errors[-1]["request_id"] == "r"
    assert errors[-1]["code"] == "session_not_local"
    assert session.pending_end == {}
    await relay.release_source(ws)


async def test_open_tab_end_is_settled_at_once_by_runner_disconnected(
    relay: RemoteTerminalRelay,
) -> None:
    """No reply can come from a dead socket: typed now, not after 75 s."""
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    await _send(
        relay,
        ws,
        manager,
        {"type": "remote_terminal_end", "request_id": "r", "grant_jti": claims["jti"]},
    )
    (timer,) = session.pending_end_timers.values()

    routed = await relay.route_target_frame(
        session, TARGET_DEVICE, {"type": "runner_disconnected"}
    )
    await _drain_background(relay)

    assert routed is True
    ends = [e for e in ws.of_type("remote_terminal_error") if e.get("request_id")]
    assert ends == [
        {
            "type": "remote_terminal_error",
            "grant_jti": claims["jti"],
            "code": "target_not_connected",
            "message": "target device's relay socket disconnected; "
            "the end's outcome is unknown",
            "request_id": "r",
            "terminal_id": "t1",
        }
    ]
    assert timer.cancelled()
    assert session.pending_end == {}
    assert session.pending_end_timers == {}
    assert session.grants == {}
    assert session.listeners == {}
    assert not [
        e
        for e in ws.of_type("remote_terminal_error")
        if e["code"] == "end_reply_timeout"
    ]


async def test_runner_disconnected_settles_an_end_that_outlived_its_tab(
    relay: RemoteTerminalRelay,
) -> None:
    """The tab is already retired, so only the pending end is ours to settle."""
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    await _send(
        relay,
        ws,
        manager,
        {"type": "remote_terminal_end", "request_id": "r", "grant_jti": claims["jti"]},
    )
    await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {"type": "terminal_exit", "terminal_id": "t1", "exit_code": 0},
    )
    assert session.grants == {}
    assert session.pending_end

    routed = await relay.route_target_frame(
        session, TARGET_DEVICE, {"type": "runner_disconnected"}
    )
    await _drain_background(relay)

    assert routed is True
    (err,) = ws.of_type("remote_terminal_error")
    assert err["code"] == "target_not_connected"
    assert err["request_id"] == "r"
    assert session.pending_end == {}
    assert session.listeners == {}


async def test_open_tab_end_is_settled_at_once_when_the_listener_dies(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    await _send(
        relay,
        ws,
        manager,
        {"type": "remote_terminal_end", "request_id": "r", "grant_jti": claims["jti"]},
    )
    (_, task) = session.listeners[TARGET_DEVICE]

    redis.pubsubs[0].push(ConnectionError("pubsub connection lost"))
    await _settle(task.done)
    await _drain_background(relay)

    ends = [e for e in ws.of_type("remote_terminal_error") if e.get("request_id")]
    assert len(ends) == 1
    assert ends[0]["code"] == "listener_lost"
    assert ends[0]["request_id"] == "r"
    assert ends[0]["terminal_id"] == "t1"
    assert session.pending_end == {}
    assert session.pending_end_timers == {}
    assert session.grants == {}
    assert redis.empty()


async def test_fresh_end_disconnect_settles_once_and_releases(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _fresh_end(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    manager.send_terminal.reset_mock()

    await relay.route_target_frame(
        session, TARGET_DEVICE, {"type": "runner_disconnected"}
    )
    await _drain_background(relay)

    (err,) = ws.of_type("remote_terminal_error")
    assert err["code"] == "target_not_connected"
    assert err["request_id"] == "req-end-1"
    assert session.grants == {}
    assert session.pending_end == {}
    assert session.pending_end_timers == {}
    assert redis.empty()
    # An end-only grant bound nothing, so no terminal_detach is sent for it.
    assert [c.args[1]["type"] for c in manager.send_terminal.await_args_list] == []


async def test_release_source_sends_no_detach_for_a_fresh_end(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    await _fresh_end(relay, ws, manager, _claims())
    manager.send_terminal.reset_mock()
    await relay.release_source(ws)
    manager.send_terminal.assert_not_called()


async def test_reply_racing_the_forward_arms_no_timer(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """The target answers while ``send_terminal`` is still awaiting."""
    ws = _FakeWS()
    manager = _manager()

    async def send_and_answer(target: str, frame: dict[str, Any]) -> bool:
        if frame.get("type") == "terminal_end":
            session = relay._sessions[id(ws)]
            await relay.route_target_frame(
                session,
                target,
                {
                    "type": "terminal_ended",
                    "request_id": frame["request_id"],
                    "outcome": "ended",
                },
            )
        return True

    manager.send_terminal = AsyncMock(side_effect=send_and_answer)
    await _fresh_end(relay, ws, manager, _claims())

    session = relay._sessions[id(ws)]
    assert ws.of_type("remote_terminal_ended")[0]["outcome"] == "ended"
    assert session.pending_end == {}
    assert session.pending_end_timers == {}
    assert session.grants == {}
    assert redis.empty()
    assert ws.of_type("error") == []


async def test_fresh_end_registry_failure_is_typed_and_leaves_nothing(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    with patch.object(
        relay.registry,
        "_write_grant_record",
        AsyncMock(side_effect=RuntimeError("redis down")),
    ):
        await _fresh_end(relay, ws, manager, _claims())

    assert ws.of_type("error")[-1]["code"] == "attach_registry_unavailable"
    assert _forwarded_ends(manager) == []
    session = relay._sessions[id(ws)]
    assert session.grants == {}
    assert redis.empty()


@pytest.mark.parametrize("by", ["token", "grant_jti"])
async def test_repeat_end_of_a_pending_fresh_end_is_end_already_pending(
    relay: RemoteTerminalRelay, by: str
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _fresh_end(relay, ws, manager, claims)
    if by == "token":
        await _fresh_end(relay, ws, manager, claims, request_id="req-end-2")
    else:
        await _send(
            relay,
            ws,
            manager,
            {
                "type": "remote_terminal_end",
                "request_id": "req-end-2",
                "grant_jti": claims["jti"],
            },
        )

    assert len(_forwarded_ends(manager)) == 1
    err = ws.of_type("error")[-1]
    assert err["code"] == "end_already_pending"
    assert err["request_id"] == "req-end-2"
    await relay.release_source(ws)


class _RaisingWS(_FakeWS):
    """A source socket whose send fails with a NON-benign exception.

    ``ValueError`` (an unserializable payload, say), because ``RuntimeError``
    is in ``BENIGN_SEND_EXCEPTIONS`` and ``_send_to_source`` swallows it.
    """

    def __init__(self, fail_on: set[str]) -> None:
        super().__init__()
        self.fail_on = fail_on

    async def send_json(self, payload: dict[str, Any]) -> None:
        if payload.get("type") in self.fail_on:
            raise ValueError("send blew up")
        await super().send_json(payload)


@pytest.mark.parametrize("settled_by", ["timeout", "reply", "refusal"])
async def test_a_failing_source_send_still_releases_a_fresh_end(
    relay: RemoteTerminalRelay, redis: _FakeRedis, settled_by: str
) -> None:
    ws = _RaisingWS({"remote_terminal_error", "remote_terminal_ended"})
    manager = _manager()
    claims = _claims()
    ttl = 0.0 if settled_by == "timeout" else 60.0
    with patch.object(relay_end, "PENDING_END_TTL_SECONDS", ttl):
        await _fresh_end(relay, ws, manager, claims)
        session = relay._sessions[id(ws)]
        minted = _forwarded_ends(manager)[0]["request_id"]
        if settled_by == "timeout":
            await _drain_background(relay)
        else:
            frame = (
                {"type": "terminal_ended", "request_id": minted, "outcome": "ended"}
                if settled_by == "reply"
                else {"type": "error", "request_id": minted, "code": "not_found"}
            )
            with pytest.raises(ValueError):
                await relay.route_target_frame(session, TARGET_DEVICE, frame)
            await _drain_background(relay)

    # The send failed, but the attachment and its claim did not leak...
    assert session.grants == {}
    assert session.pending_end == {}
    assert session.pending_end_timers == {}
    assert session.listeners == {}
    assert redis.empty()
    # ...so a later end of the same grant is not refused end_already_pending.
    await _fresh_end(relay, _FakeWS(), manager, claims, request_id="req-end-2")
    assert len(_forwarded_ends(manager)) == 2
    await relay.release_source(ws)


async def test_grant_expiring_mid_end_does_not_drop_the_real_reply(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _fresh_end(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    minted = _forwarded_ends(manager)[0]["request_id"]
    session.grants[claims["jti"]].exp = int(time.time()) - 1

    # Both sweeps run: the source-frame path's (this frame names another
    # grant) and the target-frame path's (the reply itself).
    await _send(
        relay,
        ws,
        manager,
        {"type": "remote_terminal_input", "grant_jti": "someone-else", "data": ""},
    )
    assert claims["jti"] in session.grants
    await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {"type": "terminal_ended", "request_id": minted, "outcome": "ended"},
    )

    (ended,) = ws.of_type("remote_terminal_ended")
    assert ended["request_id"] == "req-end-1"
    assert ended["outcome"] == "ended"
    assert ws.of_type("remote_terminal_error") == []
    assert session.grants == {}
    assert session.pending_end == {}
    assert redis.empty()


async def test_detach_of_a_pending_fresh_end_is_refused_and_keeps_the_end(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _fresh_end(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    minted = _forwarded_ends(manager)[0]["request_id"]
    manager.send_terminal.reset_mock()

    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_detach",
            "request_id": "req-detach",
            "grant_jti": claims["jti"],
        },
    )

    err = ws.of_type("error")[-1]
    assert err["code"] == "end_already_pending"
    assert err["request_id"] == "req-detach"
    assert claims["jti"] in session.grants
    assert minted in session.pending_end
    manager.send_terminal.assert_not_called()

    await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {"type": "terminal_ended", "request_id": minted, "outcome": "ended"},
    )
    assert ws.of_type("remote_terminal_ended")[0]["request_id"] == "req-end-1"
    assert session.grants == {}
    assert redis.empty()


async def test_failed_fresh_forward_never_drops_a_claim_it_no_longer_owns(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """Evicted during the forward's await, then re-claimed elsewhere."""
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    foreign = "another-socket"

    async def disconnect_mid_send(target: str, frame: dict[str, Any]) -> bool:
        if frame.get("type") == "terminal_end":
            session = relay._sessions[id(ws)]
            await relay.route_target_frame(
                session, target, {"type": "runner_disconnected"}
            )
            # The jti is free again, and another socket claims it.
            redis.strings[rtr.claim_key(claims["jti"])] = foreign
            return False
        return True

    manager.send_terminal = AsyncMock(side_effect=disconnect_mid_send)
    await _fresh_end(relay, ws, manager, claims)
    await _drain_background(relay)

    assert redis.strings.get(rtr.claim_key(claims["jti"])) == foreign
    session = relay._sessions[id(ws)]
    assert session.grants == {}
    assert session.pending_end == {}
    # The disconnect already answered the end; the failed send must not add a
    # second answer under the same request id.
    answers = [f for f in ws.sent if f.get("request_id") == "req-end-1"]
    assert len(answers) == 1, answers


# ---------------------------------------------------------------------------
# End protocol — characterization (relay-split plan Phase 0)
# ---------------------------------------------------------------------------
# Plan ``2026-10-04-web-remote-terminal-relay-is-one-class-of-four-protocols``
# moves the end protocol and its TTL into their own collaborator. These pin
# the timer-plus-shared-state interleavings the suite above left uncovered,
# and they must pass UNMODIFIED across that move.
#
# Branches deliberately left uncovered, as unreachable through any public
# path (each is a defensive guard; reaching it needs a private call):
# ``_cancel_end_timer`` with a non-``str`` id (every caller passes a ``str``
# key or checks first); ``_expire_pending_end`` waking to an already-popped
# entry (every path that pops an end also cancels its timer); and
# ``_release_end_only`` for an ``end_only`` entry whose attachment is gone or
# no longer ``end_only`` (dropping an ``end_only`` attachment sweeps its
# ``pending_end`` entries first).


async def test_fresh_end_listener_lost_answers_once_and_frees_the_claim(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _fresh_end(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    assert rtr.claim_key(claims["jti"]) in redis.strings
    assert len(session.pending_end) == 1
    (_, task) = session.listeners[TARGET_DEVICE]

    redis.pubsubs[0].push(ConnectionError("pubsub connection lost"))
    await _settle(task.done)
    await _drain_background(relay)

    assert ws.of_type("remote_terminal_error") == [
        {
            "type": "remote_terminal_error",
            "grant_jti": claims["jti"],
            "code": "listener_lost",
            "message": "return route to the target was lost; "
            "the end's outcome is unknown",
            "request_id": "req-end-1",
        }
    ]
    assert ws.of_type("error") == []
    assert rtr.claim_key(claims["jti"]) not in redis.strings
    assert redis.empty()
    assert session.grants == {}
    assert session.pending_end == {}
    assert session.pending_end_timers == {}
    assert session.listeners == {}


async def test_release_source_during_an_armed_end_timer_cancels_it_and_sends_nothing(
    relay: RemoteTerminalRelay, redis: _FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An open tab's end outlives the tab, but not the socket.

    The TTL is short and REAL time passes after the release, so a timer the
    release failed to disarm would have fired inside this test.
    """
    monkeypatch.setattr(_END_TTL_MODULE, "PENDING_END_TTL_SECONDS", 0.05)
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]
    await _send(
        relay,
        ws,
        manager,
        {"type": "remote_terminal_end", "request_id": "r", "grant_jti": claims["jti"]},
    )
    (timer,) = session.pending_end_timers.values()
    assert not timer.done()
    sent_before_release = list(ws.sent)

    await relay.release_source(ws)
    await asyncio.sleep(0.15)
    await _drain_background(relay)

    assert timer.cancelled()
    assert ws.sent == sent_before_release
    assert session.pending_end == {}
    assert session.pending_end_timers == {}
    assert redis.empty()


async def test_runner_disconnected_settles_only_that_targets_pending_ends(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    gone = await _attached_to(
        relay, ws, manager, TARGET_DEVICE, terminal_id="t1", request_id="ra"
    )
    alive = await _attached_to(
        relay, ws, manager, OTHER_TARGET, terminal_id="t2", request_id="rb"
    )
    session = relay._sessions[id(ws)]
    for claims, rid in ((gone, "end-a"), (alive, "end-b")):
        await _send(
            relay,
            ws,
            manager,
            {
                "type": "remote_terminal_end",
                "request_id": rid,
                "grant_jti": claims["jti"],
            },
        )
    timers = dict(session.pending_end_timers)
    (minted_a, minted_b) = [e["request_id"] for e in _forwarded_ends(manager)]

    routed = await relay.route_target_frame(
        session, TARGET_DEVICE, {"type": "runner_disconnected"}
    )
    await asyncio.sleep(0)

    assert routed is True
    answered = [f for f in ws.sent if f.get("request_id") in ("end-a", "end-b")]
    assert answered == [
        {
            "type": "remote_terminal_error",
            "grant_jti": gone["jti"],
            "code": "target_not_connected",
            "message": "target device's relay socket disconnected; "
            "the end's outcome is unknown",
            "request_id": "end-a",
            "terminal_id": "t1",
        }
    ]
    assert timers[minted_a].cancelled()
    assert not timers[minted_b].done()
    assert list(session.pending_end) == [minted_b]
    assert list(session.pending_end_timers) == [minted_b]
    assert list(session.grants) == [alive["jti"]]
    assert list(session.listeners) == [OTHER_TARGET]

    # The surviving end still settles by its own reply.
    await relay.route_target_frame(
        session,
        OTHER_TARGET,
        {"type": "terminal_ended", "request_id": minted_b, "outcome": "ended"},
    )
    (ended,) = ws.of_type("remote_terminal_ended")
    assert ended["request_id"] == "end-b"
    await relay.release_source(ws)


async def test_fresh_token_of_a_held_grant_takes_the_open_tab_path(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """The token of a grant already bound here is not a second claim."""
    ws = _FakeWS()
    manager = _manager()
    claims = await _attached(relay, ws, manager, terminal_id="t1")
    session = relay._sessions[id(ws)]

    await _fresh_end(relay, ws, manager, claims, request_id="r-tok")

    assert ws.of_type("error") == []
    (end,) = _forwarded_ends(manager)
    assert end["terminal_id"] == "t1"
    assert end["remote"]["grant_jti"] == claims["jti"]
    (entry,) = session.pending_end.values()
    assert entry.end_only is False
    assert entry.source_request_id == "r-tok"
    att = session.grants[claims["jti"]]
    assert att.end_only is False and att.attached is True
    await relay.release_source(ws)


async def test_fresh_end_claim_failure_is_typed_and_drops_nothing() -> None:
    """The claim itself raised: nothing was claimed, so nothing is released."""
    redis = _BrokenRedis(fail="set")
    relay = RemoteTerminalRelay(redis_client=redis, subscriber_client=redis)
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()

    await _fresh_end(relay, ws, manager, claims)

    assert ws.of_type("error") == [
        {
            "type": "error",
            "code": "attach_registry_unavailable",
            "message": "attachment registry temporarily unavailable",
            "request_id": "req-end-1",
            "grant_jti": claims["jti"],
        }
    ]
    assert _forwarded_ends(manager) == []
    session = relay._sessions[id(ws)]
    assert session.grants == {}
    assert session.listeners == {}
    # No compare-and-delete was attempted for a claim that never landed.
    assert not [c for c in redis.commands if c[0] == "delete"]
    assert redis.empty()


async def test_fresh_end_send_raising_is_target_not_connected(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    manager.send_terminal = AsyncMock(side_effect=ConnectionError("target gone"))
    claims = _claims()

    await _fresh_end(relay, ws, manager, claims)

    (err,) = ws.of_type("error")
    assert err["code"] == "target_not_connected"
    assert err["request_id"] == "req-end-1"
    assert err["grant_jti"] == claims["jti"]
    session = relay._sessions[id(ws)]
    assert session.grants == {}
    assert session.pending_end == {}
    assert session.pending_end_timers == {}
    assert redis.empty()


async def test_end_timeout_without_a_source_request_id_omits_it(
    relay: RemoteTerminalRelay, redis: _FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(_END_TTL_MODULE, "PENDING_END_TTL_SECONDS", 0.0)
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()

    await _fresh_end(relay, ws, manager, claims, request_id=None)  # type: ignore[arg-type]
    await asyncio.wait_for(_drain_background(relay), timeout=1.0)

    assert ws.of_type("remote_terminal_error") == [
        {
            "type": "remote_terminal_error",
            "grant_jti": claims["jti"],
            "code": "end_reply_timeout",
            "message": "target did not answer the end request in time; "
            "its outcome is unknown",
        }
    ]
    assert redis.empty()


class _GatedWS(_FakeWS):
    """Holds the FIRST ``remote_terminal_error`` send until ``release`` is set."""

    def __init__(self) -> None:
        super().__init__()
        self.waiting = False
        self.release = asyncio.Event()

    async def send_json(self, payload: dict[str, Any]) -> None:
        if payload.get("type") == "remote_terminal_error" and not self.release.is_set():
            self.waiting = True
            await self.release.wait()
        await super().send_json(payload)


async def test_reply_landing_mid_settle_is_answered_once_by_the_reply(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """A ``runner_disconnected`` settling ends must skip one a reply took.

    The settle sweep awaits each answer's send. A ``terminal_ended`` for the
    NEXT end arriving during that await pops it first, so the sweep finds it
    gone: the end is answered once, by the real reply, never twice.
    """
    ws = _GatedWS()
    manager = _manager()
    first = await _attached(relay, ws, manager, terminal_id="t1")
    second = await _attached(relay, ws, manager, terminal_id="t2", request_id="r2")
    session = relay._sessions[id(ws)]
    for claims, rid in ((first, "end-1"), (second, "end-2")):
        await _send(
            relay,
            ws,
            manager,
            {
                "type": "remote_terminal_end",
                "request_id": rid,
                "grant_jti": claims["jti"],
            },
        )
    (_, minted_2) = [e["request_id"] for e in _forwarded_ends(manager)]

    disconnect = asyncio.create_task(
        relay.route_target_frame(
            session, TARGET_DEVICE, {"type": "runner_disconnected"}
        )
    )
    await _settle(lambda: ws.waiting)
    assert ws.waiting
    reply = asyncio.create_task(
        relay.route_target_frame(
            session,
            TARGET_DEVICE,
            {"type": "terminal_ended", "request_id": minted_2, "outcome": "ended"},
        )
    )
    await _settle(lambda: minted_2 not in session.pending_end)
    assert minted_2 not in session.pending_end
    ws.release.set()
    await asyncio.wait_for(asyncio.gather(disconnect, reply), timeout=5.0)
    await _drain_background(relay)

    assert [f["type"] for f in ws.sent if f.get("request_id") == "end-2"] == [
        "remote_terminal_ended"
    ]
    (err_1,) = [f for f in ws.sent if f.get("request_id") == "end-1"]
    assert err_1["code"] == "target_not_connected"
    assert session.pending_end == {}
    assert session.pending_end_timers == {}
    await relay.release_source(ws)


# ---------------------------------------------------------------------------
# Tunable seams — a patch must REACH the code (vet item 10)
# ---------------------------------------------------------------------------
# There is no per-test timeout in this suite, so a test patching a tunable on a
# module the code no longer reads it from would still pass: slowly, against the
# real value. These bound the wait far below the real defaults (3 s and 75 s),
# so a dead patch fails with ``TimeoutError`` instead.


async def test_attach_represent_delay_seam_reaches_the_represent_timer(
    relay: RemoteTerminalRelay, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert rtr.ATTACH_REPRESENT_DELAY_SECONDS >= 2.0
    monkeypatch.setattr(_ATTACH_DELAY_MODULE, "ATTACH_REPRESENT_DELAY_SECONDS", 0)
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _arm_represent(relay, ws, manager, claims)

    await asyncio.wait_for(_drain_background(relay), timeout=1.0)

    first, second = _forwarded_attaches(manager)
    assert second["remote"]["grant_jti"] == first["remote"]["grant_jti"]
    assert second["request_id"] != first["request_id"]
    await relay.release_source(ws)


async def test_pending_end_ttl_seam_reaches_the_end_timer(
    relay: RemoteTerminalRelay, redis: _FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert relay_end.PENDING_END_TTL_SECONDS >= 2.0
    monkeypatch.setattr(_END_TTL_MODULE, "PENDING_END_TTL_SECONDS", 0.0)
    ws = _FakeWS()
    manager = _manager()
    claims = _claims()
    await _fresh_end(relay, ws, manager, claims)

    await asyncio.wait_for(_drain_background(relay), timeout=1.0)

    (err,) = ws.of_type("remote_terminal_error")
    assert err["code"] == "end_reply_timeout"
    assert err["request_id"] == "req-end-1"
    assert redis.empty()


# ---------------------------------------------------------------------------
# Close under a CREATE grant (plan
# ``2026-09-23-remote-create-residuals-after-coord-registration-confirm``, Phase 2)
# ---------------------------------------------------------------------------
# A source that created a terminal and then failed to attach closes the orphan
# under the create grant it spent: ``remote_terminal_end`` carrying
# ``create_grant``. What is pinned: the exact forwarded frame; that neither grant
# kind is admitted on the other's door; that the capability is checked before
# anything reaches an attach path; that the create's own spawn claim neither
# blocks the close nor is released by it; and that the attachment settles like
# any ``end_only`` one.

_CREATE_TOKEN = "opaque.create.jwt"


async def _close_orphan(
    relay: RemoteTerminalRelay,
    ws: _FakeWS,
    manager: Any,
    claims: Any,
    *,
    request_id: str = "req-close-1",
    **extra: Any,
) -> None:
    frame: dict[str, Any] = {
        "type": "remote_terminal_end",
        "request_id": request_id,
        "force": True,
        "create_grant": _CREATE_TOKEN,
        "terminal_id": "t-orphan",
        **extra,
    }
    with _verify(claims):
        await relay.handle_source_frame(frame, SOURCE_DEVICE, manager, ws)


async def test_create_close_forwards_exactly_the_contract_frame(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    verify = AsyncMock(return_value=claims)
    with patch.object(rtr.coord_jwks_client, "verify_token", verify):
        await relay.handle_source_frame(
            {
                "type": "remote_terminal_end",
                "request_id": "req-close-1",
                "force": True,
                "create_grant": _CREATE_TOKEN,
                "terminal_id": "t-orphan",
            },
            SOURCE_DEVICE,
            manager,
            ws,
        )

    verify.assert_awaited_once_with(_CREATE_TOKEN)
    assert ws.sent == []
    assert manager.send_terminal.await_args.args[0] == TARGET_DEVICE
    (frame,) = _forwarded_ends(manager)
    minted, timestamp = frame.pop("request_id"), frame.pop("timestamp")
    assert minted != "req-close-1" and len(minted) == 32
    assert isinstance(timestamp, str) and timestamp
    assert frame == {
        "type": "terminal_end",
        "force": True,
        "terminal_id": "t-orphan",
        "remote": {
            "source_device_id": SOURCE_DEVICE,
            "grant_jti": claims["jti"],
            "kind": "create",
        },
    }
    await relay.release_source(ws)


@pytest.mark.parametrize(
    ("sent", "forwarded"),
    [(True, True), (False, False), ("true", False), (1, False), (None, False)],
)
async def test_create_close_force_is_true_only_for_the_json_literal(
    relay: RemoteTerminalRelay, sent: Any, forwarded: bool
) -> None:
    ws = _FakeWS()
    manager = _manager()
    await _close_orphan(relay, ws, manager, _create_claims(), force=sent)

    assert _forwarded_ends(manager)[0]["force"] is forwarded
    await relay.release_source(ws)


async def test_attach_end_remote_block_stays_byte_identical(
    relay: RemoteTerminalRelay,
) -> None:
    """The session-less create block must not change a byte of the attach one."""
    ws = _FakeWS()
    manager = _manager()
    claims = _claims(
        attach={
            "target_device_id": TARGET_DEVICE,
            "target_session_id": TARGET_SESSION,
            "terminal_id": "t1",
        }
    )
    await _fresh_end(relay, ws, manager, claims)

    (frame,) = _forwarded_ends(manager)
    assert json.dumps(frame["remote"]) == json.dumps(
        {
            "source_device_id": SOURCE_DEVICE,
            "grant_jti": claims["jti"],
            "session_id": TARGET_SESSION,
            "terminal_id": "t1",
        }
    )
    await relay.release_source(ws)


# Factories, not values — see the note on the attach parametrisation above.
@pytest.mark.parametrize(
    ("make_verifier_result", "expected_code"),
    [
        # An attach JWT presented as the create capability.
        (lambda: _claims(), "create_grant_invalid"),
        (lambda: _create_claims(sub_type="device"), "create_grant_invalid"),
        (lambda: CoordTokenInvalidError("bad signature"), "create_grant_invalid"),
        (lambda: CoordTokenExpiredError("token expired"), "create_grant_expired"),
        (lambda: _create_claims(exp=int(time.time()) - 5), "create_grant_expired"),
        (lambda: _create_claims(device_id=str(uuid4())), "create_grant_wrong_source"),
        (
            lambda: _create_claims(create={"target_device_id": "not-a-uuid"}),
            "create_grant_invalid",
        ),
    ],
)
async def test_create_close_refused_with_typed_code_and_nothing_forwarded(
    relay: RemoteTerminalRelay,
    redis: _FakeRedis,
    make_verifier_result: Any,
    expected_code: str,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    await _close_orphan(relay, ws, manager, make_verifier_result())

    manager.send_terminal.assert_not_called()
    (err,) = ws.of_type("error")
    assert err["code"] == expected_code
    assert err["request_id"] == "req-close-1"
    assert redis.empty()
    assert relay._sessions[id(ws)].grants == {}


async def test_create_jwt_in_grant_does_not_widen_the_attach_path(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    await _fresh_end(relay, ws, manager, _create_claims(), terminal_id="t-orphan")

    manager.send_terminal.assert_not_called()
    (err,) = ws.of_type("error")
    assert err["code"] == "attach_grant_invalid"
    assert redis.empty()


@pytest.mark.parametrize("terminal_id", [None, "", 7, ["t-orphan"]])
async def test_create_close_needs_a_named_terminal(
    relay: RemoteTerminalRelay, redis: _FakeRedis, terminal_id: Any
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _close_orphan(relay, ws, manager, claims, terminal_id=terminal_id)

    manager.send_terminal.assert_not_called()
    (err,) = ws.of_type("error")
    assert err["code"] == "create_grant_invalid"
    assert err["grant_jti"] == claims["jti"]
    assert redis.empty()


async def test_create_close_with_no_terminal_id_key_is_refused(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    with _verify(_create_claims()):
        await _send(
            relay,
            ws,
            manager,
            {
                "type": "remote_terminal_end",
                "request_id": "r",
                "create_grant": _CREATE_TOKEN,
            },
        )

    manager.send_terminal.assert_not_called()
    assert ws.of_type("error")[0]["code"] == "create_grant_invalid"
    assert redis.empty()


@pytest.mark.parametrize("create_grant", ["", None, 5, ["token"], {"a": 1}])
async def test_unusable_create_grant_never_falls_through_to_an_attach_path(
    relay: RemoteTerminalRelay, redis: _FakeRedis, create_grant: Any
) -> None:
    """A usable attach ``grant`` beside it must not rescue the frame."""
    ws = _FakeWS()
    manager = _manager()
    verify = AsyncMock(return_value=_claims())
    with patch.object(rtr.coord_jwks_client, "verify_token", verify):
        await _send(
            relay,
            ws,
            manager,
            {
                "type": "remote_terminal_end",
                "request_id": "r",
                "create_grant": create_grant,
                "grant": "opaque.attach.jwt",
            },
        )

    verify.assert_not_awaited()
    manager.send_terminal.assert_not_called()
    (err,) = ws.of_type("error")
    assert err["code"] == "create_grant_invalid"
    assert redis.empty()


async def test_both_capabilities_with_a_grant_token_is_refused(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    await _close_orphan(relay, ws, manager, _create_claims(), grant="opaque.attach.jwt")

    manager.send_terminal.assert_not_called()
    (err,) = ws.of_type("error")
    assert err["code"] == "create_grant_invalid"
    assert redis.empty()


async def test_both_capabilities_naming_an_open_tab_leaves_the_tab_alone(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    attached = await _attached(relay, ws, manager)

    await _close_orphan(relay, ws, manager, _create_claims(), grant_jti=attached["jti"])

    assert _forwarded_ends(manager) == []
    assert ws.of_type("error")[-1]["code"] == "create_grant_invalid"
    held = relay._sessions[id(ws)].grants[attached["jti"]]
    assert held.attached and held.terminal_id == "t1"
    await relay.release_source(ws)


async def test_create_close_of_a_create_still_in_flight_is_consumed(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _create(relay, ws, manager, claims)

    await _close_orphan(relay, ws, manager, claims)

    assert _forwarded_ends(manager) == []
    (err,) = ws.of_type("error")
    assert err["code"] == "create_grant_consumed"
    # The refusal touched nothing: the create still settles normally.
    session = relay._sessions[id(ws)]
    assert len(session.pending_create) == 1
    assert session.grants[claims["jti"]].end_only is False
    await relay.release_source(ws)


async def test_second_create_close_on_the_socket_is_end_already_pending(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _close_orphan(relay, ws, manager, claims)
    await _close_orphan(relay, ws, manager, claims, request_id="req-close-2")

    assert len(_forwarded_ends(manager)) == 1
    (err,) = ws.of_type("error")
    assert err["code"] == "end_already_pending"
    assert err["request_id"] == "req-close-2"
    assert len(relay._sessions[id(ws)].pending_end) == 1
    await relay.release_source(ws)


async def test_create_close_claim_contention_is_consumed(
    relay: RemoteTerminalRelay,
) -> None:
    claims = _create_claims()
    first_ws = _FakeWS()
    first_manager = _manager()
    await _close_orphan(relay, first_ws, first_manager, claims)

    ws = _FakeWS()
    manager = _manager()
    await _close_orphan(relay, ws, manager, claims)

    assert _forwarded_ends(manager) == []
    (err,) = ws.of_type("error")
    assert err["code"] == "create_grant_consumed"
    assert relay._sessions[id(ws)].grants == {}
    # The loser's refusal did not release the winner's claim.
    assert len(relay._sessions[id(first_ws)].pending_end) == 1
    await relay.release_source(first_ws)


async def test_create_close_record_never_touches_a_concurrent_creates_record(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """A create and a close under the same jti in flight at once (two sockets)
    each write their OWN record, and the close settling deletes only its own.
    Sharing ``remote_attach:grant:{jti}`` let the close overwrite the create's
    record and then delete it out from under the create still awaiting its
    reply."""
    claims = _create_claims()
    jti = claims["jti"]
    create_ws = _FakeWS()
    create_manager = _manager()
    await _create(relay, create_ws, create_manager, claims)
    create_record_key = rtr.grant_key(jti)
    create_record = dict(redis.hashes[create_record_key])
    assert create_record["kind"] == "create"
    assert create_record["request_id"] == "req-create-1"

    close_ws = _FakeWS()
    close_manager = _manager()
    await _close_orphan(relay, close_ws, close_manager, claims)
    assert close_ws.of_type("error") == [], close_ws.sent
    close_record_key = rtr.create_close_grant_key(jti)
    assert close_record_key != create_record_key
    assert redis.hashes[close_record_key]["request_id"] == "req-close-1"
    # The close's write left the create's record exactly as the create wrote it.
    assert redis.hashes[create_record_key] == create_record

    close_session = relay._sessions[id(close_ws)]
    (end,) = _forwarded_ends(close_manager)
    assert await relay.route_target_frame(
        close_session,
        TARGET_DEVICE,
        {
            "type": "terminal_ended",
            "request_id": end["request_id"],
            "terminal_id": "t-orphan",
            "outcome": "ended",
        },
    )
    assert close_ws.of_type("remote_terminal_ended")[0]["outcome"] == "ended"

    # The close released only its own keys: the create's record survives, and
    # the create is still pending on its socket.
    assert close_record_key not in redis.hashes
    assert redis.hashes[create_record_key] == create_record
    assert len(relay._sessions[id(create_ws)].pending_create) == 1
    await relay.release_source(close_ws)
    await relay.release_source(create_ws)


async def test_create_then_failed_attach_closes_and_keeps_the_spawn_single_use(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """The real sequence. A create leaves its claim set until the grant expires,
    so a close claiming THAT key would refuse every genuine orphan."""
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _create(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_created",
            "request_id": _forwarded_create(manager)["request_id"],
            "terminal": {"id": "t-orphan"},
        },
    )
    assert routed is True
    assert session.grants == {}
    spawn_claim = rtr.claim_key(claims["jti"])
    assert spawn_claim in redis.strings

    await _close_orphan(relay, ws, manager, claims)

    assert ws.of_type("error") == []
    (end,) = _forwarded_ends(manager)
    assert await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_ended",
            "request_id": end["request_id"],
            "terminal_id": "t-orphan",
            "outcome": "ended",
        },
    )
    assert ws.of_type("remote_terminal_ended")[0]["outcome"] == "ended"

    # The close released only itself: the jti still cannot buy a second spawn.
    assert set(redis.strings) == {spawn_claim}
    assert session.grants == {}
    await _create(relay, ws, manager, claims, request_id="req-replay")
    assert len(_forwarded_creates(manager)) == 1
    assert ws.of_type("error")[-1]["code"] == "create_grant_consumed"
    await relay.release_source(ws)


async def test_a_create_grant_buys_no_other_frame_around_its_close(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    """The close is the create grant's ONLY extra door. While a close under it
    is in flight, and with the token itself presented as ``create_grant`` on
    any other source frame, input/resize/buffer/flow/detach are each refused
    and nothing reaches the target."""
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _close_orphan(relay, ws, manager, claims)
    assert ws.of_type("error") == [], ws.sent
    assert len(_forwarded_ends(manager)) == 1
    manager.send_terminal.reset_mock()

    others: tuple[dict[str, Any], ...] = (
        {"type": "remote_terminal_input", "data": "eA=="},
        {"type": "remote_terminal_resize", "cols": 10, "rows": 10},
        {"type": "remote_terminal_buffer"},
        {"type": "remote_terminal_flow", "paused": True},
        {"type": "remote_terminal_detach"},
    )
    # Each variant's refusal code is asserted, so the test cannot pass on an
    # unrelated refusal:
    # - ``grant_jti`` naming the close's jti: the attachment IS registered on
    #   this socket (end_only, close in flight), so the refusal is the
    #   end-pending gate that every session-scoped door hits before any other
    #   check — ``end_already_pending``, never ``attach_not_registered``.
    # - ``create_grant`` alone: these frames take their capability from
    #   ``grant_jti`` only and never read ``create_grant``, so the token buys
    #   nothing and the frame names no attachment. ``attach_not_registered`` is
    #   the honest code here — it IS the capability refusal for a token these
    #   doors do not accept.
    for msg in others:
        for capability, expected_code in (
            ({"grant_jti": claims["jti"]}, "end_already_pending"),
            ({"create_grant": _CREATE_TOKEN}, "attach_not_registered"),
        ):
            ws.sent.clear()
            with _verify(claims):
                await relay.handle_source_frame(
                    {
                        **msg,
                        **capability,
                        "request_id": "req-abuse",
                        "terminal_id": "t-orphan",
                    },
                    SOURCE_DEVICE,
                    manager,
                    ws,
                )
            errors = ws.of_type("error")
            assert len(errors) == 1, (msg["type"], capability, ws.sent)
            assert errors[0]["code"] == expected_code, (
                msg["type"],
                capability,
                errors[0],
            )
            manager.send_terminal.assert_not_called()
    # The close is still in flight and untouched by any of the refusals.
    assert len(relay._sessions[id(ws)].pending_end) == 1
    await relay.release_source(ws)


async def test_create_close_reply_is_rebuilt_and_drops_attachment_and_claim(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _close_orphan(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    close_claim = relay_registry.create_close_claim_key(claims["jti"])
    assert close_claim in redis.strings
    assert session.grants[claims["jti"]].end_only is True
    (end,) = _forwarded_ends(manager)

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_ended",
            "request_id": end["request_id"],
            "terminal_id": "t-orphan",
            "outcome": "ended",
            "via": "force",
            "remote": {"grant_jti": "target-supplied"},
        },
    )

    assert routed is True
    assert ws.of_type("remote_terminal_ended") == [
        {
            "type": "remote_terminal_ended",
            "request_id": "req-close-1",
            "grant_jti": claims["jti"],
            "session_id": None,
            "terminal_id": "t-orphan",
            "outcome": "ended",
            "via": "force",
        }
    ]
    assert session.grants == {}
    assert session.pending_end == {}
    assert session.pending_end_timers == {}
    assert session.listeners == {}
    assert redis.empty()
    await relay.release_source(ws)


@pytest.mark.parametrize(
    "code", ["remote_create_close_attached", "remote_create_close_terminal_mismatch"]
)
@pytest.mark.parametrize("frame_type", ["error", "remote_terminal_error"])
async def test_create_close_target_refusal_reaches_the_source_and_drops(
    relay: RemoteTerminalRelay, redis: _FakeRedis, code: str, frame_type: str
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _close_orphan(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    (end,) = _forwarded_ends(manager)

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": frame_type,
            "request_id": end["request_id"],
            "code": code,
            "message": "refused",
        },
    )

    assert routed is True
    assert ws.of_type("remote_terminal_error") == [
        {
            "type": "remote_terminal_error",
            "grant_jti": claims["jti"],
            "code": code,
            "message": "refused",
            "request_id": "req-close-1",
        }
    ]
    assert session.grants == {}
    assert session.pending_end == {}
    assert redis.empty()
    await relay.release_source(ws)


async def test_create_close_refusal_marked_only_by_grant_settles_the_end(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _close_orphan(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]

    routed = await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "error",
            "code": "remote_create_close_terminal_mismatch",
            "message": "no",
            "remote": {"grant_jti": claims["jti"]},
        },
    )

    assert routed is True
    (err,) = ws.of_type("remote_terminal_error")
    assert err["code"] == "remote_create_close_terminal_mismatch"
    assert err["request_id"] == "req-close-1"
    assert session.grants == {}
    assert redis.empty()
    await relay.release_source(ws)


async def test_create_close_ttl_settles_typed_and_a_retry_may_follow(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    with patch.object(relay_end, "PENDING_END_TTL_SECONDS", 0.0):
        await _close_orphan(relay, ws, manager, claims)
        await _drain_background(relay)

    (err,) = ws.of_type("remote_terminal_error")
    assert err["code"] == "end_reply_timeout"
    assert err["request_id"] == "req-close-1"
    session = relay._sessions[id(ws)]
    assert session.grants == {}
    assert session.pending_end == {}
    assert redis.empty()

    # UNKNOWN is not spent: the source may ask again under the same grant.
    await _close_orphan(relay, ws, manager, claims, request_id="req-close-2")
    assert len(_forwarded_ends(manager)) == 2
    await relay.release_source(ws)


async def test_create_close_to_a_disconnected_target_is_refused_and_released(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager(target_connected=False)
    claims = _create_claims()
    await _close_orphan(relay, ws, manager, claims)

    (err,) = ws.of_type("error")
    assert err["code"] == "target_not_connected"
    assert err["request_id"] == "req-close-1"
    session = relay._sessions[id(ws)]
    assert session.grants == {}
    assert session.pending_end == {}
    assert redis.empty()


@pytest.mark.parametrize("failing", ["set", "hset"])
async def test_create_close_registry_failure_is_typed_and_releases_the_claim(
    relay: RemoteTerminalRelay,
    redis: _FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
    failing: str,
) -> None:
    monkeypatch.setattr(redis, failing, AsyncMock(side_effect=RuntimeError("down")))
    ws = _FakeWS()
    manager = _manager()
    await _close_orphan(relay, ws, manager, _create_claims())

    assert _forwarded_ends(manager) == []
    (err,) = ws.of_type("error")
    assert err["code"] == "attach_registry_unavailable"
    assert relay._sessions[id(ws)].grants == {}
    assert redis.strings == {}


async def test_create_close_settles_when_the_target_socket_dies(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _close_orphan(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]

    routed = await relay.route_target_frame(
        session, TARGET_DEVICE, {"type": "runner_disconnected"}
    )

    assert routed is True
    (err,) = ws.of_type("remote_terminal_error")
    assert err["code"] == "target_not_connected"
    assert err["request_id"] == "req-close-1"
    assert session.grants == {}
    assert session.pending_end == {}
    assert redis.empty()
    await relay.release_source(ws)


async def test_create_close_settles_when_the_listener_is_lost(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _close_orphan(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]

    redis.pubsubs[-1].push(RuntimeError("pubsub died"))
    await _settle(lambda: bool(ws.of_type("remote_terminal_error")))
    await _settle(lambda: not session.grants)

    (err,) = ws.of_type("remote_terminal_error")
    assert err["code"] == "listener_lost"
    assert err["request_id"] == "req-close-1"
    assert session.grants == {}
    assert session.pending_end == {}
    assert redis.empty()
    await relay.release_source(ws)


async def test_in_flight_create_close_is_not_mistaken_for_an_in_flight_create(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _close_orphan(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    (end,) = _forwarded_ends(manager)

    assert session.pending_create == {}
    assert (
        await relay.route_target_frame(
            session,
            TARGET_DEVICE,
            {
                "type": "terminal_created",
                "request_id": end["request_id"],
                "terminal": {"id": "t-orphan"},
            },
        )
        is False
    )
    assert ws.of_type("remote_terminal_created") == []
    assert end["request_id"] in session.pending_end

    # A create re-presented meanwhile is refused and forwards nothing.
    await _create(relay, ws, manager, claims, request_id="req-replay")
    assert _forwarded_creates(manager) == []
    assert ws.of_type("error")[-1]["code"] == "create_grant_consumed"

    # Only the end's own settlement may end it: a detach is refused.
    await _send(
        relay,
        ws,
        manager,
        {
            "type": "remote_terminal_detach",
            "request_id": "r",
            "grant_jti": claims["jti"],
        },
    )
    assert ws.of_type("error")[-1]["code"] == "end_already_pending"
    assert claims["jti"] in session.grants
    await relay.release_source(ws)


async def test_expiry_sweep_leaves_an_in_flight_create_close_to_its_reply(
    relay: RemoteTerminalRelay,
) -> None:
    ws = _FakeWS()
    manager = _manager()
    claims = _create_claims()
    await _close_orphan(relay, ws, manager, claims)
    session = relay._sessions[id(ws)]
    session.grants[claims["jti"]].exp = int(time.time()) - 1
    (end,) = _forwarded_ends(manager)

    assert await relay.route_target_frame(
        session,
        TARGET_DEVICE,
        {
            "type": "terminal_ended",
            "request_id": end["request_id"],
            "terminal_id": "t-orphan",
            "outcome": "ended",
        },
    )

    assert ws.of_type("remote_terminal_error") == []
    assert ws.of_type("remote_terminal_ended")[0]["outcome"] == "ended"
    assert session.grants == {}
    await relay.release_source(ws)


async def test_release_source_during_a_create_close_sends_no_detach(
    relay: RemoteTerminalRelay, redis: _FakeRedis
) -> None:
    ws = _FakeWS()
    manager = _manager()
    await _close_orphan(relay, ws, manager, _create_claims())

    await relay.release_source(ws)

    assert [
        c.args[1]["type"]
        for c in manager.send_terminal.await_args_list
        if c.args[1].get("type") == "terminal_detach"
    ] == []
    assert redis.empty()


@pytest.mark.parametrize(
    "code", ["remote_create_close_attached", "remote_create_close_terminal_mismatch"]
)
async def test_create_close_refusal_codes_are_target_codes_not_relay_codes(
    code: str,
) -> None:
    assert rtr.namespace_target_code(code) == code
    assert code in rtr.TARGET_ERROR_CODES
    assert code not in rtr.RELAY_ERROR_CODES
