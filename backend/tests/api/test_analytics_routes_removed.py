"""The usage analytics routes are gone with the ``/analytics`` page.

Nothing linked to the page, and nothing else read the routes.
"""

import pytest
from fastapi.testclient import TestClient

#: A live route under another router whose path also contains ``analytics``.
CONTROL_PATH = "/api/v1/execution/analytics/trends"


@pytest.mark.parametrize("name", ["usage", "summary", "metrics"])
def test_the_analytics_route_is_gone(test_client: TestClient, name: str) -> None:
    served = {
        getattr(route, "path", None) for route in getattr(test_client.app, "routes", [])
    }
    assert CONTROL_PATH in served, f"control: {CONTROL_PATH} is not served"
    assert f"/api/v1/analytics/{name}" not in served

    response = test_client.get(f"/api/v1/analytics/{name}")

    assert response.status_code == 404, response.text
