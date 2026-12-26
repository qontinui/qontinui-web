"""Regression tests for the device-bridge runner-proxy remediation.

Three invariants, all from
``plans/2026-08-27-mobile-cloud-relay-unreachable-remediation.md``:

* **W1** — the co-located (legacy, no ``X-Qontinui-Device-Id``) arm of
  :func:`app.api.v1.endpoints.device_bridge_ws.runner_proxy` must not block
  the event loop. It used ``urllib.request.urlopen(req, timeout=30)`` inside
  an ``async def``, so one slow runner stalled *every* request served by that
  worker for up to 30s — the leading suspect for the 34s ``/health`` that
  made the coord JWKS fetch look like the fault.
* **W3** — ``_runner_proxy_relay`` has exactly ONE 503 emitter: the
  ``ws_session_id IS NULL`` branch. The ``except RunnerNotConnectedError``
  arm that used to sit beside it could never fire (the dispatch passes
  ``require_local_connection=False``, which is the flag the raise is gated
  on), so a reader debugging a relay 503 had two candidate causes for one
  real one.
* **D1** — ``/available-mobile-devices`` is the name that says which registry
  the route reads (phones, in Redis — *not* runners), with the historical
  ``/available-devices`` kept as an alias.
"""

from __future__ import annotations

import ast
import asyncio
import inspect
import json
import textwrap
import time
from types import SimpleNamespace

import httpx
import pytest
from starlette.datastructures import Headers

from app.api.v1.endpoints import device_bridge_ws
from app.services import runner_relay

USER_ID = "33333333-3333-3333-3333-333333333333"
# The co-located arm (no ``X-Qontinui-Device-Id``) is for platform admins
# only: ``runner_proxy`` refuses anyone else before the hop these tests
# exercise. That refusal is pinned in
# ``test_device_bridge_runner_proxy_co_located_admin_gate.py``.
ADMIN = SimpleNamespace(id=USER_ID, is_superuser=True)

# Sleep the fake runner performs per request. Small enough to keep the suite
# fast, large enough that a serialized (blocking) implementation is
# unambiguously separable from a concurrent one: serial is >= 2 * SLEEP_S.
SLEEP_S = 0.6


class _FakeURL:
    def __init__(self, query: str = "") -> None:
        self.query = query


class _FakeRequest:
    def __init__(self, *, headers: dict[str, str] | Headers | None = None) -> None:
        self.method = "GET"
        # A dict for the common case; a real Starlette ``Headers`` when a test
        # needs a REPEATED name, which a dict cannot carry.
        self.headers = headers or {}
        self.cookies: dict[str, str] = {}
        self.url = _FakeURL()

    async def body(self) -> bytes:
        return b""


# ---------------------------------------------------------------------------
# W1 — the co-located proxy hop must yield to the event loop
# ---------------------------------------------------------------------------


def test_runner_proxy_does_not_use_blocking_urlopen() -> None:
    """The handler must contain no synchronous urllib call.

    Source-level pin so the blocking call cannot be reintroduced quietly:
    the behavioural test below would still pass if someone wrapped
    ``urlopen`` in a thread, but reintroducing the bare call is the actual
    regression this guards.
    """
    source = inspect.getsource(device_bridge_ws.runner_proxy)
    # Strip comment lines: the handler legitimately explains in prose WHY the
    # old call is gone, and that explanation must not trip its own guard.
    code = "\n".join(
        line for line in source.splitlines() if not line.lstrip().startswith("#")
    )

    assert "urlopen" not in code, (
        "runner_proxy must not call urllib.request.urlopen — it is a "
        "synchronous call on the event loop and stalls every other request "
        "served by this worker for the duration of the timeout."
    )
    assert "httpx.AsyncClient" in code, (
        "runner_proxy's co-located hop must go through httpx.AsyncClient."
    )


