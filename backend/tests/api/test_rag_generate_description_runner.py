"""``POST /rag/{project_id}/generate-description`` with a connected runner."""

import asyncio
from unittest.mock import AsyncMock
from uuid import uuid4

from app.api.v1.endpoints import rag_builder
from app.models.device_connection import DeviceConnection


def test_reports_the_connected_runner_by_its_device_id(monkeypatch):
    device_id = uuid4()
    monkeypatch.setattr(rag_builder, "check_project_access", AsyncMock())
    # A real model instance, so reading an attribute it does not have raises.
    monkeypatch.setattr(
        rag_builder,
        "get_active_session_for_project",
        AsyncMock(return_value=DeviceConnection(device_id=device_id)),
    )

    body = asyncio.run(
        rag_builder.generate_description(
            db=AsyncMock(),
            project_id=uuid4(),
            request=rag_builder.GenerateDescriptionRequest.model_construct(
                use_runner=True
            ),
            current_user=AsyncMock(),
        )
    )

    assert body["runner_connected"] is True
    assert body["runner_id"] == str(device_id)
