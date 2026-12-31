"""The first-party download counter route is gone.

Plan ``2026-12-07-google-analytics-runs-on-token-bearing-qontinui-io-pages``
Phase 2 deletes ``POST /api/v1/analytics/download``, whose only caller was
the download page. It queued the referrer, timezone, screen size and UTM tags
the page sent, plus an anonymized IP, an unsalted hash of the IP, a
city-level geolocation and an OS and browser family, as a ``runner_download``
metric. The row carried ``user_id=None`` into a NOT NULL column, so no row was
ever stored. The route must answer 404 rather than accept a body. Before the
deletion it answered 200 to every POST, because the handler and the batch
flush both swallowed every exception.
"""

from fastapi.testclient import TestClient

#: A live route. If it is missing, the routers are not mounted and a 404 for the
#: deleted route proves nothing about that route.
CONTROL_PATH = "/api/v1/execution/analytics/trends"


def test_the_download_counter_route_is_gone(test_client: TestClient) -> None:
    served = {
        getattr(route, "path", None) for route in getattr(test_client.app, "routes", [])
    }
    assert CONTROL_PATH in served, f"control: {CONTROL_PATH} is not served"

    response = test_client.post("/api/v1/analytics/download", json={})

    assert response.status_code == 404, response.text
