"""Values kept for a while in this process."""

from __future__ import annotations

import time


def _monotonic() -> float:
    """The clock, a seam for tests: freezing ``time.monotonic`` itself would
    stop the event loop's clock too."""
    return time.monotonic()


class KeptValues[Key, Value]:
    """Each value for ``seconds``, at most ``most`` of them: the oldest goes first."""

    def __init__(self, *, seconds: float, most: int) -> None:
        self._seconds = seconds
        self._most = most
        # In the order in which they were stored.
        self._kept: dict[Key, tuple[float, Value]] = {}

    def get(self, key: Key) -> Value | None:
        kept = self._kept.get(key)
        if kept is None:
            return None
        at, value = kept
        return value if _monotonic() - at < self._seconds else None

    def put(self, key: Key, value: Value) -> None:
        self._kept.pop(key, None)
        self._kept[key] = (_monotonic(), value)
        if len(self._kept) > self._most:
            del self._kept[next(iter(self._kept))]

    def clear(self) -> None:
        self._kept.clear()
