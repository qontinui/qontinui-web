"""Stale-while-revalidate tests for the admin dev-overview proxy.

Plan ``2026-06-29-coord-dashboard-deploy-resilience`` Phase 1: a coord ECS
rolling deploy causes a seconds-long leader failover during which a coord
read can time out. Because the gate/rollout reads are NOT leader-gated (any
caught-up replica serves them from Postgres), the data we just showed is
still valid — so on a coord-down error the proxy serves the last-known-good
envelope annotated ``coord_reconnecting`` instead of blanking the page with a
hard "unavailable" banner. The hard banner is reserved for a true cold start
(no last-known-good yet).

Mirrors the testing pattern in ``test_operations_gates_proxy.py``: a minimal
FastAPI app mounting the admin-dev router, with the member-auth gate
(``get_current_active_user_async`` — any authenticated tenant member) and the
best-effort bearer dependency overridden, and ``_proxy_coord_get`` patched so
no live coord is needed.
"""

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient


def _build_test_app() -> FastAPI:
    """Minimal app mounting the admin-dev router with auth deps overridden."""
    from app.api.deps import get_current_active_user_async
    from app.api.v1.endpoints.admin_dev import _capture_bearer_best_effort
    from app.api.v1.endpoints.admin_dev import router as admin_dev_router

    app = FastAPI()
    mock_user = MagicMock()
    mock_user.id = uuid4()
    mock_user.is_active = True
    app.dependency_overrides[get_current_active_user_async] = lambda: mock_user
    # Pin the resolved effective tenant to a stable key so a single cache
    # key is exercised across calls. (``None`` — identity unknown — now
    # BYPASSES the shared cache entirely, so SWR must be tested under a
    # validated tenant key; see test_identity_unknown_never_caches.)
    app.dependency_overrides[_capture_bearer_best_effort] = lambda: (
        "11111111-1111-1111-1111-111111111111"
    )
    app.include_router(admin_dev_router, prefix="/api/v1")
    return app


def _build_identity_unknown_app() -> FastAPI:
    """Same app but with identity resolution failed (tenant key ``None``)."""
    from app.api.deps import get_current_active_user_async
    from app.api.v1.endpoints.admin_dev import _capture_bearer_best_effort
    from app.api.v1.endpoints.admin_dev import router as admin_dev_router

    app = FastAPI()
    mock_user = MagicMock()
    mock_user.id = uuid4()
    mock_user.is_active = True
    app.dependency_overrides[get_current_active_user_async] = lambda: mock_user
    app.dependency_overrides[_capture_bearer_best_effort] = lambda: None
    app.include_router(admin_dev_router, prefix="/api/v1")
    return app


def _good_envelope() -> dict:
    """A successful coord dev-overview envelope (one gate, non-empty)."""
    return {
        "generated_at": "2026-06-29T12:00:00+00:00",
        "gates": [{"gate_id": "g1", "title": "demo gate"}],
        "counts": {
            "total": 1,
            "open": 1,
            "cleared": 0,
            "cleared_today": 0,
            "failed": 0,
            "stale": 0,
            "muted": 0,
            "snoozed": 0,
            "archived": 0,
            "would_reap": 0,
        },
        "rollouts": {
            "auto_merge": {"enabled": [], "disabled": []},
            "features": [],
        },
    }


@pytest.fixture(autouse=True)
def _clear_caches():
    """Reset the module-level caches so tests don't contaminate each other."""
    from app.api.v1.endpoints import admin_dev

    admin_dev._overview_cache.clear()
    admin_dev._last_good_cache.clear()
    # Absent from a module predating the re-read tier (the arming revert).
    getattr(admin_dev, "_reread_keys", set()).clear()
    yield
    admin_dev._overview_cache.clear()
    admin_dev._last_good_cache.clear()
    getattr(admin_dev, "_reread_keys", set()).clear()


