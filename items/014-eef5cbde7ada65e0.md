# Item 14: `eef5cbde7ada65e0` (conflict)

Both sides changed this place.

- File: `backend/app/services/runner/command_relay.py`, line 311 of the result
- Plan of the lane side: `2026-12-24-web-pages-name-the-real-cause`
- Released commit `1f0f6751154834cd6a9e37d7aad344c2a525a25a`, now `ae644135c5c1305dea36bab4f6d2be173ef4f451`
- The other side was written by:
- `25e7de8ffbe6` fix: give Redis subscriptions their own pool, and stop losing events (plan 2026-12-26-web-redis-subscribers-share-the-command-pool-and-drop-events-while-idle), landed

## Message of the lane commit

```
fix(web): the runner proxy says who failed and whether the request arrived

An error answer from a runner is marked `X-Qontinui-Refusal-Origin: runner`,
and the proxy's own answers are marked `web`. The value a runner sends is
dropped, on both arms.

Every answer the proxy decides itself now carries a typed refusal, the id of
the HTTP request and `reached_runner` (yes, no or unknown), beside the same
`detail` text as before. The 404 for a device the caller does not own has no
`reached_runner`. When a write may have arrived, the refusal says to check whether
the change was applied before a retry.

A failure of Redis under the relay is a typed 502 that says whether the
request can have been sent, where it was an unexpected 500. The
saved-session-list capture names it too. The log lines of the relay service keep
the id of the HTTP request and call the id of the frame `dispatch_id`.

The setting is called "Backend Connection", as in the Runner.

Plan: 2026-12-24-web-pages-name-the-real-cause phases: 3
Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
Session-Id: c4b550b5-e9a4-4113-a760-5855d38788ef
Session-Name: resume-unit-dcf5f9f1-152fdcde
Rebased-By: ba5d6c18-a4c8-474e-98ce-56c87ba65b52
Rebased-By: 2ffb2ea1-d263-4ba6-89ec-d0c92eac4db8
Rebased-By: bb6fa6d0-7f50-4bbb-841d-d71cd2e612d7

```

## Before (what both sides started from)

```
            raise RunnerCommandTimeoutError(runner_id, request_id, timeout_s)
```

## Landed (the default branch)

```
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise TimeoutError
                    # Poll with a 1s cap so cancellation is responsive.
                    wait_s = min(1.0, remaining)
                    try:
                        msg = await pubsub.get_message(timeout=wait_s)
                    except RedisConnectionError as e:
                        raise RunnerResponseLostError(
                            runner_id, request_id, timeout_s
                        ) from e
                    if msg is None:
                        continue
                    if msg.get("type") == "subscribe":
                        if confirmed:
                            # Waiting out the timeout for a response that may
                            # already have been missed would only hide that.
                            raise RunnerResponseLostError(
                                runner_id, request_id, timeout_s
                            )
                        confirmed = True
                    if msg.get("type") != "message":
                        continue
                    try:
                        data = msg["data"]
                        if isinstance(data, bytes | bytearray):
                            data = data.decode("utf-8")
                        response = json.loads(data)
                    except (TypeError, ValueError) as e:
                        logger.warning(
                            "dispatch_response_parse_failed",
                            runner_id=runner_id,
                            request_id=request_id,
                            error=str(e),
                        )
                        continue
                    if not isinstance(response, dict):
                        continue
                    if response.get("request_id") == request_id:
                        logger.debug(
                            "dispatch_response_matched",
                            runner_id=runner_id,
                            request_id=request_id,
                        )
                        return response
                    # Mismatched request_id — keep listening; the response is
                    # for some other in-flight dispatcher.
        except RunnerCommandTimeoutError:
            raise
        except TimeoutError as e:
            raise RunnerCommandTimeoutError(runner_id, request_id, timeout_s) from e
```

## Lane (the released commit)

```
            raise RunnerCommandTimeoutError(runner_id, request_id, timeout_s)
        except RunnerCommandTimeoutError:
            # A ``TimeoutError`` is an ``OSError``; this one is not Redis's.
            raise
        except (RedisError, OSError) as e:
            raise RunnerDispatchBusError(
                runner_id,
                request_id,
                may_have_been_sent=may_have_been_sent,
                cause=e,
            ) from e
```

## Resolved (what the closer made of it)

