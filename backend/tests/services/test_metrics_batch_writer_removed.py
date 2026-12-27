"""The metrics batch writer is deleted, not repaired.

Plan 2026-12-07-residual-defects-found-while-authoring-the-in-house-follow-ups,
Phase 5, precheck arm: once the retired download counter (the only caller of
``track_event``) and the metrics middleware's recording arm (the only caller of
``track_api_call``, which never ran) are gone, nothing writes into the batch, so
there is no buffer left for a failed flush to keep and retry.
"""

import inspect

import app.main
import app.middleware.metrics_middleware as metrics_middleware
from app.services.metrics_service import MetricsService, metrics_service

BATCH_WRITER = ("track_api_call", "track_event", "_flush_batch", "force_flush")


def test_the_metrics_service_has_no_batch_writer() -> None:
    assert [name for name in BATCH_WRITER if hasattr(MetricsService, name)] == []
    assert not hasattr(metrics_service, "_batch_buffer")


def test_nothing_flushes_metrics_at_shutdown() -> None:
    assert "metrics_service" not in inspect.getsource(app.main.shutdown_event)


def test_the_pool_sampler_records_no_metrics() -> None:
    assert not hasattr(metrics_middleware, "metrics_service")
    assert not hasattr(metrics_middleware, "MetricsMiddleware")
    assert hasattr(metrics_middleware, "DbPoolSamplerMiddleware")
