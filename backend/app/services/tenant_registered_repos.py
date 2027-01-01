"""The caller tenant's registered repositories, out of coord's fleet-wide list.

``GET /coord/canonical-repos`` answers ``{"canonical_repos": [...]}`` with every
tenant's rows, by design. ``GET /api/v1/operations/repos`` must answer
``{"repos": [...]}`` with the caller's rows only. These pure functions do that;
the two coord reads stay in the route (``operations.list_repos``).

**Whose row it is.** A row's ``tenant_id`` stamp decides. A legacy row with no
stamp belongs to the caller only when the caller's own ``/pr-merge/repos`` list
says it OWNS the repository.

**A shape this build cannot read is an error, never a shorter list.** A dropped
row would read as "not registered".

The wire contract is ``RegisteredReposResponse`` in
``frontend/src/components/sessions/types.ts``, pinned from both sides: by
``tests/test_operations_repos_list_contract.py`` here and by
``frontend/src/lib/api/operations/registeredRepos.wire.test.ts``, both over
``tests/fixtures/operations_repos_wire.json``.
"""

from __future__ import annotations

import re
from typing import Any, Final, Literal, get_args
from uuid import UUID

from app.services.coord_tenant_repos import owner_rows

MirrorStatus = Literal["synced", "drifting", "stale", "error", "deleted", "unknown"]
OwnerSource = Literal["registration", "tenant_repos"]

MIRROR_STATUSES: Final[tuple[str, ...]] = get_args(MirrorStatus)
OWNER_SOURCES: Final[tuple[str, ...]] = get_args(OwnerSource)

#: The keys of coord's ``MirrorState`` bag that reach the browser. Any other
#: key, one coord adds later included, stays here.
MIRROR_KEYS: Final = (
    "drift",
    "error",
    "repo_deleted",
    "coord_main_sha",
    "github_main_sha",
    "github_fetched_at",
    "main_relation",
    "fetch_error",
)

_ERROR_TEXT_KEYS: Final = frozenset({"error", "fetch_error"})
_ERROR_TEXT_CHARS: Final = 300

_DRIFTING_RELATIONS: Final = frozenset({"bare_behind", "bare_ahead", "diverged"})
_SYNCED_RELATIONS: Final = frozenset({"equal", "github_only"})

#: A git trace line (``12:34:56.789012 http.c:845 ...``), and the prefixes git
#: gives its own messages. coord joins git's stderr lines with ``"; "`` and puts
#: words of its own before the first (``fetch failed: ... failed: <line>``).
_TRACE_LINE = re.compile(r"(?:^|: )\d{2}:\d{2}:\d{2}\.\d+ ")
_GIT_MESSAGE = re.compile(r"^(?:fatal|error|warning|remote|hint):")


class CoordContractError(ValueError):
    """coord answered 2xx with a body this build cannot read."""


def _repo_slug(row: Any) -> str:
    """``row``'s ``repo``, or :class:`CoordContractError`."""
    if not isinstance(row, dict):
        raise CoordContractError("a row is not an object")
    repo = row.get("repo")
    if not isinstance(repo, str) or not repo:
        raise CoordContractError("a row has no repo")
    return repo


def canonical_rows(payload: Any) -> list[dict[str, Any]]:
    """The rows of coord's ``GET /coord/canonical-repos``."""
    if not isinstance(payload, dict):
        raise CoordContractError("the body is not an object")
    rows = payload.get("canonical_repos")
    if not isinstance(rows, list):
        raise CoordContractError("canonical_repos is not a list")
    for row in rows:
        _repo_slug(row)
        row_tenant(row)
    return rows


def row_tenant(row: dict[str, Any]) -> UUID | None:
    """The tenant a registry row is stamped with; ``None`` when it has none."""
    raw = row.get("tenant_id")
    if raw is None:
        return None
    if isinstance(raw, str):
        try:
            return UUID(raw)
        except ValueError:
            pass
    # The caller is shown this text, and whose row it is cannot be told, so the
    # repository is not named.
    raise CoordContractError("a row has an unreadable tenant_id")


def needs_ownership(rows: list[dict[str, Any]]) -> bool:
    """Whether any row carries no tenant, so only ownership can place it."""
    return any(row_tenant(row) is None for row in rows)


