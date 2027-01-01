"""Who is calling, and how a refusal and a correction are written.

The shared rules of the routes and the services: the operator gate, the typed
refusal body, the actor recorded on a row, and the correction-log row.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import HTTPException, status

from app.models.design_refs import Correction
from app.services.memory_principal import MemoryPrincipal


def _refusal(status_code: int, error: str, message: str, **extra: Any) -> HTTPException:
    return HTTPException(
        status_code=status_code, detail={"error": error, "message": message, **extra}
    )


def _not_found(what: str) -> HTTPException:
    return _refusal(
        status.HTTP_404_NOT_FOUND,
        f"{what}_not_found",
        f"This tenant has no {what.replace('_', ' ')} with that id.",
    )


def is_operator(principal: MemoryPrincipal) -> bool:
    return principal.actor == "operator"


def require_operator(principal: MemoryPrincipal, action: str) -> None:
    """The operator gate: a human session of the owning tenant."""
    if not is_operator(principal):
        raise _refusal(
            status.HTTP_403_FORBIDDEN,
            "operator_required",
            f"Only an operator's session may {action}; a device or service "
            "credential cannot.",
        )


def _actor_id(principal: MemoryPrincipal) -> str:
    if principal.user_id is not None:
        return f"{principal.actor}:{principal.user_id}"
    if principal.device_id is not None:
        return f"{principal.actor}:device:{principal.device_id}"
    return principal.actor


def _correction(
    tenant_id: UUID,
    principal: MemoryPrincipal,
    target_kind: str,
    target_id: UUID,
    field: str,
    before: Any,
    after: Any,
) -> Correction:
    return Correction(
        tenant_id=tenant_id,
        target_kind=target_kind,
        target_id=target_id,
        field=field,
        from_value=before,
        to_value=after,
        actor_kind="operator" if is_operator(principal) else "ai",
        actor_id=_actor_id(principal),
    )