def test_coord_down_serves_last_known_good_as_reconnecting():
    """After a successful read, a coord-down read serves stale data + markers."""
    client = TestClient(_build_test_app())
    good = _good_envelope()

    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(return_value=good),
    ):
        r1 = client.get("/api/v1/admin-dev/overview")
    assert r1.status_code == 200
    assert "coord_error" not in r1.json()
    assert "coord_reconnecting" not in r1.json()

    # Now coord is down. refresh=1 bypasses the fresh cache so the proxy is
    # actually called (and raises), exercising the last-known-good path.
    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(side_effect=HTTPException(504, "timeout waiting for coord")),
    ):
        r2 = client.get("/api/v1/admin-dev/overview?refresh=1")

    assert r2.status_code == 200
    body = r2.json()
    # Last-known-good data is carried through, NOT an empty envelope.
    assert body["gates"] == good["gates"]
    assert body["counts"]["total"] == 1
    # Staleness markers are set so the page shows the subtle reconnecting hint.
    assert body["coord_reconnecting"] is True
    assert body["coord_error"] == "timeout waiting for coord"
    assert body["last_good_generated_at"] == good["generated_at"]
    assert "stale_since" in body


def test_cold_start_coord_down_returns_hard_unavailable_envelope():
    """With no last-known-good, a coord-down read returns the empty banner shape."""
    client = TestClient(_build_test_app())

    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(side_effect=HTTPException(504, "timeout waiting for coord")),
    ):
        r = client.get("/api/v1/admin-dev/overview?refresh=1")

    assert r.status_code == 200
    body = r.json()
    # Hard "unavailable" path: empty gates, coord_error set, NOT reconnecting.
    assert body["gates"] == []
    assert body["coord_error"] == "timeout waiting for coord"
    assert "coord_reconnecting" not in body


def test_successful_read_does_not_set_reconnecting_markers():
    """A healthy fetch never carries staleness markers."""
    client = TestClient(_build_test_app())
    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(return_value=_good_envelope()),
    ):
        r = client.get("/api/v1/admin-dev/overview")
    body = r.json()
    assert "coord_reconnecting" not in body
    assert "stale_since" not in body
    assert "coord_error" not in body


def test_identity_unknown_never_caches():
    """Tenant key ``None`` (identity resolution failed) must bypass the shared
    cache entirely — no read, no write, no last-known-good. A raw or unknown
    key sharing cache entries across operators is the cross-tenant cache
    poisoning this closes."""
    from app.api.v1.endpoints import admin_dev

    client = TestClient(_build_identity_unknown_app())

    # A successful read must NOT populate the shared caches.
    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(return_value=_good_envelope()),
    ):
        r1 = client.get("/api/v1/admin-dev/overview")
    assert r1.status_code == 200
    assert admin_dev._overview_cache == {}
    assert admin_dev._last_good_cache == {}

    # A coord-down read must not serve anyone's last-known-good either —
    # it degrades straight to the hard "unavailable" envelope.
    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(side_effect=HTTPException(504, "timeout waiting for coord")),
    ):
        r2 = client.get("/api/v1/admin-dev/overview")
    body = r2.json()
    assert body["gates"] == []
    assert body["coord_error"] == "timeout waiting for coord"
    assert "coord_reconnecting" not in body


# ---- Paging and filter params (plan 2026-12-02-coord-gates-page-cannot-reach-
# gates-older-than-its-newest-200, Phase 2 item 1) ------------------------------
#
# The page used to load only the newest 200 gates, and its search and filters
# ran over those rows alone. The proxy now forwards coord's paging cursor, the
# by-id read and the server-side filters. Each test names the mutation that
# turns it red.

# One value per new param, spelled as the browser sends it, and the value the
# proxy must put on coord's query string.
_NEW_PARAMS: list[tuple[str, str, object]] = [
    ("cursor", "c1.abc", "c1.abc"),
    ("gate_id", "14b35d13", "14b35d13"),
    ("q", "pr merged", "pr merged"),
    ("audience", "operator", "operator"),
    ("predicate_kind", "operator_approval", "operator_approval"),
    ("muted", "false", "false"),
]


def _forwarded_params(query: str) -> dict[str, Any]:
    """GET the overview with ``query`` and return the params sent to coord."""
    client = TestClient(_build_test_app())
    mock = AsyncMock(return_value=_good_envelope())
    with patch("app.api.v1.endpoints.admin_dev._proxy_coord_get", new=mock):
        r = client.get(f"/api/v1/admin-dev/overview?{query}")
    assert r.status_code == 200, r.text
    assert mock.await_count == 1
    params: dict[str, Any] = mock.call_args.kwargs["params"]
    return params


