"""The verified identity every memory operation is bound to."""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID


@dataclass(frozen=True)
class MemoryPrincipal:
    """The server-side identity every memory operation is bound to.

    ``user_id`` and ``device_id`` are the orthogonal PROVENANCE facets of
    plan ``2026-08-06-user-and-device-facets-on-memories-and-findings``
    (§4.1). Both are derived by the router's ``get_memory_tenant``, from
    verified credentials, exactly as ``tenant_id`` already is — and for the
    same reason: a self-declared
    attribution is not an attribution. Neither is ever read from a request
    body, and ``MemoryRecordIn`` / ``MemoryQueryRequest`` deliberately do
    not declare them (§6 requirement 5b; both are ``extra="forbid"``, so an
    attempt is a 422).

    Both are OPTIONAL and a missing one is never an error. A caller with no
    device identity — an operator bearer, a service token minted before
    coord carried the claim, CI — writes NULLs and the row is simply less
    filterable. Rejecting the write instead would be worse: a memory that
    fails to save is worse than one that is coarsely scoped (§4.1 item 3).

    Both columns are FKs, so "optional" has to mean *resolvable or NULL*,
    never *dangling*: an id that names no row would abort the INSERT with
    a ``ForeignKeyViolation``, which is the same rejected write by another
    name. Two mechanisms keep that from happening, and they are not
    redundant. :func:`~app.api.v1.endpoints.memory._existing_provenance` resolves the COORD-SERVICE
    arm's ``user_id`` up front (its ``device_id`` is left to the insert
    side; that function's docstring says why) — a diagnostic, because that arm is the one whose
    ids could be systematically from the wrong keyspace, and a per-request
    warning is how that stays visible.
    :func:`~app.services.memory_write._write_degrading_dangling_provenance` then wraps every insert
    in a savepoint and retries unattributed on a provenance FK violation —
    the guarantee itself, covering every arm (including the device arm's
    unresolved ``device_id``) and the raced deletion no pre-check can see.
    The DELETE side is the FKs' own ``ON DELETE SET NULL``
    (migration ``provfacets_01``), which also keeps a referenced row's
    removal from wedging coord's device GC.
    """

    tenant_id: UUID
    device_id: UUID | None
    actor: str  # "device" | "coord_service" | "operator"
    # The human this operation is attributed to (``auth.users.id``).
    # Defaulted so no construction site is obliged to resolve a user it
    # does not have.
    user_id: UUID | None = None
