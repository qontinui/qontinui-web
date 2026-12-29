"""A signing-key set kept in memory, for a client that verifies bearer tokens.

One fetch at a time, shared by every request that needs it, and no lock held
across it: a request the cached set can answer never waits for the network.

* A set is *usable* while it is younger than ``max_age_s``, counted from the
  start of the fetch that got it (``None``: always).
* A usable set younger than ``refresh_after_s`` (``None``: any usable set) is
  served and nothing is fetched. An older one is served at once while a fetch
  runs in the background.
* With no usable set, a request waits for the shared fetch.
* A failed fetch is remembered. For 10 s after it no fetch starts: a request
  with a usable set gets it, and any other is refused at once with that
  failure. A cache built with ``hold_off_without_set=False`` waits for a new
  fetch instead while it has no usable set.
* A forced read (a ``kid`` the set does not have) waits for the fetch in flight,
  else forces one, at most once per ``forced_cooldown_s``. While the last fetch
  failed it is refused rather than answered from the old set.
* One verification waits at most ``fetch_wait_s`` in all, and the fetch it
  stops waiting for goes on.

Ages and windows are measured on ``time.monotonic``, which never steps. On the
wall clock one backward adjustment (an NTP step, a VM resume) would make every
elapsed time negative, so a set would read as fresh, and a forced re-fetch as
still cooling down, for as long as the jump.
"""

from __future__ import annotations

import asyncio
import contextlib
import contextvars
import time
from abc import ABC, abstractmethod
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Any

from app.core.single_flight_cache import SingleFlight

# How long after a failed fetch no other starts.
_FAILURE_MEMORY_S = 10.0

# The share of a fetch's total deadline that httpx gets for each phase.
_PHASE_SHARE = 0.8

_FLIGHT = "jwks"


def http_phase_timeout_s(total_s: float) -> float:
    """httpx's ``timeout=`` for a fetch with ``total_s`` in all.

    httpx bounds each phase (connect, each read), not the request. A phase gets
    less than the total, so a hung connect, or a hung read after quick earlier
    phases, is raised by httpx, whose class name says which it was. Once the
    earlier phases have used more than the difference, the total deadline fires
    first and the refusal carries a bare ``TimeoutError``.
    """
    return total_s * _PHASE_SHARE


@dataclass(frozen=True, slots=True)
class _Failure:
    error: Exception
    at: float