@pytest.mark.parametrize(("name", "sent", "forwarded"), _NEW_PARAMS)
def test_each_new_param_is_forwarded_when_set(name, sent, forwarded):
    """Break: drop ``predicate_kind`` (or any other) from the allow-list."""
    params = _forwarded_params(f"verdict=open&{name}={sent}")
    assert params[name] == forwarded
    assert params["verdict"] == "open"
    assert params["limit"] == 200


def test_unset_new_params_are_not_forwarded():
    """An old caller's request reaches coord exactly as before."""
    params = _forwarded_params("verdict=open")
    assert params == {"limit": 200, "verdict": "open"}


def test_muted_true_is_forwarded_as_true():
    assert _forwarded_params("muted=true")["muted"] == "true"


@pytest.mark.parametrize(("name", "sent", "_forwarded"), _NEW_PARAMS)
def test_views_differing_in_one_new_param_never_share_a_cache_entry(
    name, sent, _forwarded
):
    """Break: leave ``cursor`` (or any other new param) out of ``_CacheKey``.

    The first call caches the unfiltered page; the second differs only in one
    new param and must reach coord again rather than be served that page.
    """
    client = TestClient(_build_test_app())
    mock = AsyncMock(return_value=_good_envelope())
    with patch("app.api.v1.endpoints.admin_dev._proxy_coord_get", new=mock):
        client.get("/api/v1/admin-dev/overview?verdict=open")
        client.get(f"/api/v1/admin-dev/overview?verdict=open&{name}={sent}")
        # The same filtered view again IS served from its own cache entry.
        client.get(f"/api/v1/admin-dev/overview?verdict=open&{name}={sent}")
    assert mock.await_count == 2


@pytest.mark.parametrize(
    "query",
    [
        "audience=foo",
        "q=" + "x" * 201,
        "cursor=" + "c" * 1025,
        "gate_id=xyz",
        "gate_id=abc",
        "predicate_kind=Not-A-Tag",
        "verdict=bogus",
    ],
)
def test_malformed_values_are_refused_with_422(query):
    """Break: drop a pattern or length bound from a new param."""
    client = TestClient(_build_test_app())
    mock = AsyncMock(return_value=_good_envelope())
    with patch("app.api.v1.endpoints.admin_dev._proxy_coord_get", new=mock):
        r = client.get(f"/api/v1/admin-dev/overview?{query}")
    assert r.status_code == 422
    assert mock.await_count == 0


@pytest.mark.parametrize("verdict", ["misconfigured", "withdrawn"])
def test_every_gate_verdict_is_accepted(verdict):
    """Break: restore the old ``^(open|cleared|failed)$`` pattern."""
    assert _forwarded_params(f"verdict={verdict}")["verdict"] == verdict


def test_last_good_is_served_only_for_the_same_filter_key():
    """Coord down: the operator view's last-good page is never served for the
    agent view, which gets the empty coord-down envelope instead.

    Break: build the last-good key without ``audience``.
    """
    client = TestClient(_build_test_app())
    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(return_value=_good_envelope()),
    ):
        ok = client.get("/api/v1/admin-dev/overview?verdict=open&audience=operator")
    assert ok.status_code == 200

    down = AsyncMock(side_effect=HTTPException(504, "timeout waiting for coord"))
    with patch("app.api.v1.endpoints.admin_dev._proxy_coord_get", new=down):
        same = client.get(
            "/api/v1/admin-dev/overview?verdict=open&audience=operator&refresh=1"
        )
        other = client.get(
            "/api/v1/admin-dev/overview?verdict=open&audience=agent&refresh=1"
        )
    assert same.json()["coord_reconnecting"] is True
    assert same.json()["gates"] == _good_envelope()["gates"]
    assert other.json()["gates"] == []
    assert other.json()["coord_error"] == "timeout waiting for coord"
    assert "coord_reconnecting" not in other.json()


def test_coord_400_cursor_malformed_reaches_the_client_as_a_400():
    """A refused cursor is the client's to recover from (reload page 1); it is
    never dressed up as the coord-down envelope.

    Break: add 400 to the coord-down statuses.
    """
    client = TestClient(_build_test_app())
    body = '{"error":"cursor_malformed","code":"cursor_malformed"}'
    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(side_effect=HTTPException(400, body)),
    ):
        r = client.get("/api/v1/admin-dev/overview?verdict=open&cursor=c1.stale")
    assert r.status_code == 400
    assert "cursor_malformed" in r.text
    assert "gates" not in r.json()


