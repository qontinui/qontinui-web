"""What a stored repo string names, and what coord's answers prove.

Pure: no database, no app, coord is a dict.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

import pytest

from app.services.plan_library.tenant_proof import (
    CANONICAL_REPOS_PATH,
    REPO_TENANTS_PATH,
    CoordUnreadable,
    RepoRegistry,
    RepoTenantProver,
)

MINE = UUID("11111111-1111-4111-8111-111111111111")
THEIRS = UUID("22222222-2222-4222-8222-222222222222")

REGISTERED = [
    "qontinui/qontinui",
    "qontinui/qontinui-web",
    "qontinui/Qontinui-Dev-Notes",
    "acme/crm-dev-notes",
    "globex/crm-dev-notes",
]


@pytest.mark.parametrize(
    ("stored", "expected"),
    [
        ("qontinui/qontinui-web", "qontinui/qontinui-web"),
        ("Qontinui/Qontinui-Web", "qontinui/qontinui-web"),
        ("qontinui/qontinui-web/docs/plans", "qontinui/qontinui-web"),
        ("qontinui-dev-notes/plans", "qontinui/qontinui-dev-notes"),
        (" qontinui-web ", "qontinui/qontinui-web"),
        ("qontinui", "qontinui/qontinui"),
        ("qontinui/", "qontinui/qontinui"),
        # An owner's unregistered repo is not a directory of its namesake repo.
        ("qontinui/brand-new", None),
        ("qontinui/qontinui-web#2335", None),
        # Two owners have this basename: the registry cannot say which.
        ("crm-dev-notes/plans", None),
        ("acme/crm-dev-notes", "acme/crm-dev-notes"),
        ("coord-gates", None),
        ("agent-session/285a514b", None),
        ("", None),
        ("/plans", None),
    ],
)
def test_a_stored_string_names_a_registered_repo_or_nothing(stored, expected) -> None:
    assert RepoRegistry(REGISTERED).resolve(stored) == expected


class FakeCoord:
    """Answers the two doors; ``owners`` maps a slug to its ``tenants[]``."""

    def __init__(self, tenants: dict[str, Any], *, registry: Any = None) -> None:
        self.tenants = tenants
        self.registry = (
            {"canonical_repos": [{"repo": r} for r in REGISTERED]}
            if registry is None
            else registry
        )
        self.calls: list[tuple[str, str | None]] = []

    async def read(self, path: str, params: dict[str, Any] | None) -> Any:
        repo = params["repo"] if params else None
        self.calls.append((path, repo))
        body = self.registry if path == CANONICAL_REPOS_PATH else self.tenants[repo]
        if isinstance(body, Exception):
            raise body
        return body

    def prover(self, **kwargs: float) -> RepoTenantProver:
        return RepoTenantProver(self.read, tenant_id=MINE, **kwargs)


def owned_by(tenant: UUID, role: str | None = "owner") -> dict[str, Any]:
    return {"status": "resolved", "tenants": [{"tenant_id": str(tenant), "role": role}]}


WEB = "qontinui/qontinui-web"
NOTES = "qontinui/qontinui-dev-notes"


@pytest.mark.asyncio
async def test_source_repo_decides_alone_when_it_names_a_repo() -> None:
    coord = FakeCoord({NOTES: owned_by(MINE), WEB: owned_by(THEIRS)})
    proof = await coord.prover().prove(
        source_repo="qontinui-dev-notes/plans", repos=["qontinui-web"]
    )
    assert (proof.refusal, proof.repos) == (None, (NOTES,))
    assert (REPO_TENANTS_PATH, WEB) not in coord.calls


@pytest.mark.parametrize(
    "source_repo",
    [
        "crm-dev-notes/plans",
        "unregistered-notes/plans",
        "newco/notes",
        "https://github.com/newco/notes",
        "/home/x/notes/plans",
        "coord-gates",
    ],
)
@pytest.mark.asyncio
async def test_a_source_that_names_no_repo_is_not_replaced_by_repos(
    source_repo,
) -> None:
    """The document lives somewhere else; the repo it works on must not decide
    whose it is."""
    coord = FakeCoord({WEB: owned_by(MINE)})
    proof = await coord.prover().prove(source_repo=source_repo, repos=[WEB])
    assert proof.refusal == "no_repo_named"


@pytest.mark.parametrize("source_repo", [None, "", " "])
@pytest.mark.asyncio
async def test_repos_speak_when_the_row_states_no_source(source_repo) -> None:
    coord = FakeCoord({WEB: owned_by(MINE), NOTES: owned_by(MINE)})
    proof = await coord.prover().prove(
        source_repo=source_repo, repos=["qontinui-web", WEB, "qontinui-dev-notes"]
    )
    assert (proof.refusal, proof.repos) == (None, (WEB, NOTES))


@pytest.mark.parametrize(
    ("repos", "refusal"),
    [
        ([], "no_repo_named"),
        ([WEB, "nobody-knows-this"], "no_repo_named"),
        ([WEB, NOTES], "repos_disagree"),
        ([NOTES], "owner_not_proven_for_caller"),
    ],
)
@pytest.mark.asyncio
async def test_repos_must_all_resolve_and_agree(repos, refusal) -> None:
    coord = FakeCoord({WEB: owned_by(MINE), NOTES: owned_by(THEIRS)})
    proof = await coord.prover().prove(source_repo=None, repos=repos)
    assert proof.refusal == refusal


@pytest.mark.parametrize(
    "answer",
    [
        {"status": "none", "tenants": []},
        owned_by(MINE, role="observer"),
        owned_by(MINE, role=None),
        owned_by(THEIRS),
        {
            "status": "several",
            "tenants": [
                {"tenant_id": str(MINE), "role": "owner"},
                {"tenant_id": str(THEIRS), "role": "owner"},
            ],
        },
    ],
)
@pytest.mark.asyncio
async def test_only_the_sole_owner_row_proves_ownership(answer) -> None:
    proof = await FakeCoord({WEB: answer}).prover().prove(source_repo=WEB, repos=[])
    assert proof.refusal == "owner_not_proven_for_caller"


@pytest.mark.asyncio
async def test_an_observer_beside_the_owner_does_not_matter() -> None:
    answer = owned_by(MINE)
    answer["tenants"].append({"tenant_id": str(THEIRS), "role": "observer"})
    proof = await FakeCoord({WEB: answer}).prover().prove(source_repo=WEB, repos=[])
    assert proof.refusal is None


@pytest.mark.parametrize(
    "answer",
    [
        CoordUnreadable("503", transport=False),
        {"error": "tenant_repos_unavailable"},
        [],
        {"tenants": [{"tenant_id": "not-a-uuid", "role": "owner"}]},
    ],
)
@pytest.mark.asyncio
async def test_an_unreadable_answer_is_unknown_and_about_one_repo(answer) -> None:
    coord = FakeCoord({WEB: answer, NOTES: owned_by(MINE)})
    prover = coord.prover()
    first = await prover.prove(source_repo=WEB, repos=[])
    second = await prover.prove(source_repo=NOTES, repos=[])
    assert (first.refusal, second.refusal) == ("coord_unavailable", None)


@pytest.mark.parametrize(
    "registry",
    [
        CoordUnreadable("503", transport=False),
        {},
        {"canonical_repos": None},
        {"canonical_repos": []},
        [],
    ],
)
@pytest.mark.asyncio
async def test_without_the_registry_nothing_is_proven_and_it_is_asked_once(
    registry,
) -> None:
    coord = FakeCoord({WEB: owned_by(MINE)}, registry=registry)
    prover = coord.prover()
    for _ in range(3):
        proof = await prover.prove(source_repo=WEB, repos=[])
        assert proof.refusal == "coord_unavailable"
    assert coord.calls == [(CANONICAL_REPOS_PATH, None)]


@pytest.mark.asyncio
async def test_an_unreachable_coord_is_not_asked_about_every_repo() -> None:
    """Each further try would cost the request a full timeout."""
    coord = FakeCoord(
        {WEB: CoordUnreadable("timeout", transport=True), NOTES: owned_by(MINE)}
    )
    prover = coord.prover()
    await prover.prove(source_repo=WEB, repos=[])
    proof = await prover.prove(source_repo=NOTES, repos=[])
    assert proof.refusal == "coord_unavailable"
    assert (REPO_TENANTS_PATH, NOTES) not in coord.calls


@pytest.mark.asyncio
async def test_one_repo_is_asked_about_once() -> None:
    coord = FakeCoord({NOTES: owned_by(MINE)})
    prover = coord.prover()
    for spelling in ("qontinui-dev-notes/plans", "Qontinui-Dev-Notes", NOTES):
        assert (await prover.prove(source_repo=spelling, repos=[])).refusal is None
    assert coord.calls == [(CANONICAL_REPOS_PATH, None), (REPO_TENANTS_PATH, NOTES)]


@pytest.mark.asyncio
async def test_repos_not_read_within_the_budget_are_unknown() -> None:
    coord = FakeCoord({WEB: owned_by(MINE), NOTES: owned_by(MINE)})
    prover = coord.prover(budget_s=60)
    assert (await prover.prove(source_repo=WEB, repos=[])).refusal is None
    prover._deadline = 0.0
    assert (await prover.prove(source_repo=NOTES, repos=[])).refusal == (
        "coord_unavailable"
    )
    # What was read in time still counts.
    assert (await prover.prove(source_repo=WEB, repos=[])).refusal is None
    assert (REPO_TENANTS_PATH, NOTES) not in coord.calls
