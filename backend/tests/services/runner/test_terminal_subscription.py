"""When a viewer is counted in, counted out, and when a message is not repeated."""

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from structlog.testing import capture_logs

import app.main
from app.services.runner import terminal_subscription
from app.services.runner.runner_send import RunnerSend
from app.services.runner.terminal_subscription import TerminalSubscription

pytestmark = pytest.mark.asyncio

SENT, AWAY, UNKNOWN = RunnerSend.SENT, RunnerSend.NOT_CONNECTED, RunnerSend.FAILED
RETRY = 0.01


class Runners:
    """Answers sends as told, and as sent once nothing is told any more."""

    def __init__(self, *answers: RunnerSend) -> None:
        self.answers = list(answers)
        self.asked: list[str] = []
        self.socket = object()
        self.during_send: Callable[[], Awaitable[None]] | None = None
        self.relay = SimpleNamespace(try_send_command_to_runner=self.send)

    def get_websocket(self, _: str) -> Any:
        return self.socket

    async def send(
        self, runner_id: str, command: dict[str, Any], **_: Any
    ) -> RunnerSend:
        kind = command["type"].removeprefix("terminal_")
        assert command == {"type": f"terminal_{kind}", "runner_id": runner_id}
        self.asked.append(kind)
        answer = self.answers.pop(0) if self.answers else SENT
        if self.during_send:
            await self.during_send()
        return answer


def subscription(runners: Runners) -> TerminalSubscription:
    return TerminalSubscription(runners, "r")  # type: ignore[arg-type]


async def retries_end() -> None:
    async with asyncio.timeout(5):
        while terminal_subscription._tasks:
            await asyncio.sleep(RETRY)