@pytest.mark.asyncio
async def test_runner_proxy_concurrent_calls_do_not_serialize(monkeypatch):
    """Two concurrent proxy calls to a slow runner finish in ~T, not ~2T.

    This is the plan's stated verification for W1, scaled down from its 5s
    stub. With the old blocking ``urlopen`` the two calls run back to back;
    with ``httpx.AsyncClient`` they overlap.
    """

    async def _fake_active_port(*, bearer, user_id):
        return 9876

    monkeypatch.setattr(
        device_bridge_ws.coord_device,
        "get_active_routing_port",
        _fake_active_port,
        raising=True,
    )

    in_flight = 0
    max_in_flight = 0

    class _SlowResponse:
        status_code = 200
        content = b"ok"
        # A real ``httpx.Headers``, not a dict: the handler reads
        # ``multi_items()``, which only the real type provides.
        headers = httpx.Headers()

    class _SlowAsyncClient:
        def __init__(self, *a, **kw) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def request(self, method, url, **kw):
            nonlocal in_flight, max_in_flight
            in_flight += 1
            max_in_flight = max(max_in_flight, in_flight)
            try:
                await asyncio.sleep(SLEEP_S)
            finally:
                in_flight -= 1
            return _SlowResponse()

    monkeypatch.setattr(
        device_bridge_ws.httpx, "AsyncClient", _SlowAsyncClient, raising=True
    )

    user = ADMIN

    started = time.monotonic()
    responses = await asyncio.gather(
        device_bridge_ws.runner_proxy(_FakeRequest(), "status", user=user),
        device_bridge_ws.runner_proxy(_FakeRequest(), "status", user=user),
    )
    elapsed = time.monotonic() - started

    assert [r.status_code for r in responses] == [200, 200]
    # Both hops were open at the same moment — the direct statement of
    # "the handler yielded control".
    assert max_in_flight == 2, (
        f"the two proxy hops never overlapped (max_in_flight="
        f"{max_in_flight}); the handler is still serializing."
    )
    # And the wall clock agrees: ~T, not ~2T. The bound is generous so a
    # loaded CI box cannot flake it, while a serialized run (>= 2*SLEEP_S)
    # still fails.
    assert elapsed < SLEEP_S * 1.8, (
        f"two concurrent proxy calls took {elapsed:.2f}s for a "
        f"{SLEEP_S}s stub — expected ~{SLEEP_S}s, got a serialized ~2T."
    )


@pytest.mark.asyncio
async def test_runner_proxy_transport_failure_maps_to_502(monkeypatch):
    """A transport fault still maps to 502 with the port named.

    The old arm was ``except urllib.error.URLError``; the httpx equivalent is
    ``httpx.HTTPError``. Same status, same message.
    """

    async def _fake_active_port(*, bearer, user_id):
        return 9880

    monkeypatch.setattr(
        device_bridge_ws.coord_device,
        "get_active_routing_port",
        _fake_active_port,
        raising=True,
    )

    class _FailingAsyncClient:
        def __init__(self, *a, **kw) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def request(self, method, url, **kw):
            raise device_bridge_ws.httpx.ConnectError("connection refused")

    monkeypatch.setattr(
        device_bridge_ws.httpx, "AsyncClient", _FailingAsyncClient, raising=True
    )

    resp = await device_bridge_ws.runner_proxy(_FakeRequest(), "status", user=ADMIN)

    assert resp.status_code == 502
    assert b"9880" in resp.body


