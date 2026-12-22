"""Per-handshake counter of which carrier delivered a WebSocket bearer.

Metric: ``ws_auth_carrier{route,carrier}`` — one increment per WebSocket
handshake, labelled with the route's path TEMPLATE (``/api/v1/ws/projects/
{project_id}/sync``, never the concrete URL) and the carrier the token rode
(``header`` | ``subprotocol`` | ``cookie`` | ``query`` | ``none``). The token
value is never recorded.

The backend has no Prometheus registry (see ``app.core.db_pool_metrics``):
its operational metric surface is structured logging plus polled endpoints.
So the counter follows that idiom — an in-process tally readable through
:func:`ws_auth_carrier_counts`, and one ``ws_auth_carrier`` structlog event
per handshake that a log-based metric can count across instances. The
point of the series is to watch the ``query`` carrier drain to zero before
the ``?token=`` fallback is deleted.
"""

import threading
from typing import Literal

import structlog

logger = structlog.get_logger(__name__)

#: The metric (and structlog event) name.
WS_AUTH_CARRIER_METRIC = "ws_auth_carrier"

WsAuthCarrier = Literal["header", "subprotocol", "cookie", "query", "none"]

_lock = threading.Lock()
_counts: dict[tuple[str, str], int] = {}


def record_ws_auth_carrier(route: str, carrier: WsAuthCarrier) -> None:
    """Count one handshake for ``(route, carrier)`` and log it."""
    with _lock:
        key = (route, carrier)
        _counts[key] = _counts.get(key, 0) + 1
    logger.info(WS_AUTH_CARRIER_METRIC, route=route, carrier=carrier)


def ws_auth_carrier_counts() -> dict[tuple[str, str], int]:
    """Snapshot of the counter, keyed by ``(route, carrier)``."""
    with _lock:
        return dict(_counts)


def reset_ws_auth_carrier_counts() -> None:
    """Zero the counter (tests)."""
    with _lock:
        _counts.clear()
