"""``app.core.single_flight_cache`` and ``app.core.stage_timer``."""

from __future__ import annotations

import asyncio

import pytest

from app.core.single_flight_cache import SingleFlightCache
from app.core.stage_timer import StageTimer


class _Clock:
    def __init__(self) -> None:
        self.now = 100.0

    def __call__(self) -> float:
        return self.now


def _cache(clock: _Clock, *, max_entries: int = 4) -> SingleFlightCache[str, str]:
    return SingleFlightCache(ttl_seconds=30, max_entries=max_entries, clock=clock)


class _Loader:
    """Counts its loads and answers ``v<n>``."""

    def __init__(self, *, cacheable: bool = True) -> None:
        self.calls = 0
        self.cacheable = cacheable

    async def __call__(self) -> tuple[str, bool]:
        self.calls += 1
        await asyncio.sleep(0)
        return f"v{self.calls}", self.cacheable


@pytest.mark.asyncio
class TestSingleFlightCache:
    async def test_a_hit_states_its_age_and_an_expired_entry_reloads(self) -> None:
        clock, load = _Clock(), _Loader()
        cache = _cache(clock)
        assert await cache.get_or_load("k", load) == ("v1", 0.0)
        clock.now += 29
        assert await cache.get_or_load("k", load) == ("v1", 29.0)
        clock.now += 1
        assert await cache.get_or_load("k", load) == ("v2", 0.0)

    async def test_a_caller_can_ask_for_a_younger_value(self) -> None:
        clock, load = _Clock(), _Loader()
        cache = _cache(clock)
        await cache.get_or_load("k", load)
        clock.now += 10
        assert await cache.get_or_load("k", load, max_age=11) == ("v1", 10.0)
        assert await cache.get_or_load("k", load, max_age=10) == ("v2", 0.0)
        # Never one that is too old for the others.
        clock.now += 30
        assert await cache.get_or_load("k", load, max_age=60) == ("v3", 0.0)

    async def test_keys_never_share_a_value(self) -> None:
        load = _Loader()
        cache = _cache(_Clock())
        assert (await cache.get_or_load("a", load))[0] == "v1"
        assert (await cache.get_or_load("b", load))[0] == "v2"

    async def test_concurrent_misses_share_one_load(self) -> None:
        load = _Loader()
        cache = _cache(_Clock())
        got = await asyncio.gather(*(cache.get_or_load("k", load) for _ in range(5)))
        assert load.calls == 1
        assert {value for value, _ in got} == {"v1"}

    async def test_an_uncacheable_value_is_answered_and_then_forgotten(self) -> None:
        load = _Loader(cacheable=False)
        cache = _cache(_Clock())
        assert (await cache.get_or_load("k", load))[0] == "v1"
        assert (await cache.get_or_load("k", load))[0] == "v2"

    async def test_a_raising_load_reaches_the_caller_and_is_not_kept(self) -> None:
        cache = _cache(_Clock())

        async def _boom() -> tuple[str, bool]:
            raise RuntimeError("boom")

        with pytest.raises(RuntimeError, match="boom"):
            await cache.get_or_load("k", _boom)
        assert (await cache.get_or_load("k", _Loader()))[0] == "v1"

    async def test_a_departed_caller_does_not_cancel_the_load_for_others(self) -> None:
        cache = _cache(_Clock())
        release = asyncio.Event()

        async def _slow() -> tuple[str, bool]:
            await release.wait()
            return "shared", True

        first = asyncio.create_task(cache.get_or_load("k", _slow))
        second = asyncio.create_task(cache.get_or_load("k", _slow))
        await asyncio.sleep(0)
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        release.set()
        assert (await second)[0] == "shared"

    async def test_the_least_recently_used_entry_goes_first(self) -> None:
        load = _Loader()
        cache = _cache(_Clock(), max_entries=2)
        await cache.get_or_load("a", load)
        await cache.get_or_load("b", load)
        await cache.get_or_load("a", load)
        await cache.get_or_load("c", load)
        assert load.calls == 3
        assert (await cache.get_or_load("a", load))[0] == "v1"
        assert (await cache.get_or_load("b", load))[0] == "v4"

    async def test_a_load_running_across_a_clear_is_not_kept(self) -> None:
        cache = _cache(_Clock())
        release = asyncio.Event()

        async def _old() -> tuple[str, bool]:
            await release.wait()
            return "old", True

        waiter = asyncio.create_task(cache.get_or_load("k", _old))
        await asyncio.sleep(0)
        cache.clear()
        load = _Loader()
        assert (await cache.get_or_load("k", load))[0] == "v1"
        release.set()
        assert (await waiter)[0] == "old"
        assert (await cache.get_or_load("k", load))[0] == "v1"
        assert load.calls == 1


class TestStageTimer:
    def test_stages_accumulate_and_render_as_server_timing(self) -> None:
        timer = StageTimer()
        timer.record("walk", 10)
        timer.record("walk", 2.5)
        with timer.stage("build"):
            pass
        assert timer.stages_ms["walk"] == 12.5
        fields = timer.as_log_fields()
        assert fields["walk_ms"] == 12.5
        assert {"build_ms", "total_ms"} <= set(fields)
        header = timer.server_timing()
        assert header.startswith("walk;dur=12.5, build;dur=")
        assert ", total;dur=" in header

    def test_a_stage_that_raises_is_still_recorded(self) -> None:
        timer = StageTimer()
        with pytest.raises(ValueError), timer.stage("read"):
            raise ValueError
        assert "read" in timer.stages_ms