# ---- Bounded caches (review finding on the same plan) ------------------------
#
# ``q`` and ``cursor`` are in the cache key, so every search string and every
# "Load more" page is a distinct entry. Without a sweep and a cap both stores
# grow for the worker's life.


def test_cache_write_sweeps_expired_entries_from_both_stores(monkeypatch):
    """Break: drop the expired-entry sweep from ``_bound_store``."""
    from app.api.v1.endpoints import admin_dev

    clock = [1000.0]
    monkeypatch.setattr(admin_dev, "_monotonic", lambda: clock[0])
    client = TestClient(_build_test_app())
    mock = AsyncMock(return_value=_good_envelope())
    with patch("app.api.v1.endpoints.admin_dev._proxy_coord_get", new=mock):
        client.get("/api/v1/admin-dev/overview?verdict=open&q=first")
        # Past both TTLs: the first key is dead in both stores.
        clock[0] += admin_dev._LAST_GOOD_TTL_SECONDS + 1
        client.get("/api/v1/admin-dev/overview?verdict=open&q=second")
    assert len(admin_dev._overview_cache) == 1
    assert len(admin_dev._last_good_cache) == 1
    (key,) = admin_dev._last_good_cache
    assert "second" in key


def test_cache_stores_are_capped_and_keep_the_newest_entries(monkeypatch):
    """Break: drop the overflow eviction from ``_bound_store``."""
    from app.api.v1.endpoints import admin_dev

    monkeypatch.setattr(admin_dev, "_CACHE_MAX_ENTRIES", 3)
    clock = [1000.0]
    monkeypatch.setattr(admin_dev, "_monotonic", lambda: clock[0])
    client = TestClient(_build_test_app())
    mock = AsyncMock(return_value=_good_envelope())
    with patch("app.api.v1.endpoints.admin_dev._proxy_coord_get", new=mock):
        for i in range(5):
            clock[0] += 1
            client.get(f"/api/v1/admin-dev/overview?verdict=open&cursor=c{i}")
    for store in (admin_dev._overview_cache, admin_dev._last_good_cache):
        assert len(store) == 3
        cursors = sorted(str(k[5]) for k in store)
        assert cursors == ["c2", "c3", "c4"]


def test_cache_stores_are_bounded_by_rows_and_keep_the_newest_entries(monkeypatch):
    """Break: bound the stores by entry count only.

    One entry can hold a 500-row page, so a count cap alone lets each store
    hold 256 full envelopes per worker. The row cap evicts oldest writes
    until the summed rows fit, and always keeps the entry just written.
    """
    from app.api.v1.endpoints import admin_dev

    monkeypatch.setattr(admin_dev, "_CACHE_MAX_ROWS", 7)
    clock = [1000.0]
    monkeypatch.setattr(admin_dev, "_monotonic", lambda: clock[0])
    client = TestClient(_build_test_app())
    page = {**_good_envelope(), "gates": [{"gate_id": f"g{i}"} for i in range(3)]}
    mock = AsyncMock(return_value=page)
    with patch("app.api.v1.endpoints.admin_dev._proxy_coord_get", new=mock):
        for i in range(4):
            clock[0] += 1
            client.get(f"/api/v1/admin-dev/overview?verdict=open&cursor=c{i}")
    for store in (admin_dev._overview_cache, admin_dev._last_good_cache):
        # 3 rows each: two entries (6 rows) fit under 7, three do not.
        assert sorted(str(k[5]) for k in store) == ["c2", "c3"]

    # An envelope larger than the whole bound is still kept (alone).
    monkeypatch.setattr(admin_dev, "_CACHE_MAX_ROWS", 2)
    with patch("app.api.v1.endpoints.admin_dev._proxy_coord_get", new=mock):
        clock[0] += 1
        client.get("/api/v1/admin-dev/overview?verdict=open&cursor=big")
    for store in (admin_dev._overview_cache, admin_dev._last_good_cache):
        assert [k[5] for k in store] == ["big"]


# The handler's cache key (admin_dev._CacheKey): tenant, limit, verdict,
# include_archived, would_reap, cursor, gate_id, q, audience, predicate_kind,
# muted.
_Key = tuple[
    str,
    int,
    str | None,
    bool,
    bool,
    str | None,
    str | None,
    str | None,
    str | None,
    str | None,
    bool | None,
]