```
                    )
                    raise

>>> from here
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise TimeoutError
                    # Poll with a 1s cap so cancellation is responsive.
                    wait_s = min(1.0, remaining)
                    try:
                        msg = await pubsub.get_message(timeout=wait_s)
                    except RedisConnectionError as e:
                        raise RunnerResponseLostError(
                            runner_id, request_id, timeout_s
                        ) from e
                    if msg is None:
                        continue
                    if msg.get("type") == "subscribe":
                        if confirmed:
                            # Waiting out the timeout for a response that may
                            # already have been missed would only hide that.
                            raise RunnerResponseLostError(
                                runner_id, request_id, timeout_s
                            )
                        confirmed = True
                    if msg.get("type") != "message":
                        continue
                    try:
                        data = msg["data"]
                        if isinstance(data, bytes | bytearray):
                            data = data.decode("utf-8")
                        response = json.loads(data)
                    except (TypeError, ValueError) as e:
                        logger.warning(
                            "dispatch_response_parse_failed",
                            runner_id=runner_id,
                            request_id=request_id,
                            error=str(e),
                        )
                        continue
                    if not isinstance(response, dict):
                        continue
                    if response.get("request_id") == request_id:
                        logger.debug(
                            "dispatch_response_matched",
                            runner_id=runner_id,
                            request_id=request_id,
                        )
                        return response
                    # Mismatched request_id — keep listening; the response is
                    # for some other in-flight dispatcher.
        except RunnerCommandTimeoutError:
            # A ``TimeoutError`` is an ``OSError``; this one is not Redis's.
            raise
        except TimeoutError as e:
            if not may_have_been_sent:
                raise RunnerCommandNotSentError(runner_id, request_id, timeout_s) from e
            if pubsub.connection is None or not pubsub.connection.is_connected:
                # Redis is still away, so a response could not have come through.
                raise RunnerResponseLostError(runner_id, request_id, timeout_s) from e
            raise RunnerCommandTimeoutError(runner_id, request_id, timeout_s) from e
        except (RedisError, OSError) as e:
            raise RunnerDispatchBusError(
                runner_id,
                request_id,
                may_have_been_sent=may_have_been_sent,
                cause=e,
            ) from e
<<< to here
        finally:
            await release_pubsub(pubsub)

```

## Hints for this file

- main: ```timeout_s``, or Redis did not accept the subscription.` (needed 1 times, there 0)
- main: `command may have been sent.` (needed 1 times, there 0)
- original: `whether the command can have left.` (needed 1 times, there 0)
- main: `while subscribing or publishing. If it was publishing, the` (needed 1 times, there 0)
- original: `RunnerDispatchBusError: Redis failed; ``may_have_been_sent`` says` (needed 1 times, there 0)
- main: `f"Redis reconnected during request {self.request_id!s} to runner "` (needed 1 times, there 0)
- main: `f"{self.runner_id!s}; the response may be lost"` (needed 1 times, there 0)
- original: `may_have_been_sent = True` (needed 1 times, there 0)
- main: `redis.exceptions.ConnectionError: Redis dropped the connection` (needed 1 times, there 0)
- main: `"""Raised when Redis reconnected while a dispatch waited for its response.` (needed 1 times, there 0)
- original: `"""Raised when Redis, the bus of a dispatch, fails under it.` (needed 1 times, there 0)
- successor: `# Redis is still away, so a response could not have come through.` (glue: a line neither side wrote)
- successor: ```RunnerCommandTimeoutError``.` (glue: a line neither side wrote)
- successor: ```may_have_been_sent`` says whether the command can have left.` (glue: a line neither side wrote)
- successor: `may_have_been_sent = True` (glue: a line neither side wrote)
- successor: `raise RunnerCommandNotSentError(runner_id, request_id, timeout_s) from e` (glue: a line neither side wrote)
- successor: `raise RunnerResponseLostError(runner_id, request_id, timeout_s) from e` (glue: a line neither side wrote)
- successor: `time, so nothing was sent. A kind of` (glue: a line neither side wrote)
- successor: `RunnerCommandNotSentError: Redis did not accept the subscription in` (glue: a line neither side wrote)
- successor: `RunnerDispatchBusError: Redis failed in any other way;` (glue: a line neither side wrote)
- successor: `f"Redis did not accept a subscription for request {self.request_id!s}; "` (glue: a line neither side wrote)
- successor: `f"The Redis connection was lost during request {self.request_id!s} "` (glue: a line neither side wrote)
- successor: `f"the request was not sent to runner {self.runner_id!s}"` (glue: a line neither side wrote)
- successor: `f"to runner {self.runner_id!s}; the response may be lost"` (glue: a line neither side wrote)
- successor: `if not may_have_been_sent:` (glue: a line neither side wrote)
- successor: `if pubsub.connection is None or not pubsub.connection.is_connected:` (glue: a line neither side wrote)
- successor: `return (` (glue: a line neither side wrote)
- successor: `"""` (glue: a line neither side wrote)
- successor: `"""Raised when Redis did not accept the subscription of a dispatch in time.` (glue: a line neither side wrote)
- successor: `"""Raised when Redis, the bus of a dispatch, fails under it with an error.` (glue: a line neither side wrote)
- successor: `"""Raised when a dispatch lost its Redis connection while it waited.` (glue: a line neither side wrote)
- successor: `A Redis that is away shows as a kind of ``RunnerCommandTimeoutError``` (glue: a line neither side wrote)
- successor: `The command was not published, so the runner did not get it.` (glue: a line neither side wrote)
- successor: `def __str__(self) -> str:` (glue: a line neither side wrote)
- successor: `instead, because the subscriber client keeps trying to reach it.` (glue: a line neither side wrote)
- successor: `class RunnerCommandNotSentError(RunnerCommandTimeoutError):` (glue: a line neither side wrote)
