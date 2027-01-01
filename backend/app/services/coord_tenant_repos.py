"""coord's tenant-scoped repository list, ``GET /pr-merge/repos``: its parser.

A leaf module: it imports nothing from the application, so the ``/operations``
router and :mod:`app.services.presentation_scope` (which imports that router)
can both use it.
"""

from __future__ import annotations

from typing import Any

#: coord's tenant-scoped repository list (``coord.tenant_repos``): ``{"repos":
#: [{"repo": "owner/name", "role": "owner" | "observer", ...}], "total": n}``
#: (qontinui-coord ``pr_merge/settings_wire.rs`` ``TenantRepoRow``). Deliberately
#: NOT ``/coord/canonical-repos``, which is a fleet-wide view whose rows mostly
#: carry no tenant at all.
REGISTERED_REPOS_PATH = "/pr-merge/repos"

#: The ``coord.tenant_repos.role`` of a repository the tenant itself owns. The
#: column's CHECK allows ``owner`` and ``observer``; ``observer`` is reserved
#: for one tenant auditing ANOTHER's repository read-only, so only ``owner``
#: proves the repository is this tenant's.
OWNER_ROLE = "owner"


def owner_rows(payload: Any) -> list[dict[str, Any]]:
    """The rows of the repositories the tenant OWNS, in coord's order.

    Raises :class:`ValueError` when ``payload`` is not coord's list shape: a
    shape this build cannot read is UNKNOWN, not "no repositories". A missing
    or unknown ``role`` cannot prove ownership, so that row is left out.
    """
    if not isinstance(payload, dict) or not isinstance(payload.get("repos"), list):
        raise ValueError("not a repository list")
    rows: list[dict[str, Any]] = []
    for row in payload["repos"]:
        if not isinstance(row, dict):
            raise ValueError("a repository row is not an object")
        if row.get("role") == OWNER_ROLE:
            rows.append(row)
    return rows