def _key(
    tenant: str,
    *,
    cursor: str | None = None,
    gate_id: str | None = None,
    q: str | None = None,
    verdict: str | None = "open",
) -> _Key:
    """A cache key in the handler's order (only the fields eviction reads)."""
    return (tenant, 200, verdict, False, False, cursor, gate_id, q, None, None, None)


def _rows(n: int) -> dict[str, Any]:
    return {**_good_envelope(), "gates": [{"gate_id": f"g{i}"} for i in range(n)]}


def test_a_burst_of_searches_does_not_evict_a_polled_views_last_good(monkeypatch):
    """Break: evict oldest writes first whatever the entry (no tiers).

    An operator's debounced searches inside one poll window fill the row cap.
    They go before the default view's first page, so a coord blip after them
    still serves that view's last-known-good as reconnecting.
    """
    from app.api.v1.endpoints import admin_dev

    monkeypatch.setattr(admin_dev, "_CACHE_MAX_ROWS", 6)
    clock = [1000.0]
    monkeypatch.setattr(admin_dev, "_monotonic", lambda: clock[0])
    client = TestClient(_build_test_app())
    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(return_value=_rows(3)),
    ):
        client.get("/api/v1/admin-dev/overview?verdict=open")
        for i in range(4):
            clock[0] += 1
            client.get(f"/api/v1/admin-dev/overview?verdict=open&q=s{i}")
    for store in (admin_dev._overview_cache, admin_dev._last_good_cache):
        # The view's page (3 rows) and the newest search (3 rows) fit.
        assert sorted(str(k[7]) for k in store) == ["None", "s3"]

    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(side_effect=HTTPException(504, "timeout waiting for coord")),
    ):
        r = client.get("/api/v1/admin-dev/overview?verdict=open&refresh=true")
    assert r.json().get("coord_reconnecting") is True
    assert len(r.json()["gates"]) == 3


def test_a_burst_of_searches_does_not_evict_a_polled_search_or_linked_gate(
    monkeypatch,
):
    """Break: class every search and by-id key as tier 0 whether or not it was
    read again (no re-read tier).

    A typed search the All view polls, and the Linked gate's by-id poll, are
    read again after their first write. A later burst of one-off searches
    goes before them, so a coord blip still serves their last-known-good.
    """
    from app.api.v1.endpoints import admin_dev

    monkeypatch.setattr(admin_dev, "_CACHE_MAX_ROWS", 9)
    clock = [1000.0]
    monkeypatch.setattr(admin_dev, "_monotonic", lambda: clock[0])
    client = TestClient(_build_test_app())
    polled = [
        "/api/v1/admin-dev/overview?verdict=open&q=polled",
        "/api/v1/admin-dev/overview?gate_id=0123abcd",
    ]
    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(return_value=_rows(3)),
    ):
        for url in polled:
            client.get(url)
        clock[0] += 1
        # The poll's re-read (a cache hit inside the freshness window).
        for url in polled:
            client.get(url)
        for i in range(4):
            clock[0] += 1
            client.get(f"/api/v1/admin-dev/overview?verdict=open&q=s{i}")
    for store in (admin_dev._overview_cache, admin_dev._last_good_cache):
        kept = {(k[6], k[7]) for k in store}
        assert (None, "polled") in kept
        assert ("0123abcd", None) in kept

    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(side_effect=HTTPException(504, "timeout waiting for coord")),
    ):
        for url in polled:
            r = client.get(url + "&refresh=true")
            assert r.json().get("coord_reconnecting") is True
            assert len(r.json()["gates"]) == 3


def test_a_cursor_page_read_again_is_not_promoted_to_the_view_tier():
    """Break: promote every key read again, cursor pages included (a polled
    Needs-operator walk would then rank its later pages with view pages)."""
    from app.api.v1.endpoints import admin_dev

    page = _key("t-a", cursor="c1")
    search = _key("t-a", q="find")
    by_id = _key("t-a", gate_id="0123abcd")
    for k in (page, search, by_id):
        admin_dev._note_reread(k)
    assert admin_dev._eviction_tier(page) == 1
    assert admin_dev._eviction_tier(search) == 2
    assert admin_dev._eviction_tier(by_id) == 2


