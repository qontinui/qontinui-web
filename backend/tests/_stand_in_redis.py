"""A Redis server small enough to run inside a test: pub/sub, PING and nothing else.

Connection-pool tests need the real ``redis.asyncio`` client talking to a real
socket, because the pool's accounting is the thing under test. The suite runs
with ``REDIS_ENABLED=false``, so this speaks just enough RESP2 for a client to
connect, subscribe, be health-checked and receive a published message.
"""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager


def _bulk(text: str) -> bytes:
    data = text.encode()
    return b"$%d\r\n%s\r\n" % (len(data), data)


class StandInRedis:
    def __init__(self) -> None:
        self.url = ""
        self._subscribers: dict[str, set[asyncio.StreamWriter]] = {}
        self._writers: set[asyncio.StreamWriter] = set()

    def subscriber_count(self, channel: str) -> int:
        return len(self._subscribers.get(channel, ()))

    async def publish(self, channel: str, message: str) -> int:
        writers = list(self._subscribers.get(channel, ()))
        for writer in writers:
            writer.write(
                b"*3\r\n" + b"".join(map(_bulk, ("message", channel, message)))
            )
            await writer.drain()
        return len(writers)

    async def serve(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        self._writers.add(writer)
        subscribed: set[str] = set()
        try:
            while header := await reader.readline():
                args = []
                for _ in range(int(header[1:])):
                    size = int((await reader.readline())[1:])
                    args.append((await reader.readexactly(size + 2))[:-2].decode())
                command, names = args[0].upper(), args[1:]
                if command in ("SUBSCRIBE", "UNSUBSCRIBE"):
                    for name in names:
                        if command == "SUBSCRIBE":
                            subscribed.add(name)
                            self._subscribers.setdefault(name, set()).add(writer)
                        else:
                            subscribed.discard(name)
                            self._subscribers.get(name, set()).discard(writer)
                        writer.write(
                            b"*3\r\n"
                            + _bulk(command.lower())
                            + _bulk(name)
                            + b":%d\r\n" % len(subscribed)
                        )
                elif command == "PING":
                    # A subscribed connection answers PING as a pub/sub push.
                    writer.write(
                        b"*2\r\n" + _bulk("pong") + _bulk(names[0] if names else "")
                        if subscribed
                        else b"+PONG\r\n"
                    )
                else:
                    writer.write(b"+OK\r\n")
                await writer.drain()
        except (ConnectionError, asyncio.IncompleteReadError):
            pass
        finally:
            for name in subscribed:
                self._subscribers[name].discard(writer)
            self._writers.discard(writer)
            writer.close()


@asynccontextmanager
async def stand_in_redis() -> AsyncIterator[StandInRedis]:
    redis = StandInRedis()
    server = await asyncio.start_server(redis.serve, "127.0.0.1", 0)
    redis.url = f"redis://127.0.0.1:{server.sockets[0].getsockname()[1]}/0"
    try:
        yield redis
    finally:
        server.close()
        for writer in list(redis._writers):
            writer.close()