class JWKSCache[E: RuntimeError](ABC):
    """The cached set, the fetch in flight and the last failure of a client.

    A subclass names its ``*Unavailable`` error, which every refusal made here
    is raised as, supplies :meth:`_load_jwks`, and logs through
    :meth:`_on_fetched`, :meth:`_on_refresh_failed` and :meth:`_on_fetch_failed`.
    """

    _unavailable_error: type[E]

    def __init__(
        self,
        *,
        max_age_s: float | None,
        refresh_after_s: float | None,
        fetch_wait_s: float,
        forced_cooldown_s: float,
        hold_off_without_set: bool = True,
    ) -> None:
        self._max_age_s = max_age_s
        self._refresh_after_s = refresh_after_s
        self._fetch_wait_s = fetch_wait_s
        self._forced_cooldown_s = forced_cooldown_s
        self._hold_off_without_set = hold_off_without_set
        self._jwks: dict[str, Any] | None = None
        # ``None`` means "never", not "at zero": monotonic's origin sits near
        # host boot, so a 0.0 stamp would read as a moment ago on a machine
        # that has just started, and skip the forced re-fetch a key change
        # needs.
        self._fetched_at: float | None = None
        self._forced_at: float | None = None
        self._failure: _Failure | None = None
        self._flight: SingleFlight[str, dict[str, Any]] = SingleFlight()

    @abstractmethod
    async def _load_jwks(self) -> dict[str, Any]:
        """Fetch a set and check it. Raises on any failure."""

    @abstractmethod
    def _on_fetched(
        self, jwks: dict[str, Any], *, forced: bool, background: bool
    ) -> None:
        """A fetch landed, and ``jwks`` is now the cached set."""

    @abstractmethod
    def _on_refresh_failed(
        self, refusal: E, *, keys_age_s: float, usable_for_s: float | None
    ) -> None:
        """A fetch failed while the cached set can still be served."""

    @abstractmethod
    def _on_fetch_failed(self, refusal: E) -> None:
        """A fetch failed and there is no usable set to serve."""

    @contextlib.asynccontextmanager
    async def _bounded_key_reads(self, *, url: str) -> AsyncIterator[None]:
        """One verification's wait for keys: at most ``fetch_wait_s`` in all,
        however many reads it makes."""
        try:
            async with asyncio.timeout(self._fetch_wait_s):
                yield
        except TimeoutError as exc:
            raise self._unavailable_error(
                f"JWKS not read within fetch_wait_s={self._fetch_wait_s}: url={url}"
            ) from exc

    async def _read_jwks(self, *, force_refresh: bool) -> dict[str, Any]:
        """The key set, under the rules above, or ``*Unavailable``."""
        if force_refresh:
            return await self._read_forced()
        now = time.monotonic()
        jwks = self._usable_jwks(now)
        failure = self._recent_failure(now)
        if jwks is not None:
            if failure is None and self._refresh_due(now):
                self._start_fetch(background=True)
            return jwks
        if failure is not None:
            raise self._refusal(failure.error)
        return await self._join(self._start_fetch())

    async def _read_forced(self) -> dict[str, Any]:
        """The set for a ``kid`` the cached one does not have. Only a fetch this
        starts uses up the window's forced one."""
        flight = self._flight.running(_FLIGHT)
        if flight is None:
            now = time.monotonic()
            jwks = self._usable_jwks(now)
            if (failure := self._recent_failure(now)) is not None:
                raise self._refusal(failure.error)
            if jwks is not None and self._forced_recently(now):
                # "No such key" is only an answer if the last fetch had one.
                if self._failure is not None:
                    raise self._refusal(self._failure.error)
                return jwks
            self._forced_at = now
            flight = self._start_fetch(forced=True)
        return await self._join(flight)

    async def _join(self, flight: asyncio.Task[dict[str, Any]]) -> dict[str, Any]:
        """The shared fetch's set, or this waiter's own refusal for its failure.

        ``asyncio.wait`` never cancels what it waits for, so a request that goes
        away leaves the fetch running for the others. Nor does it raise the
        task's one exception into a waiter: that exception is kept as the
        remembered failure, and its traceback would keep the waiter's frames,
        bearer included, alive with it.
        """
        await asyncio.wait({flight})
        if (error := flight.exception()) is not None:
            raise self._refusal(error)
        return flight.result()

    def _start_fetch(
        self, *, forced: bool = False, background: bool = False
    ) -> asyncio.Task[dict[str, Any]]:
        """The fetch in flight, or a new one.

        A new one runs in an empty context. A copy of the starting request's,
        its bearer included, would stay reachable from a remembered
        ``TimeoutError`` (through its ``asyncio.Timeout`` and so the task)
        until a later fetch succeeds.
        """
        return contextvars.Context().run(
            self._flight.start,
            _FLIGHT,
            lambda: self._fetch(forced=forced, background=background),
        )

    async def _fetch(self, *, forced: bool, background: bool) -> dict[str, Any]:
        """One fetch, whose outcome is recorded before any waiter resumes."""
        started = time.monotonic()
        try:
            jwks = await self._load_jwks()
        except Exception as exc:
            self._record_failure(exc)
            raise
        self._jwks = jwks
        self._fetched_at = started
        self._failure = None
        self._on_fetched(jwks, forced=forced, background=background)
        return jwks

    def _record_failure(self, error: Exception) -> None:
        now = time.monotonic()
        self._failure = _Failure(error, now)
        if self._usable_jwks(now) is None or self._fetched_at is None:
            # Every waiter may have stopped waiting already, and then no other
            # line says why this fetch failed.
            self._on_fetch_failed(self._refusal(error))
            return
        age = now - self._fetched_at
        self._on_refresh_failed(
            self._refusal(error),
            keys_age_s=age,
            usable_for_s=None if self._max_age_s is None else self._max_age_s - age,
        )

    def _refusal(self, error: BaseException) -> E:
        """``*Unavailable`` repeating ``error``: same message, chained to its
        cause (to ``error`` itself when it is of another type), so the log still
        names the transport class."""
        refusal = self._unavailable_error(str(error))
        refusal.__cause__ = (
            error.__cause__ if isinstance(error, self._unavailable_error) else error
        )
        return refusal

    def _usable_jwks(self, now: float) -> dict[str, Any] | None:
        if self._max_age_s is not None and (
            self._fetched_at is None or now - self._fetched_at >= self._max_age_s
        ):
            return None
        return self._jwks

    def _refresh_due(self, now: float) -> bool:
        return (
            self._refresh_after_s is not None
            and self._fetched_at is not None
            and now - self._fetched_at >= self._refresh_after_s
        )

    def _recent_failure(self, now: float) -> _Failure | None:
        """The last failure, while it still keeps another fetch from starting."""
        failure = self._failure
        if failure is None or now - failure.at >= _FAILURE_MEMORY_S:
            return None
        if not self._hold_off_without_set and self._usable_jwks(now) is None:
            return None
        return failure

    def _forced_recently(self, now: float) -> bool:
        return (
            self._forced_at is not None
            and now - self._forced_at < self._forced_cooldown_s
        )
