"""Single flights, and a small in-process TTL cache built on one.

:class:`SingleFlight` keeps at most one running task per key and hands it to
everyone who asks while it runs. :class:`SingleFlightCache` is built for reads
that are expensive, shared by many requests, and honest only when their age is
stated: :meth:`SingleFlightCache.get_or_load` returns the value WITH its age, so
a caller can put the age on the wire instead of presenting a cached answer as a
fresh one. ``app.services.jwks_cache`` holds a flight of its own, under rules a
TTL cache does not have.
"""

from __future__ import annotations

import asyncio
import time
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Coroutine, Hashable
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True, slots=True)
class _Entry[V]:
    value: V
    loaded_at: float


class SingleFlight[K: Hashable, V]:
    """At most one running task per key, shared by everyone who asks for it.

    The flight only: what its result is worth, how long a failure is remembered
    and how long a caller waits are the holder's to decide. A caller that goes
    away must not cancel the task for the others, so wait for it through
    ``asyncio.shield``, or with ``asyncio.wait`` and then its ``exception()`` or
    ``result()``. Either is fine. Prefer ``wait`` when the holder keeps the
    task's exception: ``shield`` raises that one object into every waiter, and
    its traceback then keeps a waiter's frames, and their locals, alive with it.
    A task of another event loop cannot be awaited from this one, so it is
    discarded rather than joined.
    """

    def __init__(self) -> None:
        self._tasks: dict[K, asyncio.Task[V]] = {}

    def running(self, key: K) -> asyncio.Task[V] | None:
        """The task still in flight for ``key`` on this event loop, if any."""
        task = self._tasks.get(key)
        if task is None or task.done():
            return None
        return task if task.get_loop() is asyncio.get_running_loop() else None

    def start(
        self, key: K, factory: Callable[[], Coroutine[Any, Any, V]]
    ) -> asyncio.Task[V]:
        """The running task for ``key``, or a new one made by ``factory``."""
        task = self.running(key)
        if task is None:
            task = asyncio.create_task(factory())
            self._tasks[key] = task
            task.add_done_callback(lambda done: self._land(key, done))
        return task

    def clear(self) -> None:
        """Disown every task, without cancelling any."""
        self._tasks.clear()

    def _land(self, key: K, done: asyncio.Task[V]) -> None:
        if self._tasks.get(key) is done:
            del self._tasks[key]
        if not done.cancelled():
            # Marks a failure as retrieved when every waiter has gone away.
            done.exception()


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
        self._flight: SingleFlight[K, _Entry[V]] = SingleFlight()

    def clear(self) -> None:
        self._entries.clear()
        self._flight.clear()

    async def get_or_load(
        self,
        key: K,
        loader: Callable[[], Awaitable[tuple[V, bool]]],
        *,
        max_age: float | None = None,
    ) -> tuple[V, float]:
        """``(value, age_seconds)`` for ``key``, loading it when absent or stale.

        ``max_age``: this caller takes a kept value only while it is younger.
        """
        limit = self._ttl if max_age is None else min(max_age, self._ttl)
        entry = self._entries.get(key)
        if entry is not None and self._clock() - entry.loaded_at < limit:
            self._entries.move_to_end(key)
        else:
            flight = self._flight.start(key, lambda: self._load(key, loader))
            entry = await asyncio.shield(flight)
        return entry.value, max(0.0, self._clock() - entry.loaded_at)

    async def _load(
        self, key: K, loader: Callable[[], Awaitable[tuple[V, bool]]]
    ) -> _Entry[V]:
        started = self._clock()
        value, cacheable = await loader()
        entry = _Entry(value=value, loaded_at=started)
        # A load that ``clear`` has disowned must not repopulate the cache.
        if cacheable and self._flight.running(key) is asyncio.current_task():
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