@pytest.mark.asyncio
async def test_runner_proxy_passes_runner_error_status_through(monkeypatch):
    """A non-2xx from the runner is relayed verbatim, not turned into a 502.

    ``urllib`` raised ``HTTPError`` for these and a dedicated arm re-emitted
    the status + body; httpx returns them as ordinary responses, so the
    pass-through must still hold.
    """

    async def _fake_active_port(*, bearer, user_id):
        return 9876

    monkeypatch.setattr(
        device_bridge_ws.coord_device,
        "get_active_routing_port",
        _fake_active_port,
        raising=True,
    )

    class _NotFoundResponse:
        status_code = 404
        content = b'{"detail":"nope"}'
        headers = httpx.Headers({"content-type": "application/json"})

    class _NotFoundClient:
        def __init__(self, *a, **kw) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def request(self, method, url, **kw):
            return _NotFoundResponse()

    monkeypatch.setattr(
        device_bridge_ws.httpx, "AsyncClient", _NotFoundClient, raising=True
    )

    resp = await device_bridge_ws.runner_proxy(_FakeRequest(), "status", user=ADMIN)

    assert resp.status_code == 404
    assert resp.body == b'{"detail":"nope"}'


@pytest.mark.asyncio
async def test_runner_proxy_strips_content_encoding(monkeypatch):
    """``content-encoding`` never survives the co-located hop.

    httpx transparently decodes the body, so echoing the runner's
    ``content-encoding: gzip`` beside already-decoded bytes would hand the
    caller an undecodable response. ``urllib`` did not decode, so this guard
    is specific to the httpx migration.
    """

    async def _fake_active_port(*, bearer, user_id):
        return 9876

    monkeypatch.setattr(
        device_bridge_ws.coord_device,
        "get_active_routing_port",
        _fake_active_port,
        raising=True,
    )

    class _GzipResponse:
        status_code = 200
        content = b"plain-decoded-body"
        headers = httpx.Headers(
            {
                "content-type": "text/plain",
                "content-encoding": "gzip",
                "transfer-encoding": "chunked",
            }
        )

    class _GzipClient:
        def __init__(self, *a, **kw) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def request(self, method, url, **kw):
            return _GzipResponse()

    monkeypatch.setattr(
        device_bridge_ws.httpx, "AsyncClient", _GzipClient, raising=True
    )

    resp = await device_bridge_ws.runner_proxy(_FakeRequest(), "status", user=ADMIN)

    assert resp.status_code == 200
    assert "content-encoding" not in {k.lower() for k in resp.headers}
    assert "transfer-encoding" not in {k.lower() for k in resp.headers}
    assert resp.headers["content-type"] == "text/plain"


# ---------------------------------------------------------------------------
# W3 — exactly one 503 emitter on the relay path
# ---------------------------------------------------------------------------


def _emits_status(node: ast.AST, code: int) -> bool:
    """True when ``node`` holds a call carrying ``status_code=<code>``."""
    return any(
        isinstance(k, ast.keyword)
        and k.arg == "status_code"
        and isinstance(k.value, ast.Constant)
        and k.value.value == code
        for sub in ast.walk(node)
        if isinstance(sub, ast.Call)
        for k in sub.keywords
    )


def _innermost_guard(tree: ast.AST, emitter: ast.AST) -> str:
    """The test of the innermost ``If`` holding ``emitter`` in its TRUE branch.

    ``orelse`` is deliberately not searched: an emitter in the negation of the
    guard is the defect, not a pass.
    """
    governing = [
        node
        for node in ast.walk(tree)
        if isinstance(node, ast.If)
        and any(emitter in ast.walk(stmt) for stmt in node.body)
    ]
    assert governing, "the emitter is not inside the true branch of any conditional"
    innermost = max(governing, key=lambda n: n.test.col_offset)
    return ast.unparse(innermost.test)


