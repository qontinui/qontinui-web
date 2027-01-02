"""Which coord tenant a plan-library row's own repositories prove.

Plan
``2026-09-22-the-plan-corpus-has-no-tenant-axis-so-a-multi-bound-device-cannot-scope-its-plans``,
Phase 3b. Most unattributed rows were captured by an agent rather than a
scanner, so nothing re-posts them and no later write says which tenant they
belong to. The repos a row names can: coord records which tenant owns each repo.

Everything here is evidence reading. It writes nothing, and it does not call
coord itself: the route hands it a ``read`` function that forwards the caller's
verified device token, and raises :class:`CoordUnreadable` for every answer that
is not a readable success.

Three rules decide what counts as proof:

* **The stored string is not a repo slug.** ``source_repo`` is a scan-root
  identity such as ``product-notes/plans``. Coord accepts any two-segment
  string, so sending it raw would ask about an owner named
  ``product-notes``. Names are matched against coord's registry first
  (:meth:`RepoRegistry.resolve`).
* **Only the ``owner`` role proves ownership.** Coord's ``status: resolved``
  means one bound tenant has a row for the repo, and that row may be an
  observer's. Coord lists only tenants the calling device is bound to, so for a
  repo no tenant governs, a second owner outside those bindings is not visible
  here.
* **An unread answer is UNKNOWN, never "not owned".**
"""

from __future__ import annotations

import time
from collections import Counter
from collections.abc import Awaitable, Callable, Iterable, Sequence
from dataclasses import dataclass
from typing import Any, Literal
from uuid import UUID

CANONICAL_REPOS_PATH = "/coord/canonical-repos"
REPO_TENANTS_PATH = "/coord/repos/tenants"

#: How long one request may keep asking coord, over all its repos.
COORD_BUDGET_S = 20.0

#: ``read(path, params)`` -> coord's JSON body.
CoordRead = Callable[[str, dict[str, Any] | None], Awaitable[Any]]

#: Why a row's repos prove no tenant for this caller.
ProofRefusal = Literal[
    "no_repo_named",
    "repos_disagree",
    "owner_not_proven_for_caller",
    "coord_unavailable",
]


class CoordUnreadable(Exception):
    """Coord gave no readable success.

    ``transport`` says coord could not be reached at all, which will be just as
    true for the next repo; an error ANSWER is about one repo only.
    """

    def __init__(self, reason: str, *, transport: bool) -> None:
        super().__init__(reason)
        self.transport = transport


class RepoRegistry:
    """Coord's registered ``owner/name`` slugs, lower-cased."""

    def __init__(self, repos: Iterable[str]) -> None:
        self._repos = frozenset(r.strip().lower() for r in repos)
        split = [tuple(r.split("/", 1)) for r in self._repos if "/" in r]
        self._owners = frozenset(owner for owner, _ in split)
        self._by_basename = {name: f"{owner}/{name}" for owner, name in split}
        self._basename_counts = Counter(name for _, name in split)

    @classmethod
    def from_body(cls, body: Any) -> RepoRegistry:
        rows = body.get("canonical_repos") if isinstance(body, dict) else None
        if not isinstance(rows, list):
            raise CoordUnreadable("canonical repo list missing", transport=False)
        slugs = [r.get("repo") for r in rows if isinstance(r, dict)]
        named = [s for s in slugs if isinstance(s, str)]
        if not named:
            # Else every row would read "names no repo", a fact about the row.
            raise CoordUnreadable("canonical repo list empty", transport=False)
        return cls(named)

    def resolve(self, stored: str) -> str | None:
        """The registered repo ``stored`` names, or ``None``.

        ``owner/name[/…]`` wins. Otherwise the first segment is a checkout's
        directory name, and names a repo when exactly one has that basename.

        A first segment that is an OWNER is not read as a basename when a second
        one follows: ``acme/new-repo`` is an unregistered repo of that
        owner, not a directory of the repo ``acme/acme``.
        """
        parts = stored.strip().lower().split("/")
        if len(parts) > 1 and parts[1]:
            slug = f"{parts[0]}/{parts[1]}"
            if slug in self._repos:
                return slug
            if parts[0] in self._owners:
                return None
        if self._basename_counts[parts[0]] != 1:
            return None
        return self._by_basename[parts[0]]