@pytest_asyncio.fixture(autouse=True)
async def quick(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[None]:
    monkeypatch.setattr(terminal_subscription, "RETRY_SECONDS", RETRY)
    yield
    await terminal_subscription.cancel_retries()


async def test_both_messages_are_repeated_until_they_arrive() -> None:
    runners = Runners(AWAY, AWAY, SENT, AWAY, AWAY, SENT)
    viewer = subscription(runners)

    await viewer.start()
    assert runners.asked == ["subscribe"], "the first attempt is awaited"
    await retries_end()
    assert runners.asked == ["subscribe"] * 3
    await viewer.stop()
    await retries_end()

    assert runners.asked == ["subscribe"] * 3 + ["unsubscribe"] * 3


@pytest.mark.parametrize(
    ("answers", "asked"),
    [
        ([UNKNOWN], ["subscribe"]),
        ([AWAY, UNKNOWN], ["subscribe", "subscribe"]),
        ([SENT, UNKNOWN], ["subscribe", "unsubscribe"]),
        ([SENT, AWAY, UNKNOWN], ["subscribe", "unsubscribe", "unsubscribe"]),
    ],
)
async def test_a_message_that_may_have_arrived_is_not_repeated(
    answers: list[RunnerSend], asked: list[str]
) -> None:
    runners = Runners(*answers)
    viewer = subscription(runners)

    await viewer.start()
    await retries_end()
    await viewer.stop()
    await retries_end()

    assert runners.asked == asked


async def test_a_viewer_that_was_never_counted_is_not_counted_out() -> None:
    runners = Runners(AWAY)
    viewer = subscription(runners)

    await viewer.start()
    await viewer.stop()
    await retries_end()

    assert runners.asked == ["subscribe"]


@pytest.mark.parametrize(
    ("answers", "asked"),
    [
        ([SENT], ["subscribe", "unsubscribe"]),
        ([AWAY, SENT], ["subscribe", "subscribe", "unsubscribe"]),
        ([UNKNOWN], ["subscribe"]),
        ([AWAY, UNKNOWN], ["subscribe", "subscribe"]),
    ],
)
async def test_leaving_during_an_attempt_lets_it_finish(
    answers: list[RunnerSend], asked: list[str]
) -> None:
    runners = Runners(*answers)
    viewer = subscription(runners)
    last = len(answers)

    async def leave() -> None:
        if len(runners.asked) == last:
            await viewer.stop()

    runners.during_send = leave
    await viewer.start()
    await retries_end()
    await viewer.stop()

    assert runners.asked == asked


async def test_a_cancelled_caller_does_not_lose_the_result() -> None:
    runners = Runners()
    viewer = subscription(runners)
    sending, finish = asyncio.Event(), asyncio.Event()

    async def hold() -> None:
        sending.set()
        await finish.wait()

    runners.during_send = hold
    starting = asyncio.create_task(viewer.start())
    await sending.wait()
    starting.cancel()
    await asyncio.gather(starting, return_exceptions=True)
    await viewer.stop()
    finish.set()
    await retries_end()

    assert runners.asked == ["subscribe", "unsubscribe"]


@pytest.mark.parametrize("now", [object(), None], ids=["another", "none"])
@pytest.mark.parametrize("attempts", [0, 1])
async def test_only_the_socket_that_counted_the_viewer_is_told(
    now: object | None, attempts: int
) -> None:
    """Behind any other, the count may have started over and be somebody else's."""
    runners = Runners(SENT, AWAY)
    viewer = subscription(runners)

    await viewer.start()
    if attempts:
        await viewer.stop()
    runners.socket = now
    with capture_logs() as logs:
        await viewer.stop()
        await retries_end()

    assert runners.asked == ["subscribe"] + ["unsubscribe"] * attempts
    assert "terminal_unsubscribe_dropped_socket_gone" in [e["event"] for e in logs]


async def test_the_pause_between_subscribes_grows_to_a_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pauses: list[float] = []

    @asynccontextmanager
    async def no_wait(seconds: float) -> AsyncIterator[None]:
        pauses.append(seconds)
        yield
        raise TimeoutError

    monkeypatch.setattr(terminal_subscription, "RETRY_SECONDS", 2.0)
    monkeypatch.setattr(terminal_subscription.asyncio, "timeout", no_wait)
    runners = Runners(*[AWAY] * 7)
    viewer = subscription(runners)
    # Nobody waits: the pause ends as soon as it is asked for.
    monkeypatch.setattr(viewer._left, "wait", AsyncMock())

    await viewer.start()
    await asyncio.gather(*terminal_subscription._tasks)

    assert pauses == [2, 4, 8, 16, 30, 30, 30]


async def test_an_unsubscribe_is_given_up_after_a_while(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(terminal_subscription, "UNSUBSCRIBE_RETRY_LIMIT_SECONDS", 0.1)
    runners = Runners(SENT, *[AWAY] * 1000)
    viewer = subscription(runners)

    await viewer.start()
    with capture_logs() as logs:
        await viewer.stop()
        await retries_end()

    assert runners.asked.count("unsubscribe") > 1
    assert "terminal_unsubscribe_gave_up" in [entry["event"] for entry in logs]


async def test_shutdown_ends_the_retries() -> None:
    runners = Runners(*[AWAY] * 1000)
    await subscription(runners).start()

    await terminal_subscription.cancel_retries()

    asked = len(runners.asked)
    await asyncio.sleep(5 * RETRY)
    assert len(runners.asked) == asked
    assert not terminal_subscription._tasks


async def test_the_follow_up_starts_when_counted_and_ends_on_leaving() -> None:
    runners = Runners(AWAY)
    started, ended = asyncio.Event(), asyncio.Event()

    async def follow_up() -> None:
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            ended.set()

    viewer = TerminalSubscription(runners, "r", on_counted=follow_up)  # type: ignore[arg-type]
    await viewer.start()
    assert not started.is_set()
    async with asyncio.timeout(5):
        await started.wait()
        await viewer.stop()
        await ended.wait()


async def test_the_application_ends_the_retries_when_it_shuts_down() -> None:
    await subscription(Runners(*[AWAY] * 1000)).start()
    assert terminal_subscription._tasks

    await app.main.shutdown_event()

    assert not terminal_subscription._tasks