def test_relay_has_exactly_one_503_emitter() -> None:
    """The relay path emits 503 from one place only, for one cause.

    The second emitter was ``except RunnerNotConnectedError``, which could
    not fire: ``dispatch_and_wait`` is called with
    ``require_local_connection=False`` and
    ``app/services/runner/command_relay.py`` raises that error only under
    ``if require_local_connection and ...``. Deleted rather than commented,
    so the ambiguity is gone rather than annotated.

    The relay now lives in ``app/services/runner_relay.py`` (plan
    ``2026-11-08-save-per-tab-runner-session-lists-on-sessions-page-kept-14-days``,
    Phase 2), so the invariant spans that module and the route: ``relay_http``
    returns ``NotConnected`` from one place, the module renders a 503 from one
    place, and ``_runner_proxy_relay`` hard-codes no 503 of its own.
    """
    relay_source = inspect.getsource(runner_relay.relay_http)

    assert relay_source.count("NotConnected(") == 1, (
        "the relay must have exactly one not-connected outcome — the "
        "ws_session_id IS NULL branch."
    )
    assert "except RunnerNotConnectedError" not in relay_source, (
        "the RunnerNotConnectedError arm is unreachable "
        "(require_local_connection=False) and must stay deleted."
    )
    assert "require_local_connection=False" in relay_source

    assert inspect.getsource(runner_relay).count("status_code=503") == 1, (
        "the relay module must render a 503 from exactly one place."
    )
    # The route itself sets no 503 anywhere: not in a returned response, and
    # not in a raised one (``raise HTTPException(status_code=503)``) either.
    route_source = textwrap.dedent(
        inspect.getsource(device_bridge_ws._runner_proxy_relay)
    )
    assert "status_code=503" not in route_source, (
        "the route must not emit a 503 of its own; the relay's outcome decides."
    )
    assert not _emits_status(ast.parse(route_source), 503)


def test_relay_503_is_the_ws_session_id_branch() -> None:
    """The one 503 is guarded by the ``ws_session_id`` read, not anything else.

    Read the AST rather than the text. Two earlier spellings of this check
    were both too weak, and each failed the same way — by approximating
    "governs" with something cheaper:

    * a fixed line-distance lookback, which broke the moment the branch grew
      a body (the W-A structured log, the W-B clock decoration);
    * "the nearest preceding ``if``", which broke on the first conditional
      *inside* the branch (``if liveness.known:``) — a line that precedes
      the emitter without governing it. Indentation fixes that one, but still
      cannot see ``else:``/``try:``/``for``, so moving the emitter into the
      ``else:`` of this very guard — its exact negation, the inversion this
      test exists to catch — would have PASSED.

    The AST knows the difference between a node's ``body`` and its
    ``orelse``, so ask it. Since the relay moved into
    ``app/services/runner_relay.py`` the chain has two links, and each is
    asked the same way: ``relay_http`` returns ``NotConnected`` only from the
    true branch of the ``ws_session_id`` test, and the module's one 503 is
    rendered only from the true branch of the ``NotConnected`` test.
    """
    relay_tree = ast.parse(textwrap.dedent(inspect.getsource(runner_relay.relay_http)))
    not_connected = [
        n
        for n in ast.walk(relay_tree)
        if isinstance(n, ast.Return)
        and isinstance(n.value, ast.Call)
        and isinstance(n.value.func, ast.Name)
        and n.value.func.id == "NotConnected"
    ]
    assert len(not_connected) == 1, (
        "the relay must have exactly ONE not-connected outcome; "
        f"found {len(not_connected)}"
    )
    guard = _innermost_guard(relay_tree, not_connected[0])
    assert guard == "row.get('ws_session_id') is None", (
        "the relay's only not-connected outcome must be the ws_session_id IS "
        f"NULL branch; the innermost conditional containing it was: {guard}"
    )

    module_tree = ast.parse(inspect.getsource(runner_relay))
    emitters = [
        n
        for n in ast.walk(module_tree)
        if isinstance(n, ast.Return) and _emits_status(n, 503)
    ]
    assert len(emitters) == 1, (
        f"the relay must have exactly ONE 503 emitter; found {len(emitters)}"
    )
    guard = _innermost_guard(module_tree, emitters[0])
    assert guard == "isinstance(outcome, NotConnected)", (
        "the relay's only 503 must render the not-connected outcome; "
        f"the innermost conditional containing it was: {guard}"
    )