@dataclass(frozen=True)
class Proof:
    """``refusal is None`` means the caller's tenant owns every repo in ``repos``."""

    repos: tuple[str, ...]
    refusal: ProofRefusal | None


def owning_tenant(body: Any) -> UUID | None:
    """The one tenant coord's answer names as OWNER, else ``None``."""
    tenants = body.get("tenants") if isinstance(body, dict) else None
    if not isinstance(tenants, list):
        raise CoordUnreadable("repo tenants list missing", transport=False)
    owners = [t for t in tenants if isinstance(t, dict) and t.get("role") == "owner"]
    if len(owners) != 1:
        return None
    try:
        return UUID(str(owners[0].get("tenant_id")))
    except ValueError as exc:
        raise CoordUnreadable("malformed owner tenant_id", transport=False) from exc


class RepoTenantProver:
    """One request's reading of coord: the registry once, each repo once.

    All of it shares one time budget. Past that, repos not yet read are UNKNOWN,
    so a slow coord cannot hold the request until its caller gives up and loses
    the outcomes of rows already committed.
    """

    def __init__(
        self, read: CoordRead, *, tenant_id: UUID, budget_s: float = COORD_BUDGET_S
    ) -> None:
        self._deadline = time.monotonic() + budget_s
        self._read = read
        self._tenant_id = tenant_id
        self._registry: RepoRegistry | None = None
        self._coord_down = False
        #: ``None`` = could not be read.
        self._owned: dict[str, bool | None] = {}

    async def _ask(self, path: str, params: dict[str, Any] | None = None) -> Any:
        """Coord's body, or :class:`CoordUnreadable`. An unreachable coord is
        asked once: each further try would cost the caller a full timeout."""
        if self._coord_down or time.monotonic() > self._deadline:
            raise CoordUnreadable("unreachable, or out of time", transport=True)
        try:
            return await self._read(path, params)
        except CoordUnreadable as exc:
            self._coord_down = exc.transport
            raise

    async def _owned_by_caller(self, repo: str) -> bool | None:
        if repo not in self._owned:
            try:
                body = await self._ask(REPO_TENANTS_PATH, {"repo": repo})
                self._owned[repo] = owning_tenant(body) == self._tenant_id
            except CoordUnreadable:
                self._owned[repo] = None
        return self._owned[repo]

    async def _load_registry(self) -> RepoRegistry | None:
        if self._registry is None and not self._coord_down:
            try:
                self._registry = RepoRegistry.from_body(
                    await self._ask(CANONICAL_REPOS_PATH)
                )
            except CoordUnreadable:
                # Without the registry no row in this request can be proven.
                self._coord_down = True
        return self._registry

    async def prove(self, *, source_repo: str | None, repos: Sequence[str]) -> Proof:
        """Whether the row's repos prove the caller's tenant.

        ``source_repo`` says where the document lives, and decides alone whenever
        it is set. One that names no registered repo proves nothing, and
        ``repos`` must not stand in for it: a document kept in an unregistered
        repo would go to the owner of whatever repo it works on. A free-form
        label looks the same and is refused with it.

        ``repos`` says what the work targets. It is read only when the row states
        no source, and then every entry must resolve and agree.
        """
        registry = await self._load_registry()
        if registry is None:
            return Proof((), "coord_unavailable")

        stated = [source_repo] if source_repo and source_repo.strip() else repos
        resolved = [registry.resolve(s) for s in stated]
        named = tuple(dict.fromkeys(r for r in resolved if r is not None))
        if not named or None in resolved:
            return Proof(named, "no_repo_named")

        owned = [await self._owned_by_caller(r) for r in named]
        if None in owned:
            return Proof(named, "coord_unavailable")
        if all(owned):
            return Proof(named, None)
        return Proof(
            named, "repos_disagree" if any(owned) else "owner_not_proven_for_caller"
        )
