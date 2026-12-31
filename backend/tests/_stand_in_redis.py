"""A Redis server small enough to run inside a test: pub/sub, PING and a few keys.

Connection-pool tests need the real ``redis.asyncio`` client talking to a real
socket, because the pool's accounting is the thing under test. The suite runs
with ``REDIS_ENABLED=false``, so this speaks just enough RESP2 for a client to
connect, subscribe, publish, be health-checked and receive a message. It can
also restart, drop or ignore new connections before the handshake, and hold a
client's SUBSCRIBE to keep it mid-reconnect. Like the production server, which
saves nothing to disk, it restarts without its keys.
"""

import asyncio
from collections.abc import AsyncIterator, Iterable
from contextlib import asynccontextmanager
from fnmatch import fnmatchcase


def _bulk(text: str) -> bytes:
    data = text.encode()
    return b"$%d\r\n%s\r\n" % (len(data), data)


def _array(texts: Iterable[str]) -> bytes:
    items = [_bulk(text) for text in texts]
    return b"*%d\r\n" % len(items) + b"".join(items)


class StandInRedis:
    def __init__(self) -> None:
        self.url = ""
        self._subscribers: dict[str, set[asyncio.StreamWriter]] = {}
        self._writers: set[asyncio.StreamWriter] = set()
        self._server: asyncio.Server | None = None
        self.connections = 0
        # How many further connections to accept and then drop unanswered.
        self.drop_next = 0
        # How many further connections to accept and then never answer.
        self.ignore_next = 0
        # Clear it to leave every further SUBSCRIBE unanswered until it is set.
        self.accept_subscribe = asyncio.Event()
        self.accept_subscribe.set()
        # What SET and SADD stored. Expiry is not simulated.
        self.keys: dict[str, str] = {}
        self.sets: dict[str, set[str]] = {}

    async def start(self) -> None:
        port = int(self.url.rsplit(":", 1)[1].split("/")[0]) if self.url else 0
        self._server = await asyncio.start_server(self.serve, "127.0.0.1", port)
        port = self._server.sockets[0].getsockname()[1]
        self.url = f"redis://127.0.0.1:{port}/0"

    def stop(self) -> None:
        """Stop listening, drop every client and forget every key.

        ``start`` reuses the port.
        """
        assert self._server is not None
        self.keys.clear()
        self.sets.clear()
        self._server.close()
        for writer in list(self._writers):
            writer.close()

    def subscriber_count(self, channel: str) -> int:
        return len(self._subscribers.get(channel, ()))

    async def publish(self, channel: str, message: str) -> int:
        # A dropped client leaves the set only when its handler next runs.
        writers = [
            writer
            for writer in self._subscribers.get(channel, ())
            if not writer.is_closing()
        ]
        for writer in writers:
            writer.write(
                b"*3\r\n" + b"".join(map(_bulk, ("message", channel, message)))
            )
            await writer.drain()
        return len(writers)

    def _answer_key_command(self, command: str, args: list[str]) -> bytes | None:
        """The reply to a command on a stored key, or ``None`` if it is not one."""
        if command == "SET":
            self.keys[args[0]] = args[1]
            return b"+OK\r\n"
        if command == "GET":
            value = self.keys.get(args[0])
            return b"$-1\r\n" if value is None else _bulk(value)
        if command == "DEL":
            found = [self.keys.pop(key, None) for key in args]
            return b":%d\r\n" % sum(value is not None for value in found)
        if command in ("EXISTS", "EXPIRE"):
            return b":%d\r\n" % (args[0] in self.keys or args[0] in self.sets)
        if command == "KEYS":
            return _array(key for key in self.keys if fnmatchcase(key, args[0]))
        if command == "SADD":
            self.sets.setdefault(args[0], set()).update(args[1:])
            return b":%d\r\n" % len(args[1:])
        if command == "SMEMBERS":
            return _array(self.sets.get(args[0], ()))
        return None

    async def serve(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        self.connections += 1
        if self.drop_next:
            self.drop_next -= 1
            writer.close()
            return
        self._writers.add(writer)
        if self.ignore_next:
            self.ignore_next -= 1
            await reader.read()
            self._writers.discard(writer)
            writer.close()
            return
        subscribed: set[str] = set()
        try:
            while header := await reader.readline():
                args = []
                for _ in range(int(header[1:])):
                    size = int((await reader.readline())[1:])
                    args.append((await reader.readexactly(size + 2))[:-2].decode())
                command, names = args[0].upper(), args[1:]
                if key_reply := self._answer_key_command(command, names):
                    writer.write(key_reply)
                    await writer.drain()
                    continue
                if command == "SUBSCRIBE":
                    await self.accept_subscribe.wait()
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
                elif command == "PUBLISH":
                    writer.write(b":%d\r\n" % await self.publish(*names))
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
    await redis.start()
    try:
        yield redis
    finally:
        redis.stop()