@pytest.mark.asyncio
async def test_relay_returns_503_when_ws_session_id_is_null(monkeypatch):
    """A device row with a NULL ``ws_session_id`` yields the relay's 503."""

    async def _fake_routing(device_uuid, *, bearer, user_id):
        return {"device_id": str(device_uuid), "ws_session_id": None}

    monkeypatch.setattr(
        device_bridge_ws.coord_device,
        "get_device_routing",
        _fake_routing,
        raising=True,
    )

    # The 503 branch decorates its body with ``last_seen_at`` from the
    # full-row coord read (W-B), which the relay service makes with the
    # caller's bearer. Stub it so this test attempts no network.
    async def _fake_owned(device_id_, *, bearer, user_id):
        return {"device_id": str(device_id_), "last_seen_at": "2026-08-27T09:15:00Z"}

    monkeypatch.setattr(
        device_bridge_ws.coord_device,
        "get_owned_device_with_bearer",
        _fake_owned,
        raising=True,
    )

    device_id = "c79a07d5-7e40-49b4-87fa-554c749f9644"
    resp = await device_bridge_ws._runner_proxy_relay(
        _FakeRequest(headers={"X-Qontinui-Device-Id": device_id}),
        "analytics/account-usage",
        USER_ID,
        device_id,
    )

    assert resp.status_code == 503
    assert b"runner not connected" in resp.body
    # W-B: additive diagnosis fields ride alongside the unchanged ``detail``.
    assert device_id.encode() in resp.body
    assert b"2026-08-27T09:15:00Z" in resp.body


@pytest.mark.asyncio
async def test_relay_returns_404_when_device_not_owned(monkeypatch):
    """An unknown / unowned device is a 404, distinct from the 503.

    Pinned alongside the 503 because the two are the pair a mobile client has
    to tell apart: 404 = wrong device id, 503 = right device, no cloud session.
    """

    async def _fake_routing(device_uuid, *, bearer, user_id):
        return None

    monkeypatch.setattr(
        device_bridge_ws.coord_device,
        "get_device_routing",
        _fake_routing,
        raising=True,
    )

    device_id = "c79a07d5-7e40-49b4-87fa-554c749f9644"
    resp = await device_bridge_ws._runner_proxy_relay(
        _FakeRequest(headers={"X-Qontinui-Device-Id": device_id}),
        "analytics/account-usage",
        USER_ID,
        device_id,
    )

    assert resp.status_code == 404


# ---------------------------------------------------------------------------
# D1 — the route name says which registry it reads, old path kept as alias
# ---------------------------------------------------------------------------


def test_available_mobile_devices_route_and_alias_are_registered() -> None:
    """Both paths resolve to the same handler; the old one is deprecated."""
    paths = {
        route.path: route
        for route in device_bridge_ws.router.routes
        if getattr(route, "path", None)
        in ("/available-devices", "/available-mobile-devices")
    }

    assert "/available-mobile-devices" in paths, (
        "the phone list must be reachable under the name that says it lists "
        "phones, not runners."
    )
    assert "/available-devices" in paths, (
        "the historical path must remain as an alias — renaming without one "
        "breaks existing clients."
    )
    assert (
        paths["/available-devices"].endpoint
        is paths["/available-mobile-devices"].endpoint
    )
    assert paths["/available-devices"].deprecated is True


def test_module_docstring_names_both_mechanisms() -> None:
    """The module header must not assert this file is one system.

    It described only the phone bridge, never mentioning the runner-proxy
    relay, ``coord.devices.ws_session_id`` or ``devices_ws.py`` — which is
    how the two got conflated in the first place.
    """
    doc = device_bridge_ws.__doc__ or ""

    assert "ws_session_id" in doc
    assert "devices_ws.py" in doc
    assert "runner-proxy" in doc.lower()
    assert "Redis" in doc


# ---------------------------------------------------------------------------
# W1 residue — two things the urllib -> httpx swap left half-done
# ---------------------------------------------------------------------------


