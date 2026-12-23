"""Wall-clock time per named stage of one request.

Feeds a structured log event and a ``Server-Timing`` response header, so where
a slow request spent its time is readable without a profiler.
"""

from __future__ import annotations

import time
from collections.abc import Iterator
from contextlib import contextmanager


class StageTimer:
    """Records stages in the order they first ran.

    Stages may OVERLAP (two reads awaited together), so their sum can exceed
    :meth:`total_ms`. A stage entered twice accumulates.
    """

    def __init__(self, started: float | None = None) -> None:
        self._started = time.perf_counter() if started is None else started
        self.stages_ms: dict[str, float] = {}

    @contextmanager
    def stage(self, name: str) -> Iterator[None]:
        begin = time.perf_counter()
        try:
            yield
        finally:
            self.record(name, (time.perf_counter() - begin) * 1000)

    def record(self, name: str, elapsed_ms: float) -> None:
        self.stages_ms[name] = self.stages_ms.get(name, 0.0) + elapsed_ms

    def total_ms(self) -> float:
        return (time.perf_counter() - self._started) * 1000

    def as_log_fields(self) -> dict[str, float]:
        fields = {f"{name}_ms": round(ms, 1) for name, ms in self.stages_ms.items()}
        fields["total_ms"] = round(self.total_ms(), 1)
        return fields

    def server_timing(self) -> str:
        """The ``Server-Timing`` header value; stage names must be HTTP tokens."""
        parts = [f"{name};dur={ms:.1f}" for name, ms in self.stages_ms.items()]
        parts.append(f"total;dur={self.total_ms():.1f}")
        return ", ".join(parts)
