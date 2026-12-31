"""The per-target return route of the remote-terminal relay.

``ListenerPool`` owns one Redis pubsub listener per (source socket, target): it
subscribes the target's response channels, asks the runner to forward terminal
output while someone listens (``TerminalSubscription``), routes every frame it
hears through the core's ``route_target_frame``, and tears down what a listener
that died on its own was routing for. It also publishes the remote-only target
frames other replicas' listeners pick up (``publish_target_frame``).
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import structlog

from app.core.redis_pubsub import ReconnectWatch, listen, release_pubsub, subscribe
from app.services.runner.remote_relay.core import RelayCore
from app.services.runner.remote_relay.end import EndCoordinator
from app.services.runner.remote_relay.protocol import CODE_LISTENER_LOST
from app.services.runner.remote_relay.registry import (
    remote_response_channel,
    response_channel,
)
from app.services.runner.remote_relay.state import _SourceSession
from app.services.runner.terminal_subscription import TerminalSubscription

logger = structlog.get_logger(__name__)


class ListenerPool:
    """Pubsub listener lifecycle, publish, and listener-lost (plan D2)."""

    def __init__(self, core: RelayCore, end: EndCoordinator) -> None:
        self.core = core
        self.end = end

    async def publish_target_frame(self, device_id: Any, msg: dict[str, Any]) -> None:
        """Publish a TARGET frame only the remote path consumes.

        Called by ``devices_ws`` on the TARGET's replica for
        ``is_remote_only_target_frame`` frames; the source's replica picks it
        up on ``remote_response_channel``. Never raises into the device loop.
        """
        try:
            redis = await self.core._get_redis()
            await redis.publish(
                remote_response_channel(str(device_id)), json.dumps(msg)
            )
        except Exception as exc:  # noqa: BLE001 - mirror terminal_relay's publish arms
            logger.error(
                "remote_terminal_response_publish_failed",
                target_device_id=str(device_id),
                frame_type=msg.get("type"),
                error=str(exc),
            )

    async def _ensure_listener(
        self, session: _SourceSession, target_device_id: str
    ) -> None:
        if target_device_id in session.listeners:
            return
        subscriber = await self.core._get_subscriber()
        pubsub = subscriber.pubsub()
        channels = [
            response_channel(target_device_id),
            remote_response_channel(target_device_id),
        ]
        try:
            await subscribe(pubsub, *channels)
        except BaseException:
            await release_pubsub(pubsub)
            raise
        task = asyncio.create_task(
            self._run_listener(session, target_device_id, pubsub)
        )
        session.listeners[target_device_id] = (pubsub, task)
        # The caller sends ``terminal_attach`` next, so the first attempt to
        # subscribe is awaited here.
        subscription = TerminalSubscription(session.manager, target_device_id)
        session.subscriptions[target_device_id] = subscription
        await subscription.start()
        logger.info(
            "remote_terminal_listener_started",
            source_device_id=session.device_id,
            target_device_id=target_device_id,
            channels=channels,
        )

    async def _stop_listener(
        self, session: _SourceSession, target_device_id: str
    ) -> None:
        entry = session.listeners.pop(target_device_id, None)
        if entry is None:
            return
        pubsub, task = entry
        # Taken now: a new listener for this target may start while this one ends.
        subscription = session.subscriptions.pop(target_device_id, None)
        if task is asyncio.current_task():
            # Reached from inside the listener itself (a ``terminal_exit`` on
            # the socket's last attachment to this target). Finish routing
            # this frame; a sibling task cancels and closes us right after.
            self.core.spawn_background(
                self._finish_listener(pubsub, task, subscription)
            )
            return
        await self._finish_listener(pubsub, task, subscription)

    async def _finish_listener(
        self,
        pubsub: Any,
        task: asyncio.Task[None],
        subscription: TerminalSubscription | None,
    ) -> None:
        task.cancel()
        # Wait for the task to actually leave ``pubsub.listen()`` before this
        # coroutine drives the same PubSub: two coroutines on one pubsub
        # connection desynchronise its reply stream.
        try:
            await asyncio.gather(task, return_exceptions=True)
        finally:
            await release_pubsub(pubsub)
            if subscription is not None:
                await subscription.stop()

    async def _run_listener(
        self, session: _SourceSession, target_device_id: str, pubsub: Any
    ) -> None:
        watch = ReconnectWatch()
        try:
            async for message in listen(pubsub):
                if watch.reconnected(message):
                    # Terminal output may have been missed. Ending here tells the
                    # source its route is lost.
                    logger.warning(
                        "remote_terminal_listener_reconnected",
                        source_device_id=session.device_id,
                        target_device_id=target_device_id,
                    )
                    break
                if message.get("type") != "message":
                    continue
                try:
                    data = message["data"]
                    if isinstance(data, bytes | bytearray):
                        data = data.decode("utf-8")
                    frame = json.loads(data)
                    if isinstance(frame, dict):
                        await self.core.route_target_frame(
                            session, target_device_id, frame
                        )
                except Exception as exc:  # noqa: BLE001 - one bad frame must not end the route
                    logger.error(
                        "remote_terminal_route_failed",
                        source_device_id=session.device_id,
                        target_device_id=target_device_id,
                        error=str(exc),
                    )
        except asyncio.CancelledError:
            logger.info(
                "remote_terminal_listener_cancelled",
                source_device_id=session.device_id,
                target_device_id=target_device_id,
            )
            raise
        except Exception as exc:  # noqa: BLE001 - mirror terminal_relay's listener arms
            logger.error(
                "remote_terminal_listener_error",
                source_device_id=session.device_id,
                target_device_id=target_device_id,
                error=str(exc),
            )
        finally:
            # A listener that ends on its own (the pubsub died) must not leave
            # its registration behind, its pubsub open, or — worse — its
            # attachments registered with no return route: the source would
            # keep sending input into a route that answers nothing. When
            # ``_stop_listener`` ended us, it already popped the entry and
            # its finisher closes the pubsub after we have left ``listen()``.
            entry = session.listeners.get(target_device_id)
            if entry is not None and entry[1] is asyncio.current_task():
                session.listeners.pop(target_device_id, None)
                await self._listener_lost(session, target_device_id, pubsub)

    async def _listener_lost(
        self, session: _SourceSession, target_device_id: str, pubsub: Any
    ) -> None:
        """Tear down what a self-terminated listener was routing for.

        The entry is already popped, so ``_drop_attachment``'s own
        ``_stop_listener`` is a no-op here and the runner-side subscription is
        ended explicitly.

        Ends in flight to that target are answered FIRST, typed
        ``listener_lost``: their reply can no longer reach this socket, so
        waiting out the end TTL would only delay the same UNKNOWN verdict.
        """
        subscription = session.subscriptions.pop(target_device_id, None)
        try:
            await self.end._settle_pending_ends_on_target(
                session,
                target_device_id,
                code=CODE_LISTENER_LOST,
                message="return route to the target was lost; the end's outcome is unknown",
            )
            for att in list(session.grants.values()):
                if att.target_device_id != target_device_id:
                    continue
                await self.core._evict(
                    session,
                    att,
                    code=CODE_LISTENER_LOST,
                    message="return route to the target was lost",
                )
        finally:
            await release_pubsub(pubsub)
            if subscription is not None:
                await subscription.stop()
