"""The metrics service is deleted, not repaired.

Its batch writer lost its last caller, and then its reads lost theirs: every
figure they returned came from ``auth.usage_metrics``, which nothing writes.
"""

import importlib.util
import inspect

import app.main
import app.middleware.metrics_middleware as metrics_middleware


def test_the_metrics_service_module_is_gone() -> None:
    assert importlib.util.find_spec("app.services.auth_analytics_service"), "control"
    assert importlib.util.find_spec("app.services.metrics_service") is None


def test_nothing_flushes_metrics_at_shutdown() -> None:
    assert "metrics_service" not in inspect.getsource(app.main.shutdown_event)


def test_the_pool_sampler_records_no_metrics() -> None:
    assert not hasattr(metrics_middleware, "metrics_service")
    assert not hasattr(metrics_middleware, "MetricsMiddleware")
    assert hasattr(metrics_middleware, "DbPoolSamplerMiddleware")