def owned_repo_keys(payload: Any) -> frozenset[str]:
    """The casefolded slugs the caller tenant owns, from ``/pr-merge/repos``.

    Casefolded because coord's two tables are written by different paths. A row
    with no readable ``repo`` is refused rather than skipped: skipping it could
    drop one of the caller's repositories from a 200.
    """
    try:
        owned = owner_rows(payload)
    except ValueError as exc:
        raise CoordContractError(str(exc)) from exc
    return frozenset(_repo_slug(row).casefold() for row in owned)


def _has_text(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def mirror_status(bag: Any) -> MirrorStatus:
    """One status for coord's ``mirror_state`` bag.

    The strongest signal wins, in the order below. ``synced`` needs coord's
    freshness keys, because coord defines a bag without them as UNKNOWN
    freshness, never fresh. ``stale`` is a failed GitHub fetch: coord served the
    refs it already had.
    """
    if not isinstance(bag, dict):
        return "unknown"
    if bag.get("repo_deleted") is True:
        return "deleted"
    if _has_text(bag.get("error")):
        return "error"
    raw_relation = bag.get("main_relation")
    relation = raw_relation if isinstance(raw_relation, str) else None
    if bag.get("drift") is True or relation in _DRIFTING_RELATIONS:
        return "drifting"
    if _has_text(bag.get("fetch_error")):
        return "stale"
    if relation in _SYNCED_RELATIONS and all(
        _has_text(bag.get(key))
        for key in ("coord_main_sha", "github_main_sha", "github_fetched_at")
    ):
        return "synced"
    return "unknown"


def mirror_error_text(text: str) -> str:
    """``text`` without git's trace lines, at most 300 characters plus a note.

    A trace line can itself contain ``"; "``, so what follows one is dropped
    until a segment opens a line of its own.
    """
    kept: list[str] = []
    dropped = 0
    in_trace = False
    for segment in text.split("; "):
        if trace := _TRACE_LINE.search(segment):
            if trace.start() > 0 and not in_trace:
                kept.append(segment[: trace.start()])
            dropped += 1
            in_trace = True
        elif not in_trace or _GIT_MESSAGE.match(segment):
            in_trace = False
            kept.append(segment)
    out = "; ".join(kept)
    if len(out) > _ERROR_TEXT_CHARS:
        out = out[:_ERROR_TEXT_CHARS].rstrip() + "…"
    if dropped:
        lines = "line" if dropped == 1 else "lines"
        out = f"{out} ({dropped} trace {lines} omitted)".lstrip()
    return out


def mirror_view(bag: Any) -> dict[str, Any] | None:
    """The part of coord's bag the browser gets; ``None`` when there is none."""
    if not isinstance(bag, dict):
        return None
    return {
        key: mirror_error_text(bag[key])
        if key in _ERROR_TEXT_KEYS and isinstance(bag[key], str)
        else bag[key]
        for key in MIRROR_KEYS
        if key in bag
    }


def tenant_registered_repos(
    rows: list[dict[str, Any]], tenant_id: UUID, owned: frozenset[str] | None
) -> list[dict[str, Any]]:
    """The caller tenant's rows of ``rows``, in coord's order, in wire shape.

    ``owned`` is ``None`` only when ownership was not read, which is allowed
    only while every row carries a tenant (:func:`needs_ownership`).
    """
    out: list[dict[str, Any]] = []
    for row in rows:
        repo = _repo_slug(row)
        stamp = row_tenant(row)
        source: OwnerSource
        if stamp == tenant_id:
            source = "registration"
        elif stamp is not None:
            continue
        elif owned is None:
            raise ValueError("a row without a tenant needs the ownership read")
        elif repo.casefold() in owned:
            source = "tenant_repos"
        else:
            continue
        bag = row.get("mirror_state")
        out.append(
            {
                "repo": repo,
                "mirror_state": mirror_status(bag),
                "mirror": mirror_view(bag),
                "last_reconciled_at": row.get("last_reconciled_at"),
                "created_at": row.get("created_at"),
                "owner_source": source,
            }
        )
    return out
