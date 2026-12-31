"""One viewer's place in a runner's count of terminal subscribers.

The runner forwards terminal output while its count is above zero. The count is
shared by every viewer and lives as long as the runner's process. So a lost
``terminal_subscribe`` leaves a viewer without output, a lost
``terminal_unsubscribe`` leaves the output switched on until the runner
restarts, and one unsubscribe too many silences another viewer.

Only a message that certainly reached nobody is sent again. One whose result is
unknown may have been counted: a wrong increment wastes output, a wrong
decrement takes it from somebody.
"""

import asyncio
from collections.abc import Callable, Coroutine
from typing import Any, Protocol

import structlog
from fastapi import WebSocket

from app.services.runner.command_relay import CommandRelayService
from app.services.runner.runner_send import RunnerSend

logger = structlog.get_logger(__name__)

RETRY_SECONDS = 2.0
# Covers the 5 s between a subscriber's attempts and its 5 s handshake limit.
UNSUBSCRIBE_RETRY_LIMIT_SECONDS = 30.0

# The event loop holds tasks only weakly.
_tasks: set[asyncio.Task[Any]] = set()


def _spawn[T](coro: Coroutine[Any, Any, T]) -> asyncio.Task[T]:
    task = asyncio.create_task(coro)
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return task


async def cancel_retries() -> None:
    """End every retry in this process. For shutdown."""
    tasks = list(_tasks)
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


class _Runners(Protocol):
    @property
    def relay(self) -> CommandRelayService: ...

    def get_websocket(self, runner_id: str) -> WebSocket | None: ...


class TerminalSubscription:
    """Counts one viewer in with :meth:`start` and out again with :meth:`stop`."""

    def __init__(
        self,
        runners: _Runners,
        runner_id: str,
        on_counted: Callable[[], Coroutine[Any, Any, None]] | None = None,
    ) -> None:
        """``on_counted`` runs in the background until the viewer leaves."""
        self._runners = runners
        self._runner_id = runner_id
        self._on_counted = on_counted
        self._follow_up: asyncio.Task[None] | None = None
        self._left = asyncio.Event()
        self._counted = False
        # The runner's socket when the subscribe went out.
        self._socket: WebSocket | None = None

    @property
    def counted(self) -> bool:
        """Whether the runner counts this viewer."""
        return self._counted

    async def start(self) -> None:
        """Subscribe, once now and then in the background until it arrives.

        Returns after the first attempt, so that what the caller sends next
        comes after it. A runner that is not connected here is retried too.
        """
        # A cancelled caller must not cut off an attempt and lose its result.
        if await asyncio.shield(_spawn(self._subscribe())) is RunnerSend.NOT_CONNECTED:
            _spawn(self._keep_subscribing())

    async def stop(self) -> None:
        """Unsubscribe if the subscribe arrived. Safe to call twice.

        An attempt to subscribe that is still under way finishes, and takes
        itself back if it arrived.
        """
        self._left.set()
        if self._follow_up:
            self._follow_up.cancel()
        if self._counted:
            self._counted = False
            await asyncio.shield(_spawn(self._unsubscribe()))

    async def _send(self, message_type: str, *, local: bool) -> RunnerSend:
        try:
            return await self._runners.relay.try_send_command_to_runner(
                self._runner_id,
                {"type": message_type, "runner_id": self._runner_id},
                require_local_connection=local,
            )
        except Exception as exc:  # noqa: BLE001 - a viewer's teardown must go on
            logger.warning(
                "terminal_subscription_send_failed",
                runner_id=self._runner_id,
                message_type=message_type,
                error=str(exc),
            )
            return RunnerSend.FAILED

    async def _subscribe(self) -> RunnerSend:
        # Local only: keystrokes need a local runner as well, so a viewer of a
        # runner held elsewhere could watch but not type.
        self._socket = self._runners.get_websocket(self._runner_id)
        sent = await self._send("terminal_subscribe", local=True)
        if sent is RunnerSend.SENT:
            if self._left.is_set():
                await self._unsubscribe()
            else:
                self._counted = True
                if self._on_counted:
                    self._follow_up = _spawn(self._on_counted())
        return sent

    async def _keep_subscribing(self) -> None:
        while True:
            try:
                async with asyncio.timeout(RETRY_SECONDS):
                    await self._left.wait()
                return
            except TimeoutError:
                pass
            if await self._subscribe() is not RunnerSend.NOT_CONNECTED:
                return

    async def _unsubscribe(self) -> None:
        # Not local only: the runner may be connected to another process by now.
        sent = await self._send("terminal_unsubscribe", local=False)
        if sent is RunnerSend.NOT_CONNECTED:
            _spawn(self._keep_unsubscribing())

    async def _keep_unsubscribing(self) -> None:
        try:
            async with asyncio.timeout(UNSUBSCRIBE_RETRY_LIMIT_SECONDS):
                sent = RunnerSend.NOT_CONNECTED
                while sent is RunnerSend.NOT_CONNECTED:
                    await asyncio.sleep(RETRY_SECONDS)
                    if self._runners.get_websocket(self._runner_id) is not self._socket:
                        # A restarted runner counts from zero again, and looks
                        # the same as one that only connected again.
                        logger.info(
                            "terminal_unsubscribe_dropped_runner_reconnected",
                            runner_id=self._runner_id,
                        )
                        return
                    sent = await self._send("terminal_unsubscribe", local=False)
        except TimeoutError:
            logger.warning("terminal_unsubscribe_gave_up", runner_id=self._runner_id)