def test_httpx_merges_its_own_accept_encoding_default() -> None:
    """The premise of the next test, pinned against the real httpx.

    Dropping ``accept-encoding`` from the forwarded header dict does NOT make
    the request go out without one: httpx merges its client defaults into
    whatever ``headers=`` it is handed. If a future httpx stops doing that,
    this fails and the ``identity`` override below becomes redundant rather
    than load-bearing — which is worth being told about explicitly.
    """
    built = httpx.Client().build_request(
        "GET", "http://127.0.0.1:9876/x", headers={"x-test": "1"}
    )

    assert built.headers["accept-encoding"] == "gzip, deflate", (
        "httpx no longer merges a default accept-encoding; re-read "
        "_LOCAL_PROXY_EXCLUDED_REQUEST_HEADERS's comment."
    )

    # And the other half the handler relies on, for the PAIR-SEQUENCE form it
    # now sends: an explicit pair overrides the merged default rather than
    # sitting beside it, and repeated names survive the merge. The handler's
    # own tests stub the client, so this is the only place the real merge
    # runs.
    as_pairs = httpx.Client().build_request(
        "GET",
        "http://127.0.0.1:9876/x",
        headers=[("x-repeat", "a"), ("x-repeat", "b"), ("accept-encoding", "identity")],
    )
    assert as_pairs.headers.get_list("accept-encoding") == ["identity"], (
        "httpx's merge no longer lets an explicit pair replace its default; the "
        "forced identity pair would then ride BESIDE gzip, deflate."
    )
    assert as_pairs.headers.get_list("x-repeat") == ["a", "b"]


@pytest.mark.asyncio
async def test_runner_proxy_negotiates_identity_encoding(monkeypatch):
    """The loopback hop actually ASKS for an uncompressed body.

    ``accept-encoding`` is in the excluded-request set, and the comment there
    used to claim that alone made the runner reply uncompressed. It does not —
    httpx merges its own ``gzip, deflate`` default back in (pinned above), so
    the runner was still being invited to compress a loopback response that
    httpx would then spend CPU decoding. The handler now SETS ``identity``.
    """

    async def _fake_active_port(*, bearer, user_id):
        return 9876

    monkeypatch.setattr(
        device_bridge_ws.coord_device,
        "get_active_routing_port",
        _fake_active_port,
        raising=True,
    )

    seen: dict[str, str] = {}

    class _EchoResponse:
        status_code = 200
        content = b"ok"
        headers = httpx.Headers()

    class _CapturingClient:
        def __init__(self, *a, **kw) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def request(self, method, url, **kw):
            # ``httpx.Headers`` accepts whatever shape the handler hands
            # ``headers=`` — a dict or a pair sequence — the way httpx does.
            seen.update(
                {k.lower(): v for k, v in httpx.Headers(kw.get("headers")).items()}
            )
            return _EchoResponse()

    monkeypatch.setattr(
        device_bridge_ws.httpx, "AsyncClient", _CapturingClient, raising=True
    )

    await device_bridge_ws.runner_proxy(
        _FakeRequest(headers={"Accept-Encoding": "gzip, br"}),
        "status",
        user=ADMIN,
    )

    assert seen.get("accept-encoding") == "identity", (
        "the caller's accept-encoding must be replaced with identity, not "
        f"merely dropped — sent: {seen.get('accept-encoding')!r}"
    )


