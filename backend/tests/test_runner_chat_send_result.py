"""Chat routes say what became of a message, so nobody repeats a delivered one."""

from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import HTTPException, WebSocketDisconnect

from app.api.v1.endpoints import runner_chat, runner_chat_ws
from app.services.runner.runner_send import RunnerSend

RUNNER = uuid4()
USER: Any = SimpleNamespace(id=uuid4())

pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.parametrize(
        ("sent", "message"),
        [
            (RunnerSend.NOT_CONNECTED, "Runner is not connected."),
            (RunnerSend.REDIS_UNREACHABLE, "The runner cannot be reached right now."),
            (RunnerSend.FAILED, "This may not have reached the runner."),
        ],
    ),
]


def use_manager(monkeypatch: pytest.MonkeyPatch, endpoint: Any, sent: Any) -> None:
    manager = AsyncMock()
    manager.is_connected = MagicMock(return_value=True)
    manager.try_send_chat.return_value = sent
    monkeypatch.setattr(endpoint, "get_redis", AsyncMock())
    monkeypatch.setattr(
        endpoint, "get_runner_websocket_manager", AsyncMock(return_value=manager)
    )


async def test_the_chat_page_is_told(
    monkeypatch: pytest.MonkeyPatch, sent: RunnerSend, message: str
) -> None:
    use_manager(monkeypatch, runner_chat_ws, sent)
    monkeypatch.setattr(
        runner_chat_ws, "get_current_user_from_ws", AsyncMock(return_value=USER)
    )
    found = MagicMock()
    found.scalar_one_or_none.return_value = SimpleNamespace(user_id=USER.id)
    db = MagicMock()
    db.return_value.__aenter__ = AsyncMock(
        return_value=SimpleNamespace(execute=AsyncMock(return_value=found))
    )
    db.return_value.__aexit__ = AsyncMock(return_value=None)
    monkeypatch.setattr(runner_chat_ws, "AsyncSessionLocal", db)
    socket = AsyncMock(cookies={}, query_params={"token": "t"})
    socket.receive_json.side_effect = [
        {"type": "chat_message", "content": "hi"},
        WebSocketDisconnect(code=1000),
    ]

    await runner_chat_ws.websocket_runner_chat_endpoint(socket, RUNNER)

    assert socket.send_json.await_args.args[0] == {"type": "error", "message": message}


@pytest.mark.parametrize("route", ["message", "list", "create"])
async def test_the_rest_caller_is_told(
    monkeypatch: pytest.MonkeyPatch, sent: RunnerSend, message: str, route: str
) -> None:
    use_manager(monkeypatch, runner_chat, sent)
    monkeypatch.setattr(runner_chat, "_verify_runner_ownership", AsyncMock())
    db = MagicMock()
    calls = {
        "message": lambda: runner_chat.send_chat_message(
            RUNNER, runner_chat.ChatMessageBody(content="hi", task_run_id="1"), USER, db
        ),
        "list": lambda: runner_chat.list_running_tasks(RUNNER, USER, db),
        "create": lambda: runner_chat.create_chat_session(
            RUNNER, runner_chat.CreateChatBody(), USER, db
        ),
    }

    with pytest.raises(HTTPException) as refused:
        await calls[route]()

    assert (refused.value.status_code, refused.value.detail) == (503, message)
