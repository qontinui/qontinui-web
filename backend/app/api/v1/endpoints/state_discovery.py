"""
State discovery from UI Bridge render logs.

One route: it sends the render logs in the request to the caller's connected
runner and returns the states found. It reads and stores no session data.
"""

from enum import StrEnum
from typing import Any
from uuid import UUID, uuid4

import structlog
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from qontinui_schemas.commands.state_machine import (
    DiscoverUIBridgeRequest,
    DiscoverUIBridgeResponse,
)
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db, get_current_active_user_async
from app.config.redis_config import get_redis
from app.models.user import User
from app.services.runner import (
    dispatch_or_http_error,
    resolve_runner_for_request,
)
from app.services.runner_websocket_manager import get_runner_websocket_manager

logger = structlog.get_logger(__name__)

router = APIRouter()


# =============================================================================
# UI Bridge State Discovery (Discovery Only - No Persistence)
# =============================================================================


class UIBridgeDiscoveryStrategy(StrEnum):
    """Discovery strategy options."""

    AUTO = "auto"
    FINGERPRINT = "fingerprint"


class UIBridgeDiscoverRequest(BaseModel):
    """Request for UI Bridge state discovery (no persistence)."""

    renders: list[dict] = Field(
        default_factory=list, description="List of render log entries to analyze"
    )
    include_html_ids: bool = Field(
        default=False, description="Whether to include HTML id attributes"
    )
    cooccurrence_export: dict | None = Field(
        default=None,
        description="Co-occurrence export with fingerprint data for enhanced discovery",
    )
    strategy: UIBridgeDiscoveryStrategy = Field(
        default=UIBridgeDiscoveryStrategy.AUTO,
        description="Discovery strategy: auto or fingerprint",
    )


class UIBridgeDiscoveredState(BaseModel):
    """A discovered state from UI Bridge analysis."""

    id: str
    name: str
    state_image_ids: list[str] = Field(alias="element_ids")
    screenshot_ids: list[str] = Field(alias="render_ids")
    confidence: float
    position_zone: str | None = None
    landmark_context: str | None = None
    is_global: bool = False
    is_modal: bool = False

    model_config = {"populate_by_name": True}


class UIBridgeDiscoveredElement(BaseModel):
    """A discovered element from UI Bridge analysis."""

    id: str
    name: str
    type: str = Field(alias="element_type")
    render_ids: list[str]
    fingerprint_hash: str | None = None
    position_zone: str | None = None

    model_config = {"populate_by_name": True}


class UIBridgeDiscoveryResponse(BaseModel):
    """Response from UI Bridge state discovery."""

    states: list[UIBridgeDiscoveredState]
    elements: list[UIBridgeDiscoveredElement]
    element_to_renders: dict[str, list[str]]
    render_count: int
    unique_element_count: int
    strategy_used: str
    strategy_metadata: dict = Field(default_factory=dict)


_UI_BRIDGE_DISCOVER_ENDPOINT = "/api/v1/state-discovery/ui-bridge/discover-states"


@router.post(
    "/ui-bridge/discover-states",
    response_model=UIBridgeDiscoveryResponse,
    status_code=status.HTTP_200_OK,
)
async def discover_ui_bridge_states(
    request: UIBridgeDiscoverRequest,
    runner_id: UUID | None = None,
    current_user: User = Depends(get_current_active_user_async),
    db: AsyncSession = Depends(get_async_db),
) -> Any:
    """
    Discover states from UI Bridge render logs (no persistence).

    This endpoint dispatches the discovery work to the user's currently-
    connected qontinui-runner over the existing
    ``runner_command_ws`` WebSocket relay (command
    ``state_machine.discover_ui_bridge``). The runner runs
    ``qontinui.discovery.state_discovery.StateDiscoveryService`` against
    the supplied render-log entries and returns the discovered states +
    elements; web does not persist anything.

    **Strategies:**
    - ``auto`` (default): fingerprint strategy with ID fallback.
    - ``fingerprint``: enhanced discovery with element fingerprints.

    For fingerprint discovery, provide ``cooccurrence_export`` with
    fingerprint data.

    **Runner selection:**

    - If ``?runner_id=<uuid>`` is provided, that runner is used (must
      belong to the current user).
    - Otherwise the user's most-recently-heartbeat-active connected
      runner is selected.
    - If no runner is connected, the endpoint returns 503 with the
      ``no_runner_connected`` envelope.
    """
    redis = await get_redis()
    manager = await get_runner_websocket_manager(redis)

    runner = await resolve_runner_for_request(
        runner_id, current_user.id, db, manager, _UI_BRIDGE_DISCOVER_ENDPOINT
    )

    request_id = uuid4()
    cmd = DiscoverUIBridgeRequest(
        request_id=request_id,
        project_id=None,
        renders=request.renders,
        include_html_ids=request.include_html_ids,
        cooccurrence_export=request.cooccurrence_export,
        strategy=request.strategy.value,
    ).model_dump(mode="json")

    logger.info(
        "ui_bridge_discover_dispatch",
        runner_id=str(runner.id),
        request_id=str(request_id),
        render_count=len(request.renders),
        strategy=request.strategy.value,
        has_cooccurrence_export=request.cooccurrence_export is not None,
    )

    raw_response = await dispatch_or_http_error(
        manager,
        runner,
        cmd,
        request_id,
        _UI_BRIDGE_DISCOVER_ENDPOINT,
        30.0,
        "ui_bridge_discover",
        log=logger,
    )

    if raw_response.get("error"):
        logger.error(
            "ui_bridge_discover_runner_error",
            runner_id=str(runner.id),
            request_id=str(request_id),
            error=raw_response.get("error"),
            message=raw_response.get("message"),
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail={
                "error": "runner_error",
                "runner_error": raw_response.get("error"),
                "message": raw_response.get("message") or "Runner returned an error.",
            },
        )

    response = DiscoverUIBridgeResponse.model_validate(raw_response)

    logger.info(
        "ui_bridge_discover_completed",
        runner_id=str(runner.id),
        request_id=str(request_id),
        states_found=len(response.states),
        elements_found=len(response.elements),
        strategy_used=response.strategy_used,
    )

    states = [UIBridgeDiscoveredState.model_validate(s) for s in response.states]
    elements = [UIBridgeDiscoveredElement.model_validate(e) for e in response.elements]

    return UIBridgeDiscoveryResponse(
        states=states,
        elements=elements,
        element_to_renders=response.element_to_renders,
        render_count=response.render_count,
        unique_element_count=response.unique_element_count,
        strategy_used=response.strategy_used,
        strategy_metadata=response.strategy_metadata,
    )
