"""Values kept for a while in the process (``kept_values``)."""

from __future__ import annotations

import pytest

from app.services import kept_values
from app.services.kept_values import KeptValues


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    """The time, which a test moves by writing into it."""
    now = [100.0]
    monkeypatch.setattr(kept_values, "_monotonic", lambda: now[0])
    return now


def test_a_value_is_kept_for_its_time(clock: list[float]) -> None:
    kept: KeptValues[str, int] = KeptValues(seconds=60, most=2)
    assert kept.get("a") is None
    kept.put("a", 1)
    clock[0] += 59
    assert kept.get("a") == 1
    clock[0] += 1
    assert kept.get("a") is None


def test_the_oldest_makes_room() -> None:
    kept: KeptValues[str, int] = KeptValues(seconds=60, most=2)
    kept.put("a", 1)
    kept.put("b", 2)
    kept.put("a", 3)  # stored again, so "b" is the oldest now
    kept.put("c", 4)
    assert [kept.get(key) for key in "abc"] == [3, None, 4]