def test_the_route_promotes_a_read_again_search_but_not_a_read_again_page():
    """Break: have _cache_get or _cache_set add every key read again to
    _reread_keys, cursor pages included (bypassing _note_reread)."""
    from app.api.v1.endpoints import admin_dev

    client = TestClient(_build_test_app())
    urls = [
        "/api/v1/admin-dev/overview?verdict=open&cursor=c1",
        "/api/v1/admin-dev/overview?verdict=open&q=find",
    ]
    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(return_value=_rows(3)),
    ):
        for url in urls:
            client.get(url)
            client.get(url)  # a cache hit: read again
            client.get(url + "&refresh=true")  # a rewrite of a held key
    keys = list(admin_dev._last_good_cache)
    page = next(k for k in keys if k[admin_dev._K_CURSOR] == "c1")
    search = next(k for k in keys if k[admin_dev._K_Q] == "find")
    assert page not in admin_dev._reread_keys
    assert admin_dev._eviction_tier(page) == 1
    assert search in admin_dev._reread_keys
    assert admin_dev._eviction_tier(search) == 2


def test_a_refreshed_search_is_promoted_by_its_rewrite_alone():
    """Break: drop _cache_set's promotion of a rewritten held key (a poll with
    refresh=true never hits the cache, so only the rewrite can promote it)."""
    from app.api.v1.endpoints import admin_dev

    client = TestClient(_build_test_app())
    url = "/api/v1/admin-dev/overview?verdict=open&q=polled"
    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(return_value=_rows(3)),
    ):
        client.get(url + "&refresh=true")
        (key,) = [
            k for k in admin_dev._last_good_cache if k[admin_dev._K_Q] == "polled"
        ]
        assert key not in admin_dev._reread_keys
        client.get(url + "&refresh=true")
    assert key in admin_dev._reread_keys
    assert admin_dev._eviction_tier(key) == 2


def test_a_rewrite_of_an_expired_unswept_key_is_not_promoted(monkeypatch):
    """Break: promote on the key's presence in a store rather than on a live
    entry (review 26 A3)."""
    from app.api.v1.endpoints import admin_dev

    clock = [1000.0]
    monkeypatch.setattr(admin_dev, "_monotonic", lambda: clock[0])
    client = TestClient(_build_test_app())
    url = "/api/v1/admin-dev/overview?verdict=open&q=once"
    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(return_value=_rows(3)),
    ):
        client.get(url + "&refresh=true")
        # Past both expiries, with no other write to sweep the entry.
        clock[0] += admin_dev._LAST_GOOD_TTL_SECONDS + 1
        client.get(url + "&refresh=true")
    (key,) = [k for k in admin_dev._last_good_cache if k[admin_dev._K_Q] == "once"]
    assert key not in admin_dev._reread_keys
    assert admin_dev._eviction_tier(key) == 0


def test_an_expired_keys_earlier_promotion_does_not_survive_its_rewrite(
    monkeypatch,
):
    """Break: keep a key in _reread_keys across its expiry when no write swept
    it (review 27 A1)."""
    from app.api.v1.endpoints import admin_dev

    clock = [1000.0]
    monkeypatch.setattr(admin_dev, "_monotonic", lambda: clock[0])
    client = TestClient(_build_test_app())
    url = "/api/v1/admin-dev/overview?verdict=open&q=twice"
    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(return_value=_rows(3)),
    ):
        client.get(url + "&refresh=true")
        client.get(url + "&refresh=true")  # a rewrite of a live key: promoted
        (key,) = [k for k in admin_dev._last_good_cache if k[admin_dev._K_Q] == "twice"]
        assert key in admin_dev._reread_keys
        clock[0] += admin_dev._LAST_GOOD_TTL_SECONDS + 1
        client.get(url + "&refresh=true")
    assert key not in admin_dev._reread_keys
    assert admin_dev._eviction_tier(key) == 0


def test_eviction_reads_the_key_positions_the_handler_builds():
    """Break: reorder the handler's key tuple without moving the _K_ indices."""
    from app.api.v1.endpoints import admin_dev

    client = TestClient(_build_test_app())
    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(return_value=_rows(1)),
    ):
        client.get("/api/v1/admin-dev/overview?verdict=open&cursor=cX&q=qX")
        client.get("/api/v1/admin-dev/overview?gate_id=0123abcd")
    keys = list(admin_dev._last_good_cache)
    assert any(
        k[admin_dev._K_CURSOR] == "cX" and k[admin_dev._K_Q] == "qX" for k in keys
    )
    assert any(k[admin_dev._K_GATE_ID] == "0123abcd" for k in keys)