@pytest.mark.asyncio
async def test_runner_proxy_preserves_repeated_set_cookie(monkeypatch):
    """Two ``Set-Cookie`` headers survive as two headers.

    ``httpx.Headers.items()`` emits each name once, joining repeats with
    ", ". That is lossless for RFC 7230 comma-list headers but NOT for
    ``Set-Cookie``, whose value may itself contain a comma
    (``Expires=Wed, 09 Jun 2027 ...``). Collapsed, the two cookies below reach
    the caller as one unparseable header and at least one cookie is silently
    lost — so the handler must build the response from ``raw_headers``.
    """

    async def _fake_active_port(*, bearer, user_id):
        return 9876

    monkeypatch.setattr(
        device_bridge_ws.coord_device,
        "get_active_routing_port",
        _fake_active_port,
        raising=True,
    )

    class _CookieResponse:
        status_code = 200
        content = b"ok"
        headers = httpx.Headers(
            [
                (b"set-cookie", b"a=1; Expires=Wed, 09 Jun 2027 10:18:14 GMT"),
                (b"set-cookie", b"b=2; Path=/"),
                (b"content-type", b"text/plain"),
                (b"content-length", b"999"),
            ]
        )

    class _CookieClient:
        def __init__(self, *a, **kw) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def request(self, method, url, **kw):
            return _CookieResponse()

    monkeypatch.setattr(
        device_bridge_ws.httpx, "AsyncClient", _CookieClient, raising=True
    )

    resp = await device_bridge_ws.runner_proxy(_FakeRequest(), "status", user=ADMIN)

    cookies = [
        v.decode("latin-1")
        for k, v in resp.raw_headers
        if k.decode("latin-1").lower() == "set-cookie"
    ]

    assert cookies == [
        "a=1; Expires=Wed, 09 Jun 2027 10:18:14 GMT",
        "b=2; Path=/",
    ], f"repeated Set-Cookie was collapsed: {cookies!r}"

    assert resp.status_code == 200
    assert resp.headers["content-type"] == "text/plain"
    # The runner's own content-length described the pre-decode body; Starlette
    # recomputes it from the bytes actually being sent.
    assert resp.headers["content-length"] == str(len(b"ok"))


@pytest.mark.asyncio
async def test_runner_proxy_forwards_repeated_request_headers(monkeypatch):
    """Two request headers of one name reach the runner as two.

    The request-side twin of the ``Set-Cookie`` case above. Starlette's
    ``Headers.items()`` yields every raw pair, repeats included; the handler
    used to pour them into a dict, which keeps only the LAST value of a
    repeated name. httpx accepts a pair sequence and sends each pair, so the
    lossless form is available for free — the same point the response side
    made with ``multi_items()``.
    """

    async def _fake_active_port(*, bearer, user_id):
        return 9876

    monkeypatch.setattr(
        device_bridge_ws.coord_device,
        "get_active_routing_port",
        _fake_active_port,
        raising=True,
    )

    sent: list[tuple[str, str]] = []

    class _EchoResponse:
        status_code = 200
        content = b"ok"
        headers = httpx.Headers()

    class _CapturingClient:
        def __init__(self, *a, **kw) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def request(self, method, url, **kw):
            sent.extend(
                (k.lower(), v)
                for k, v in httpx.Headers(kw.get("headers")).multi_items()
            )
            return _EchoResponse()

    monkeypatch.setattr(
        device_bridge_ws.httpx, "AsyncClient", _CapturingClient, raising=True
    )

    await device_bridge_ws.runner_proxy(
        _FakeRequest(
            headers=Headers(
                raw=[
                    (b"x-repeat", b"first"),
                    (b"x-repeat", b"second"),
                    (b"x-once", b"1"),
                ]
            )
        ),
        "status",
        user=ADMIN,
    )

    repeated = [v for k, v in sent if k == "x-repeat"]
    assert repeated == ["first", "second"], (
        f"a repeated request header was collapsed on the way to the runner: {repeated!r}"
    )
    assert [v for k, v in sent if k == "x-once"] == ["1"]
    # The forced identity negotiation still rides along with the pair list.
    assert [v for k, v in sent if k == "accept-encoding"] == ["identity"]


# ---------------------------------------------------------------------------
# The co-located hop says who answered, and whether the runner was reached
# ---------------------------------------------------------------------------


