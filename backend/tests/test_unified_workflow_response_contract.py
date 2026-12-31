"""Every workflow web returns is one the runner's own type can parse.

The runner's Rust type refuses a field in two spellings, and null in the fields listed
here. The generated Python model refuses the first, as an unknown field, but accepts
null in every field with a default, so the list is written out.
"""

import json
import re
import uuid
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
import pytest_asyncio
from qontinui_schemas.generated.per_type.unified_workflow import UnifiedWorkflow
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_active_user, get_async_db
from app.main import app
from app.models.task_run import TaskRun
from app.models.user import User

_URL = "/api/v1/unified-workflows"

_NULL_REFUSED = """
    id name description category tags setupSteps verificationSteps agenticSteps
    completionSteps maxFixAttempts maxCiAutoResumes modelOverrides skipAiSummary
    targetedErrorIds logSourceSelection contextIds disabledContextIds
    autoIncludeContexts logWatchEnabled healthCheckEnabled healthCheckUrls
    preflightCheckEnabled enableSweep maxSweepIterations stopOnFailure
    constraintOverrides approvalGate reflectionMode completionPromptsFirst isFavorite
    multiAgentMode enforceTokenBudget strictCwd toolTags useWorktree aiReviewed
    htnEnabled createdAt modified_at
""".split()
_STAGE_NULL_REFUSED = """
    id description setupSteps verificationSteps agenticSteps completionSteps
    modelOverrides approvalGate completionPromptsFirst
""".split()
_HEALTH_CHECK_NULL_REFUSED = "expectedStatus timeoutSeconds isCritical".split()

# The fields that accept null, each with a value.
_NULLABLE: dict[str, Any] = {
    "maxIterations": 5,
    "timeoutSeconds": 60,
    "provider": "claude_cli",
    "model": "opus",
    "promptTemplate": "p",
    "generatedByTaskRunId": None,
    "stages": None,
    "dependencyGraph": {"a": ["b"]},
    "costAnnotations": {"a": 1},
    "acceptanceCriteria": [{"id": "c"}],
    "qualityReport": {"score": 1},
    "rollbackPolicy": "none",
    "securityProfile": "strict",
    "autoCommitSubagents": True,
    "workflowArchitecture": "traditional",
    "flowControlJson": "{}",
    "phaseTimeoutsJson": "{}",
    "htnUiBridgeUrl": "http://x",
    "htnStateMachinePath": "x.json",
}


def _snake(field: str) -> str:
    return re.sub(r"(?=[A-Z])", "_", field).lower()


def _both_spellings(refused: list[str], extra: dict[str, Any]) -> dict[str, Any]:
    """Nulls in every field that refuses one, and each field under both names."""
    camel = {**dict.fromkeys(refused), **extra}
    return {**{_snake(field): value for field, value in camel.items()}, **camel}


def _snake_twice(value: Any) -> Any:
    """``value`` with every field of every object in it under both names."""
    if isinstance(value, list):
        return [_snake_twice(item) for item in value]
    if not isinstance(value, dict):
        return value
    camel = {key: _snake_twice(item) for key, item in value.items()}
    return {**{_snake(key): item for key, item in camel.items()}, **camel}


# What the runner is to get of the objects nested in a stage, and what is stored.
_NESTED: dict[str, Any] = {
    "condition": {"ifPrevious": "failed", "minIteration": 1, "minFailures": None},
    "retryPolicy": {"count": 2},
    "inputs": [{"key": "k", "fromStage": "s"}],
    "outputs": [{"key": "k"}],
    "modelOverrides": {
        "agentic": {
            "maxTokens": 9,
            "routingRules": [{"condition": "iteration > 1", "maxTokens": 9}],
        }
    },
}
_NESTED_DIRTY = _snake_twice(_NESTED)
_NESTED_DIRTY["retryPolicy"] |= {"delayMs": None, "delay_ms": None, "backoff": None}
_NESTED_DIRTY["inputs"][0]["required"] = None
_NESTED_DIRTY["outputs"][0]["description"] = None