def test_one_gate_id_however_written_is_one_cache_entry():
    """Break: key the cache on gate_id as sent, or keep its hyphens (review 22
    A4, review 23 finding 6)."""
    from app.api.v1.endpoints import admin_dev

    client = TestClient(_build_test_app())
    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(return_value=_rows(1)),
    ):
        client.get("/api/v1/admin-dev/overview?gate_id=0123ABCD")
        client.get("/api/v1/admin-dev/overview?gate_id=0123abcd")
        client.get("/api/v1/admin-dev/overview?gate_id=0123-abcd")
    ids = [
        k[admin_dev._K_GATE_ID]
        for k in admin_dev._last_good_cache
        if k[admin_dev._K_GATE_ID] is not None
    ]
    assert ids == ["0123abcd"]


def test_an_empty_search_is_refused_rather_than_cached():
    """Break: drop q's min_length, so `q=` is its own cache key (review 22 A4)."""
    client = TestClient(_build_test_app())
    proxy = AsyncMock(return_value=_rows(1))
    with patch("app.api.v1.endpoints.admin_dev._proxy_coord_get", new=proxy):
        resp = client.get("/api/v1/admin-dev/overview?q=")
    assert resp.status_code == 422
    proxy.assert_not_awaited()


def test_one_tenants_entries_never_evict_another_tenants(monkeypatch):
    """Break: bound the store as one pool (no per-tenant caps)."""
    from app.api.v1.endpoints import admin_dev

    monkeypatch.setattr(admin_dev, "_CACHE_MAX_ROWS", 6)
    store: dict = {}
    store[_key("t-a")] = (100.0, _rows(3))
    for i in range(5):
        k = _key("t-b", cursor=f"c{i}")
        store[k] = (101.0 + i, _rows(3))
        admin_dev._bound_store(store, now=0.0, keep=k)
    assert _key("t-a") in store
    assert sorted(k[5] for k in store if k[0] == "t-b") == ["c3", "c4"]


def test_the_whole_store_ceiling_takes_the_cheapest_entry_of_the_largest_tenant(
    monkeypatch,
):
    """Break: drop the whole-store ceiling, or take its victim oldest-first."""
    from app.api.v1.endpoints import admin_dev

    monkeypatch.setattr(admin_dev, "_CACHE_MAX_ROWS_TOTAL", 9)
    store: dict = {
        # Oldest of all: tenant A's view page (tier 2).
        _key("t-a"): (100.0, _rows(3)),
        # Tenant B: a view page and an older search (tier 0).
        _key("t-b", q="find"): (101.0, _rows(3)),
        _key("t-b"): (102.0, _rows(3)),
    }
    newest = _key("t-b", cursor="c1")
    store[newest] = (103.0, _rows(3))
    admin_dev._bound_store(store, now=0.0, keep=newest)
    # 12 rows > 9: B's search goes, not A's older view page.
    assert set(store) == {_key("t-a"), _key("t-b"), newest}


def test_the_coord_down_envelope_names_the_status_it_replaced():
    """Break: drop ``coord_error_status`` (a coord timeout is then a 200 the
    page cannot tell from an outage)."""
    client = TestClient(_build_test_app())
    for status in (502, 503, 504):
        with patch(
            "app.api.v1.endpoints.admin_dev._proxy_coord_get",
            new=AsyncMock(side_effect=HTTPException(status, "coord down")),
        ):
            r = client.get("/api/v1/admin-dev/overview?gate_id=abcdef12")
        assert r.status_code == 200
        assert r.json()["coord_error_status"] == status

    # The reconnecting envelope says it too.
    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(return_value=_good_envelope()),
    ):
        client.get("/api/v1/admin-dev/overview")
    with patch(
        "app.api.v1.endpoints.admin_dev._proxy_coord_get",
        new=AsyncMock(side_effect=HTTPException(504, "timeout waiting for coord")),
    ):
        r = client.get("/api/v1/admin-dev/overview?refresh=true")
    assert r.json()["coord_reconnecting"] is True
    assert r.json()["coord_error_status"] == 504
