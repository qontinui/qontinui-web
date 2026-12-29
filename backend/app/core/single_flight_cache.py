"""A small in-process TTL cache whose misses are single-flight.

Built for reads that are expensive, shared by many requests, and honest only
when their age is stated: :meth:`SingleFlightCache.get_or_load` returns the value WITH
its age, so a caller can put the age on the wire instead of presenting a cached
answer as a fresh one.
"""

from __future__ import annotations

import asyncio
import time
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Hashable
from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class _Entry[V]:
    value: V
    loaded_at: float


class SingleFlightCache[K: Hashable, V]:
    """Per-process cache: bounded, short-lived, one load per key at a time.

    * The loader returns ``(value, cacheable)``. An uncacheable value (a failed
      or degraded read) is handed to every caller already waiting on that load
      and then forgotten, so a failure is never replayed to a later request.
    * Concurrent misses of one key share ONE load. The load is shielded: a
      caller that goes away does not cancel it for the others. The loader must
      therefore own every resource it uses (an HTTP client, say) rather than
      borrow one from the request that happened to arrive first.
    * An entry's age counts from when its load STARTED, so it never understates
      how old the observation is.
    * Expired entries are dropped on every store, and the least recently used
      one goes first past ``max_entries``.
    """

    def __init__(
        self,
        *,
        ttl_seconds: float,
        max_entries: int,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._ttl = ttl_seconds
        self._max_entries = max_entries
        self._clock = clock
        self._entries: OrderedDict[K, _Entry[V]] = OrderedDict()
        self._flights: dict[K, asyncio.Task[_Entry[V]]] = {}

    def clear(self) -> None:
        self._entries.clear()
        self._flights.clear()

    async def get_or_load(
        self, key: K, loader: Callable[[], Awaitable[tuple[V, bool]]]
    ) -> tuple[V, float]:
        """``(value, age_seconds)`` for ``key``, loading it when absent or stale."""
        entry = self._entries.get(key)
        if entry is not None and self._clock() - entry.loaded_at < self._ttl:
            self._entries.move_to_end(key)
        else:
            entry = await self._load_shared(key, loader)
        return entry.value, max(0.0, self._clock() - entry.loaded_at)

    async def _load_shared(
        self, key: K, loader: Callable[[], Awaitable[tuple[V, bool]]]
    ) -> _Entry[V]:
        flight = self._flights.get(key)
        if flight is None:
            flight = asyncio.create_task(self._load(key, loader))
            self._flights[key] = flight
            flight.add_done_callback(lambda done: self._land(key, done))
        return await asyncio.shield(flight)

    def _land(self, key: K, done: asyncio.Task[_Entry[V]]) -> None:
        if self._flights.get(key) is done:
            del self._flights[key]
        if not done.cancelled():
            # Marks a failure as retrieved when every waiter has gone away.
            done.exception()

    async def _load(
        self, key: K, loader: Callable[[], Awaitable[tuple[V, bool]]]
    ) -> _Entry[V]:
        started = self._clock()
        value, cacheable = await loader()
        entry = _Entry(value=value, loaded_at=started)
        # A load that ``clear`` has disowned must not repopulate the cache.
        if cacheable and self._flights.get(key) is asyncio.current_task():
            self._store(key, entry)
        return entry

    def _store(self, key: K, entry: _Entry[V]) -> None:
        now = self._clock()
        for stale in [
            k for k, e in self._entries.items() if now - e.loaded_at >= self._ttl
        ]:
            del self._entries[stale]
        self._entries[key] = entry
        self._entries.move_to_end(key)
        while len(self._entries) > self._max_entries:
            self._entries.popitem(last=False)
