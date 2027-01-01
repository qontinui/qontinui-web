"""Domain logic of the design reference library (``design_refs`` schema).

Plan ``2026-11-13-design-reference-library-stores-described-web-examples-for-any-project-to-query``,
Phase 1. The routes live in ``app/api/v1/endpoints/design_refs``. Each module
holds one responsibility; import from the module, this package re-exports
nothing. No module here commits: the route that owns the request does.

* ``access`` — the operator gate, refusals, and the correction-log row.
* ``sites`` — domains, the holdout split and who may see a site.
* ``blobs`` — blob keys, and deleting the objects behind them.
* ``capture_jobs`` — what may be captured, and every write to a capture job.
* ``search`` — the search read: the candidates it may serve, and their ranking.
* ``examples`` — the other agent reads: one example, style and reference ranking.
* ``judgements`` — the judgements a caller may see, and the correlation report.
* ``takedown`` — the takedown, whole: it is one transaction.
"""
