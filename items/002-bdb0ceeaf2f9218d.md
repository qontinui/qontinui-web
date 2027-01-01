# Item 2: `bdb0ceeaf2f9218d` (outside)

The closer changed this where nothing conflicted. `lane` is what a plain rebase gives, `resolved` what the closer made of it.

- File: `backend/tests/test_ws_auth_failure.py`, line 33 of the result
- Plan of the lane side: `2026-12-30-web-redis-subscribers-ignore-a-reconnect`
- Released commit `bbc483c79dbd9465aae72648461e588bf845f58b`, now `0820995fa896aa31a374131132e307f6f3159496`
- The other side was written by:
- `fc6fe0a1d309` fix: answer an unreadable Cognito key set with a retryable 503 (plan 2026-12-29-cognito-signing-keys-have-a-maximum-age), landed
- `9c19f2ac6467` fix: close a socket as a temporary failure when login cannot be checked (plan 2026-12-26-websocket-auth-temporary-failure-close-code-and-hermetic-test-env), landed

## Message of the lane commit

```
refactor: delete the runner command WebSocket

No client in any repository opens /devices/{id}/command. Its listener,
the frontend registry and the disconnect notice sent to it go with it.
What dispatch_and_wait reads is still published, now under the name
publish_command_response.

The tests of the deleted listener's send errors now run against the chat
relay, which has the same loop.

Plan: 2026-12-30-web-redis-subscribers-ignore-a-reconnect phases: 6

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
Change-Id: I4fe50a284d5d0ac70024741b518ad538f99b8c69
Session-Id: cb7e2097-e8a3-4c5c-9950-5a7503370b14
Session-Name: resume-unit-4bfe5683-plan-and-implement
Rebased-By: cb7e2097-e8a3-4c5c-9950-5a7503370b14


```

## Before, Landed

Not shown for a change outside a conflict.

## Lane (what a plain rebase gives)

```
    runner_command_ws,
```

## Resolved (what the closer made of it)

```
    operations,
    project_sync,
    runner_chat_ws,
>>> from here
<<< to here
    runner_status_ws,
    runner_terminal_ws,
)
```

## Hints for this file

None.