_DIRTY = {
    **_both_spellings([f for f in _NULL_REFUSED if f not in ("id", "name")], _NULLABLE),
    "updated_at": "2026-01-01T00:00:00Z",
    "created_by_user_id": str(uuid.uuid4()),
    "unknownToWeb": 1,
    "stages": [
        _both_spellings(
            _STAGE_NULL_REFUSED, {"name": "s", "maxIterations": 3, **_NESTED_DIRTY}
        )
    ],
    "healthCheckUrls": [
        _both_spellings(_HEALTH_CHECK_NULL_REFUSED, {"name": "h", "url": "http://x"})
    ],
}


@pytest_asyncio.fixture
async def client(
    async_db_session: AsyncSession, test_user: User, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[httpx.AsyncClient]:
    overrides = app.dependency_overrides
    monkeypatch.setitem(overrides, get_async_db, lambda: async_db_session)
    monkeypatch.setitem(overrides, current_active_user, lambda: test_user)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as api:
        yield api


async def _insert(session: AsyncSession, owner: User, **columns: Any) -> str:
    """A row, as a runner or an older web wrote it. Dicts and lists become JSON."""
    values = {"id": uuid.uuid4(), "name": "w", "created_by_user_id": owner.id}
    values |= {
        key: json.dumps(value) if isinstance(value, dict | list) else value
        for key, value in columns.items()
    }
    await session.execute(
        text(
            f"INSERT INTO project.unified_workflows ({', '.join(values)}) "
            f"VALUES ({', '.join(f':{key}' for key in values)})"
        ),
        values,
    )
    return str(values["id"])


def _assert_the_runner_parses(workflow: dict[str, Any]) -> None:
    # The runner's type ignores these two. The generated model refuses them.
    parsed = {
        key: value
        for key, value in workflow.items()
        if key not in ("createdByUserId", "projectId", "unknownToWeb")
    }
    UnifiedWorkflow.model_validate_json(json.dumps(parsed), strict=True)
    refused = [(workflow, _NULL_REFUSED)]
    refused += [(stage, _STAGE_NULL_REFUSED) for stage in workflow["stages"] or []]
    refused += [
        (check, _HEALTH_CHECK_NULL_REFUSED) for check in workflow["healthCheckUrls"]
    ]
    for item, fields in refused:
        assert [f for f in fields if f in item and item[f] is None] == []


@pytest.mark.asyncio
@pytest.mark.parametrize("row", ["minimal", "runner", "dirty"])
async def test_every_route_returns_what_the_runner_parses(
    async_db_session: AsyncSession,
    client: httpx.AsyncClient,
    test_user: User,
    row: str,
) -> None:
    columns: dict[str, Any] = {
        "minimal": {},
        "runner": {
            "setup_steps": [{"id": "s1", "name": "open"}],
            "tags": None,
            "category": None,
            "model_overrides": None,
            "constraint_overrides": None,
            "log_source_selection": None,
        },
        "dirty": {
            "definition": _DIRTY,
            "stages": _DIRTY["stages"],
            "health_check_urls": _DIRTY["healthCheckUrls"],
        },
    }[row]
    workflow = await _insert(async_db_session, test_user, **columns)
    body = {"name": "w", **(_DIRTY if row == "dirty" else {})}

    responses = {
        "get": await client.get(f"{_URL}/{workflow}"),
        "export": await client.get(f"{_URL}/{workflow}/export"),
        "search": await client.get(f"{_URL}/search"),
        "list": await client.get(_URL),
        "duplicate": await client.post(f"{_URL}/{workflow}/duplicate"),
        "create": await client.post(_URL, json=body),
        "import": await client.post(f"{_URL}/import", json=body),
        "update": await client.put(f"{_URL}/{workflow}", json=body),
        "get after update": await client.get(f"{_URL}/{workflow}"),
    }

    for route, response in responses.items():
        assert response.is_success, (route, response.text)
        answer = response.json()
        items = answer["items"] if route in ("search", "list") else [answer]
        assert items, route
        for item in items:
            if route == "list":
                del item["created_at"]
            _assert_the_runner_parses(item)
            if row == "dirty":
                assert item["unknownToWeb"] == 1
                stage = item["stages"][0]
                assert stage["maxIterations"] == 3
                assert {field: stage[field] for field in _NESTED} == _NESTED


@pytest.mark.asyncio
async def test_only_the_list_names_the_creation_time_twice(
    async_db_session: AsyncSession, client: httpx.AsyncClient, test_user: User
) -> None:
    """It stops runners that would insert copies of what they list (plan D4)."""
    workflow = await _insert(async_db_session, test_user)
    listed = (await client.get(_URL)).json()["items"]
    found = (await client.get(f"{_URL}/search")).json()["items"]
    read = (await client.get(f"{_URL}/{workflow}")).json()
    assert [item["created_at"] for item in listed] == [read["createdAt"]]
    assert "created_at" not in found[0]
    assert "created_at" not in read


@pytest.mark.asyncio
async def test_a_null_in_an_update_resets_the_field(
    async_db_session: AsyncSession, client: httpx.AsyncClient, test_user: User
) -> None:
    sent = {"tags": ["a"], "category": "c", "maxFixAttempts": 9, "provider": "p"}
    created = (await client.post(_URL, json={"name": "w", **sent})).json()
    assert {key: created[key] for key in sent} == sent
    updated = await client.put(
        f"{_URL}/{created['id']}", json=dict.fromkeys(sent), timeout=30
    )
    answer = updated.json()
    assert (answer["tags"], answer["category"]) == ([], "general")
    assert "maxFixAttempts" not in answer
    assert answer["provider"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("bad", "named"),
    [
        ({"maxIterations": -1}, "maxIterations"),
        ({"max_iterations": 4_294_967_296}, "maxIterations"),
        ({"maxSweepIterations": 4_294_967_296}, "maxSweepIterations"),
        ({"maxFixAttempts": 4_294_967_296}, "maxFixAttempts"),
        ({"maxCiAutoResumes": 4_294_967_296}, "maxCiAutoResumes"),
        ({"maxIterations": "5"}, "maxIterations"),
        ({"modelOverrides": []}, "modelOverrides"),
        ({"stages": [{"name": None}]}, "stages.0.name"),
        (
            {"stages": [{"name": "s", "max_iterations": 4_294_967_296}]},
            "stages.0.maxIterations",
        ),
        ({"healthCheckUrls": [{"name": "h", "url": None}]}, "healthCheckUrls.0.url"),
        ({"timeoutSeconds": 2**63}, "timeoutSeconds"),
        ({"targetedErrorIds": [1, 2**63]}, "targetedErrorIds.1"),
        ({"targetedErrorIds": [-(2**63) - 1]}, "targetedErrorIds.0"),
        (
            {"healthCheckUrls": [{"name": "h", "url": "u", "timeout_seconds": 2**63}]},
            "healthCheckUrls.0.timeoutSeconds",
        ),
        (
            {"modelOverrides": {"agentic": {"max_tokens": 2**32}}},
            "modelOverrides.agentic.maxTokens",
        ),
        (
            {
                "modelOverrides": {
                    "agentic": {"routingRules": [{"condition": "", "maxTokens": 2**32}]}
                }
            },
            "modelOverrides.agentic.routingRules.0.maxTokens",
        ),
        *(
            ({"stages": [{"name": "s", field: value}]}, f"stages.0.{named}")
            for field, value, named in (
                ("timeoutSeconds", 2**63, "timeoutSeconds"),
                ("retry_policy", {"count": 2**32}, "retryPolicy.count"),
                ("retryPolicy", {"delayMs": 2**63}, "retryPolicy.delayMs"),
                ("condition", {"if_previous": 5}, "condition.ifPrevious"),
                ("condition", {"minIteration": 2**32}, "condition.minIteration"),
                ("condition", {"min_failures": 2**32}, "condition.minFailures"),
                (
                    "modelOverrides",
                    {"agentic": {"maxTokens": 2**32}},
                    "modelOverrides.agentic.maxTokens",
                ),
            )
        ),
    ],
)
async def test_a_workflow_the_runner_could_not_parse_is_a_422(
    async_db_session: AsyncSession,
    client: httpx.AsyncClient,
    test_user: User,
    bad: dict[str, Any],
    named: str,
) -> None:
    workflow = await _insert(async_db_session, test_user)
    for response in (
        await client.post(_URL, json={"name": "w", **bad}),
        await client.post(f"{_URL}/import", json={"name": "w", **bad}),
        await client.put(f"{_URL}/{workflow}", json=bad),
    ):
        assert response.status_code == 422, response.text
        assert f"{named}: " in response.text


@pytest.mark.asyncio
async def test_a_number_json_does_not_have_is_a_422(client: httpx.AsyncClient) -> None:
    body = '{"name": "w", "modelOverrides": {"agentic": {"temperature": NaN}}}'
    response = await client.post(
        _URL, content=body, headers={"Content-Type": "application/json"}
    )
    assert response.status_code == 422, response.text


@pytest.mark.asyncio
async def test_a_refused_workflow_is_not_stored(
    async_db_session: AsyncSession, client: httpx.AsyncClient, test_user: User
) -> None:
    refused = await client.post(_URL, json={"name": "w", "maxIterations": -1})
    assert refused.status_code == 422, refused.text
    assert (await client.get(_URL)).json()["items"] == []


@pytest.mark.asyncio
async def test_a_bad_field_stored_earlier_does_not_block_another_edit(
    async_db_session: AsyncSession, client: httpx.AsyncClient, test_user: User
) -> None:
    workflow = await _insert(
        async_db_session, test_user, definition={"maxFixAttempts": -1}
    )
    response = await client.put(f"{_URL}/{workflow}", json={"description": "d"})
    assert response.status_code == 200, response.text

    # The builder and the runner send back all of what they read.
    whole = {**response.json(), "description": "e"}
    response = await client.put(f"{_URL}/{workflow}", json=whole)
    assert response.status_code == 200, response.text
    assert response.json()["description"] == "e"

    response = await client.put(
        f"{_URL}/{workflow}", json={**whole, "maxFixAttempts": -2}
    )
    assert response.status_code == 422, response.text


@pytest.mark.asyncio
async def test_a_number_in_place_of_a_stored_boolean_is_a_422(
    async_db_session: AsyncSession, client: httpx.AsyncClient, test_user: User
) -> None:
    """Python takes the two for equal, so the field could pass for unchanged."""
    workflow = await _insert(async_db_session, test_user, definition={"htnEnabled": 1})
    response = await client.put(f"{_URL}/{workflow}", json={"htnEnabled": True})
    assert response.status_code == 200, response.text
    response = await client.put(f"{_URL}/{workflow}", json={"htnEnabled": 1})
    assert response.status_code == 422, response.text


@pytest.mark.asyncio
async def test_a_definition_that_is_not_an_object_is_read_as_empty(
    async_db_session: AsyncSession, client: httpx.AsyncClient, test_user: User
) -> None:
    workflow = await _insert(async_db_session, test_user, definition=["x"])
    response = await client.get(f"{_URL}/{workflow}")
    assert response.status_code == 200, response.text
    assert response.json()["name"] == "w"


@pytest.mark.asyncio
async def test_a_task_run_the_user_does_not_have_is_not_stored(
    async_db_session: AsyncSession, client: httpx.AsyncClient, test_user: User
) -> None:
    other = User(
        email="other@example.com",
        username="other",
        full_name="Other",
        is_active=True,
        is_verified=True,
    )
    async_db_session.add(other)
    await async_db_session.flush()
    for run, owner in (("unowned", None), ("own", test_user), ("other's", other)):
        async_db_session.add(
            TaskRun(
                id=run,
                task_name="t",
                task_type="task",
                created_by_user_id=owner.id if owner else None,
            )
        )
    await async_db_session.commit()
    workflow = await _insert(async_db_session, test_user)
    for run, stored in (
        ("unowned", "unowned"),
        ("own", "own"),
        ("other's", None),
        ("runner-only", None),
    ):
        body = {"name": "w", "generatedByTaskRunId": run}
        for response in (
            await client.post(_URL, json=body),
            await client.post(f"{_URL}/import", json=body),
            await client.put(f"{_URL}/{workflow}", json=body),
        ):
            assert response.json()["generatedByTaskRunId"] == stored, response.text


def test_the_literal_lists_name_real_fields() -> None:
    """Every field is in one of the two lists, so a new one has to be classified."""
    assert sorted([*_NULL_REFUSED, *_NULLABLE]) == sorted(UnifiedWorkflow.model_fields)
