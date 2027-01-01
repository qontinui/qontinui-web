"""The design reference library API — ``/api/v1/design-refs``.

Phase 1 of plan
``2026-11-13-design-reference-library-stores-described-web-examples-for-any-project-to-query``
(with the Phase 1b store routes folded in). The tables are in
``app/models/design_refs.py``; the shared logic is in the package
``app/services/design_refs``. Each route module registers on its own strict
router (an unknown query key is a 422) and this package includes them all;
``_deps`` holds who may call and what they share. Nothing is re-exported.
"""

from __future__ import annotations

from fastapi import APIRouter

from app.api.strict_query import StrictQueryRoute

from .agent_reads import router as _agent_reads_router
from .capture_jobs import router as _capture_jobs_router
from .captures import router as _captures_router
from .judgements import router as _judgements_router
from .principles import router as _principles_router
from .records import router as _records_router
from .takedown import router as _takedown_router
from .vocab import router as _vocab_router

router = APIRouter(route_class=StrictQueryRoute)


# ops_split include list (D2): one domain router per line, ordered by the
# domain's first route line. Managed by backend/restructure/ops_split.py.
router.include_router(_captures_router)  # ops_split order=488
router.include_router(_records_router)  # ops_split order=737
router.include_router(_capture_jobs_router)  # ops_split order=1615
router.include_router(_agent_reads_router)  # ops_split order=1748
router.include_router(_judgements_router)  # ops_split order=1822
router.include_router(_principles_router)  # ops_split order=2081
router.include_router(_takedown_router)  # ops_split order=2411
router.include_router(_vocab_router)  # ops_split order=2476