async def _co_located(
    monkeypatch, *, answer, port: int = 9876, path: str = "status", method: str = "GET"
):
    """One co-located hop whose client returns, or raises, ``answer``."""

    async def _active_port(*, bearer, user_id):
        return port

    class _Client:
        def __init__(self, *a, **kw) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def request(self, method, url, **kw):
            if isinstance(answer, Exception):
                raise answer
            return answer

    monkeypatch.setattr(
        device_bridge_ws.coord_device, "get_active_routing_port", _active_port
    )
    monkeypatch.setattr(device_bridge_ws.httpx, "AsyncClient", _Client)
    request = _FakeRequest()
    request.method = method
    request.state = SimpleNamespace(request_id="req-http")
    return await device_bridge_ws.runner_proxy(request, path, user=ADMIN)


def _origins(response) -> list[bytes]:
    return [
        value
        for name, value in response.raw_headers
        if name.lower() == b"x-qontinui-refusal-origin"
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "expected"), [(200, []), (404, [b"runner"]), (500, [b"runner"])]
)
async def test_co_located_hop_says_the_runner_answered_an_error(
    monkeypatch, status, expected
):
    """The proxy sets the origin, and drops the one the runner sent."""
    answer = httpx.Response(
        status, content=b"theirs", headers={"X-Qontinui-Refusal-Origin": "web"}
    )
    resp = await _co_located(monkeypatch, answer=answer)
    assert resp.status_code == status
    assert resp.body == b"theirs"
    assert _origins(resp) == expected


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("kwargs", "status", "detail", "code", "action", "discriminator", "reached"),
    [
        (
            {"answer": httpx.ConnectError("refused")},
            502,
            "Runner not reachable at port 9876",
            "upstream_unavailable",
            "retry_later",
            "co_located_runner_unreachable",
            "no",
        ),
        (
            {"answer": httpx.ConnectTimeout("slow")},
            502,
            "Runner not reachable at port 9876",
            "upstream_unavailable",
            "retry_later",
            "co_located_runner_unreachable",
            "no",
        ),
        (
            {"answer": httpx.ReadTimeout("slow")},
            502,
            "Runner not reachable at port 9876",
            "upstream_unavailable",
            "retry_later",
            "co_located_runner_failed",
            "unknown",
        ),
        (
            {"answer": RuntimeError("odd")},
            502,
            "Proxy error: odd",
            "upstream_unavailable",
            "retry_later",
            "co_located_runner_failed",
            "unknown",
        ),
        (
            {"answer": RuntimeError("never sent"), "path": "a@b"},
            400,
            "Proxy path contains disallowed characters: 'a@b'",
            "invalid_request",
            "fix_request",
            "proxy_target_invalid",
            "no",
        ),
    ],
    ids=["refused", "connect-timeout", "read-timeout", "unexpected", "path"],
)
async def test_co_located_hops_own_answers_are_typed(
    monkeypatch, kwargs, status, detail, code, action, discriminator, reached
):
    resp = await _co_located(monkeypatch, **kwargs)
    assert resp.status_code == status
    body = json.loads(bytes(resp.body))
    assert body["detail"] == detail
    assert body["request_id"] == "req-http"
    assert body["reached_runner"] == reached
    assert body["refusal"]["code"] == code
    assert body["refusal"]["next_action"] == {"kind": action}
    assert body["refusal"]["discriminator"] == discriminator
    assert _origins(resp) == [b"web"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("answer", "expected"),
    [
        (httpx.ConnectError("refused"), {"kind": "retry_later"}),
        (
            httpx.ReadTimeout("slow"),
            {"kind": "retry_later", "target": "whether the change was applied"},
        ),
    ],
    ids=["refused", "read-timeout"],
)
async def test_co_located_write_that_may_have_arrived_says_what_to_check_first(
    monkeypatch, answer, expected
):
    resp = await _co_located(monkeypatch, answer=answer, method="POST")
    assert json.loads(bytes(resp.body))["refusal"]["next_action"] == expected
