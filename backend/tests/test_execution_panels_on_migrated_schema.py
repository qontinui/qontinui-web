"""What the run API counts for the lists, the overview and the failing steps.

The rows are written past the API, because a run reported through it always
starts now. They are read back through it, from a database built by the alembic
chain, which is the shape production has.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any, NamedTuple

import httpx
import pytest
from sqlalchemy import event

from app.models.action_execution import ActionExecution
from app.models.execution_issue import ExecutionIssue
from app.models.execution_run import ExecutionRun
from app.models.project import Project
from tests.test_execution_lists_on_migrated_schema import (
    SessionFactory,
    client,
    migrated_url,
    project,
    session_factory,
)

# Named here, the imported fixtures count as used when a test takes one.
__all__ = ["client", "migrated_url", "project", "session_factory"]

API = "/api/v1/execution"
NOW = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)
IMPORT = ("wf-import", "Order import")


class Step(NamedTuple):
    status: str
    name: str = "Open cart"
    type: str = "click"
    error: str | None = None
    #: The stored sequence number; the position in the list when left out.
    sequence: int | None = None


def at(age: int) -> datetime:
    """The start of a run that is ``age`` hours old."""
    return NOW - timedelta(hours=age)


def shown(moment: datetime) -> str:
    """A time as the API writes it."""
    return moment.isoformat(timespec="microseconds").replace("+00:00", "Z")


class Recorder:
    """Writes runs of one project."""

    def __init__(self, project: Project, session_factory: SessionFactory) -> None:
        self.project_id = project.id
        self.session_factory = session_factory

    async def run(
        self,
        age: int,
        *steps: Step,
        status: str = "completed",
        workflow: tuple[str | None, str | None] | None = IMPORT,
        run_type: str = "live_automation",
        configuration: dict[str, Any] | None = None,
        error: str | None = None,
        issues: int = 0,
    ) -> str:
        """One run that began ``age`` hours before ``NOW`` and took a minute."""
        started = at(age)
        going = status in ("pending", "running", "paused")
        run = ExecutionRun(
            id=uuid.uuid4(),
            project_id=self.project_id,
            run_type=run_type,
            run_name=f"run of {age} hours ago",
            status=status,
            started_at=started,
            ended_at=None if going else started + timedelta(minutes=1),
            runner_metadata={"runner_version": "1", "os": "linux", "hostname": "h"},
            workflow_metadata=(
                {"workflow_id": workflow[0], "workflow_name": workflow[1]}
                if workflow
                else None
            ),
            configuration=configuration or {},
            error_message=error,
        )
        async with self.session_factory() as db:
            db.add(run)
            await db.flush()
            db.add_all(
                ActionExecution(
                    run_id=run.id,
                    sequence_number=step.sequence or position,
                    action_type=step.type,
                    action_name=step.name,
                    status=step.status,
                    started_at=started,
                    error_message=step.error,
                )
                for position, step in enumerate(steps, start=1)
            )
            db.add_all(
                ExecutionIssue(
                    run_id=run.id,
                    issue_type="other",
                    severity="high",
                    source="automation",
                    title="t",
                    description="d",
                )
                for _ in range(issues)
            )
            await db.commit()
        return str(run.id)


@pytest.fixture
def record(project: Project, session_factory: SessionFactory) -> Recorder:
    return Recorder(project, session_factory)


async def read(client: httpx.AsyncClient, path: str, **params: Any) -> Any:
    response = await client.get(f"{API}{path}", params=params)
    assert response.status_code == 200, response.text
    return response.json()


async def runs_of(client: httpx.AsyncClient, project: Project, **params: Any) -> Any:
    listed = await read(client, "/runs", project_id=project.id, limit=100, **params)
    return listed["runs"]


async def automations_of(client: httpx.AsyncClient, project: Project) -> Any:
    return await read(client, "/runs/workflows", project_id=project.id)


async def failing_steps_of(
    client: httpx.AsyncClient, project: Project, **params: Any
) -> Any:
    return await read(client, "/analytics/reliability", project_id=project.id, **params)


# --- The list of runs --------------------------------------------------------


@pytest.mark.asyncio
async def test_a_list_of_runs_counts_the_steps_of_each_run(
    client: httpx.AsyncClient, project: Project, record: Recorder
) -> None:
    all_statuses = await record.run(
        1,
        Step("success"),
        Step("success"),
        Step("skipped"),
        Step("pending"),
        Step("timeout", "Wait for total", "wait", "No total after 30 s"),
        Step("failed", error="Not found"),
        Step("error", error="Crashed"),
        issues=2,
        configuration={"execution_mode": "real"},
    )
    no_steps = await record.run(2)
    stopped = await record.run(
        3, Step("success"), status="cancelled", error="Stopped by the user."
    )

    runs = {run["id"]: run for run in await runs_of(client, project)}

    counted = ("steps", "issue_count", "error_message", "first_failed_step")
    assert {
        run_id: {name: run.get(name, "missing") for name in counted}
        for run_id, run in runs.items()
    } == {
        all_statuses: {
            "steps": {"total": 7, "succeeded": 2, "failed": 3, "skipped": 2},
            "issue_count": 2,
            "error_message": None,
            "first_failed_step": {
                "number": 5,
                "name": "Wait for total",
                "type": "wait",
                "error_message": "No total after 30 s",
            },
        },
        no_steps: {
            "steps": {"total": 0, "succeeded": 0, "failed": 0, "skipped": 0},
            "issue_count": 0,
            "error_message": None,
            "first_failed_step": None,
        },
        stopped: {
            "steps": {"total": 1, "succeeded": 1, "failed": 0, "skipped": 0},
            "issue_count": 0,
            "error_message": "Stopped by the user.",
            "first_failed_step": None,
        },
    }
    assert runs[all_statuses]["execution_mode"] == "real"
    assert runs[no_steps]["execution_mode"] is None


@pytest.mark.asyncio
async def test_the_first_failed_step_is_numbered_by_its_position(
    client: httpx.AsyncClient, project: Project, record: Recorder
) -> None:
    await record.run(
        1,
        Step("success", sequence=3),
        Step("success", sequence=4),
        Step("failed", "Pay", sequence=9),
        Step("failed", "Close", sequence=10),
    )

    [run] = await runs_of(client, project)

    assert (run["first_failed_step"]["number"], run["first_failed_step"]["name"]) == (
        3,
        "Pay",
    )


@pytest.mark.parametrize(
    ("path", "params"),
    [
        ("/runs", {"limit": 100}),
        ("/runs/workflows", {}),
        ("/analytics/reliability", {"limit": 100}),
    ],
    ids=["runs", "automations", "failing steps"],
)
@pytest.mark.asyncio
async def test_fifty_runs_take_as_many_statements_as_one(
    client: httpx.AsyncClient,
    project: Project,
    record: Recorder,
    session_factory: SessionFactory,
    path: str,
    params: dict[str, int],
) -> None:
    statements: list[str] = []

    def _record(conn, cursor, statement, parameters, context, executemany) -> None:
        statements.append(statement)

    async def statements_and_rows() -> tuple[int, int]:
        statements.clear()
        rows = await read(client, path, project_id=project.id, **params)
        return len(statements), len(rows["runs"] if "runs" in rows else rows)

    async with session_factory() as db:
        event.listen(db.get_bind(), "before_cursor_execute", _record)
    await record.run(0, Step("failed"), issues=1, workflow=("wf-0", "0"))
    for_one, one = await statements_and_rows()
    for n in range(1, 50):
        await record.run(n, Step("failed"), issues=1, workflow=(f"wf-{n}", str(n)))
    for_fifty, fifty = await statements_and_rows()

    assert (one, fifty) == (1, 50)
    assert for_one == for_fifty


@pytest.mark.asyncio
async def test_runs_are_listed_by_the_id_of_their_automation(
    client: httpx.AsyncClient, project: Project, record: Recorder
) -> None:
    wanted = await record.run(1)
    await record.run(2, workflow=("wf-other", IMPORT[1]))
    await record.run(3, workflow=None)

    by_id = await runs_of(client, project, workflow_id=IMPORT[0])
    by_both = await runs_of(
        client, project, workflow_id=IMPORT[0], workflow_name="Another name"
    )

    assert [run["id"] for run in by_id] == [wanted]
    assert by_both == []


@pytest.mark.asyncio
async def test_runs_without_an_id_are_listed_by_the_name_of_their_automation(
    client: httpx.AsyncClient, project: Project, record: Recorder
) -> None:
    name = IMPORT[1]
    with_id = await record.run(1)
    without = await record.run(2, workflow=(None, name))
    empty = await record.run(3, workflow=("", name))
    other = await record.run(4, workflow=(None, "Another name"))
    unnamed = await record.run(5, workflow=None)

    async def found(**params: Any) -> list[str]:
        return [run["id"] for run in await runs_of(client, project, **params)]

    assert await found(workflow_name=name) == [with_id, without, empty]
    assert await found(workflow_name=name, without_workflow_id=True) == [
        without,
        empty,
    ]
    assert await found(without_workflow_id=True) == [without, empty, other, unnamed]
    assert await found(workflow_id=IMPORT[0], without_workflow_id=True) == []


# --- One run -----------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_numbers_of_one_run_are_counted_in_the_database(
    client: httpx.AsyncClient,
    record: Recorder,
    session_factory: SessionFactory,
) -> None:
    run_id = await record.run(
        1,
        Step("success"),
        Step("failed"),
        Step("timeout", type="wait"),
        Step("error"),
        Step("skipped"),
        Step("pending"),
        issues=2,
    )
    async with session_factory() as db:
        steps = await db.execute(
            ActionExecution.__table__.update()
            .where(ActionExecution.run_id == uuid.UUID(run_id))
            .where(ActionExecution.sequence_number <= 4)
            .values(from_state="Cart")
        )
        assert steps.rowcount == 4
        await db.commit()
        statements: list[str] = []
        event.listen(
            db.get_bind(),
            "before_cursor_execute",
            lambda conn, cursor, statement, *rest: statements.append(statement),
        )

    run = await read(client, f"/runs/{run_id}")

    stats = {name: n for name, n in run["stats"].items() if n is not None}
    assert stats == {
        "total_actions": 6,
        "successful_actions": 1,
        "failed_actions": 3,
        "timeout_actions": 1,
        "skipped_actions": 2,
        "total_screenshots": 0,
        "total_issues": 2,
        "unique_states_visited": 1,
        "unique_actions_executed": 2,
    }
    assert not [s for s in statements if "action_name" in s], "loads the steps"


# --- The automations ---------------------------------------------------------


@pytest.mark.asyncio
async def test_an_automation_has_its_last_ten_runs_that_ended(
    client: httpx.AsyncClient, project: Project, record: Recorder
) -> None:
    going = await record.run(1, Step("failed"), status="running")
    await record.run(2, status="paused")
    ended = [
        await record.run(3, Step("failed"), Step("error"), status="cancelled"),
        *[await record.run(age, Step("success")) for age in range(4, 15)],
    ]

    [automation] = await automations_of(client, project)

    listed = {run["id"]: run for run in await runs_of(client, project)}
    assert automation == {
        "workflow_id": "wf-import",
        "workflow_name": "Order import",
        "run_count": 14,
        "last_run_at": shown(at(1)),
        "last_ended_run": listed[ended[0]],
        "recent_runs": [
            {
                "id": run_id,
                "status": "cancelled" if age == 3 else "completed",
                "started_at": shown(at(age)),
                "ended_at": shown(at(age) + timedelta(minutes=1)),
                "failed_steps": 2 if age == 3 else 0,
            }
            for age, run_id in enumerate(ended[:10], start=3)
        ],
        "first_ended_run_at": shown(at(14)),
        "long_pauses": [],
        "active_run": {
            "id": going,
            "status": "running",
            "started_at": shown(at(1)),
        },
    }


@pytest.mark.parametrize(
    "trial",
    [
        {"run_type": "debug"},
        {"run_type": "recording"},
        {"configuration": {"execution_mode": "mock"}},
        {"configuration": {"execution_mode": "screenshot"}},
    ],
    ids=["debug", "recording", "mock", "screenshot"],
)
@pytest.mark.asyncio
async def test_a_trial_run_counts_only_as_a_run(
    client: httpx.AsyncClient,
    project: Project,
    record: Recorder,
    trial: dict[str, Any],
) -> None:
    await record.run(1, status="running", **trial)
    await record.run(2, Step("failed"), **trial)
    await record.run(9, **trial)
    real = await record.run(3, configuration={"execution_mode": "real"})

    [automation] = await automations_of(client, project)

    assert automation["run_count"] == 4
    assert automation["first_ended_run_at"] == shown(at(3))
    assert automation["last_ended_run"]["id"] == real
    assert [run["id"] for run in automation["recent_runs"]] == [real]
    assert automation["active_run"] is None
    assert automation["last_run_at"] == shown(at(1))
    assert await failing_steps_of(client, project) == []


@pytest.mark.parametrize("run_type", ["live_automation", "qa_test", "integration_test"])
@pytest.mark.asyncio
async def test_a_run_of_every_other_type_counts(
    client: httpx.AsyncClient, project: Project, record: Recorder, run_type: str
) -> None:
    run_id = await record.run(1, Step("failed"), run_type=run_type)

    [automation] = await automations_of(client, project)

    assert automation["last_ended_run"]["id"] == run_id
    assert len(await failing_steps_of(client, project)) == 1


@pytest.mark.asyncio
async def test_automations_are_told_apart_by_their_id(
    client: httpx.AsyncClient, project: Project, record: Recorder
) -> None:
    unnamed = await record.run(1, workflow=None)
    await record.run(2, workflow=("", ""))
    await record.run(3, workflow=("wf-a", "New name"))
    await record.run(4, workflow=("wf-b", "Old name"))
    await record.run(5, workflow=("wf-a", "Old name"))
    await record.run(6, workflow=(None, "No id"))

    automations = await automations_of(client, project)

    # The runs that name no automation come last, although one is the newest.
    assert [
        (a["workflow_id"], a["workflow_name"], a["run_count"]) for a in automations
    ] == [
        ("wf-a", "New name", 2),
        ("wf-b", "Old name", 1),
        (None, "No id", 1),
        (None, None, 2),
    ]
    assert automations[-1]["last_ended_run"]["id"] == unnamed


@pytest.mark.asyncio
async def test_an_automation_has_the_long_pauses_of_eighteen_days(
    client: httpx.AsyncClient,
    project: Project,
    record: Recorder,
    session_factory: SessionFactory,
) -> None:
    day = 24
    # Not among them: one of exactly twelve hours, one that ended before the
    # eighteen days, and the time since the last run. The one that began long
    # before them, and ended in them, is there.
    ages = (20, 32, 40, 90, 91, 20 + 18 * day, 21 + 18 * day, 21 + 30 * day)
    for age in ages:
        await record.run(age, Step("success"))
    # Neither a trial run nor one that is still going ends a pause.
    await record.run(60, run_type="debug")
    await record.run(61, configuration={"execution_mode": "mock"})
    await record.run(62, status="running")
    await record.run(70, workflow=("wf-other", "Other"))
    await record.run(10, workflow=("wf-other", "Other"))
    for age in (24 + 101 * day, 24 + 100 * day, 24 + 5 * day, 24):
        await record.run(age, workflow=("wf-trial", "Trial"))
    await record.run(200, workflow=None)
    await record.run(30, workflow=None)

    statements: list[str] = []
    async with session_factory() as db:
        event.listen(
            db.get_bind(),
            "before_cursor_execute",
            lambda conn, cursor, statement, *rest: statements.append(statement),
        )
    automations = await automations_of(client, project)

    def pause(began: int, ended: int) -> dict[str, Any]:
        return {"began_at": shown(at(began)), "seconds": (began - ended) * 3600}

    assert {a["workflow_id"]: a["long_pauses"] for a in automations} == {
        "wf-import": [pause(90, 40), pause(20 + 18 * day, 91)],
        "wf-trial": [pause(24 + 5 * day, 24), pause(24 + 100 * day, 24 + 5 * day)],
        "wf-other": [pause(70, 10)],
        None: [pause(200, 30)],
    }
    [query] = [s for s in statements if "lead(" in s.lower()]
    assert "action_executions" not in query


@pytest.mark.asyncio
async def test_an_automation_that_never_ended_a_run(
    client: httpx.AsyncClient, project: Project, record: Recorder
) -> None:
    going = await record.run(1, status="pending")

    [automation] = await automations_of(client, project)

    assert automation["last_ended_run"] is None
    assert automation["first_ended_run_at"] is None
    assert automation["recent_runs"] == []
    assert automation["active_run"]["id"] == going


# --- The steps that fail -----------------------------------------------------


@pytest.mark.asyncio
async def test_a_step_that_failed_in_two_of_three_runs(
    client: httpx.AsyncClient, project: Project, record: Recorder
) -> None:
    await record.run(1, Step("success"), Step("success", "Never fails"))
    newest = await record.run(
        2,
        Step("success", "Never fails"),
        Step("timeout", error="Later"),
        Step("skipped"),
    )
    await record.run(3, Step("error", error="Earlier"))
    # Skipped is not tried, and a run that is still going is not judged.
    await record.run(4, Step("skipped"), Step("pending"))
    await record.run(0, Step("failed"), status="running")

    assert await failing_steps_of(client, project) == [
        {
            "workflow_id": "wf-import",
            "workflow_name": "Order import",
            "action_name": "Open cart",
            "action_type": "click",
            "runs_looked_at": 4,
            "runs_tried": 3,
            "runs_failed": 2,
            "failed_in_last_run": False,
            "last_failure": {
                "run_id": newest,
                "started_at": shown(at(2)),
                "step_number": 2,
                "error_message": "Later",
            },
        }
    ]


@pytest.mark.asyncio
async def test_a_step_in_a_loop_counts_once_per_run(
    client: httpx.AsyncClient, project: Project, record: Recorder
) -> None:
    await record.run(1, *[Step("failed", error=f"try {n}") for n in range(1, 51)])

    [step] = await failing_steps_of(client, project)

    assert (step["runs_tried"], step["runs_failed"]) == (1, 1)
    assert step["failed_in_last_run"] is True
    assert step["last_failure"]["step_number"] == 50
    assert step["last_failure"]["error_message"] == "try 50"


@pytest.mark.asyncio
async def test_a_failure_eleven_runs_ago_is_out_of_reach(
    client: httpx.AsyncClient, project: Project, record: Recorder
) -> None:
    for age in range(1, 11):
        await record.run(age, Step("success"))
    await record.run(11, Step("failed"))

    assert await failing_steps_of(client, project) == []
    [step] = await failing_steps_of(client, project, runs=11)
    assert (step["runs_tried"], step["runs_failed"]) == (11, 1)
    assert step["runs_looked_at"] == 11


@pytest.mark.asyncio
async def test_failing_steps_of_two_automations_and_their_order(
    client: httpx.AsyncClient, project: Project, record: Recorder
) -> None:
    other = ("wf-other", IMPORT[1])
    # Of the first automation "Pay" failed most, but not in the last run.
    await record.run(1, Step("failed"), Step("success", "Pay"))
    for age in (2, 3, 4):
        await record.run(age, Step("success"), Step("failed", "Pay"))
    await record.run(5, Step("failed"), workflow=other)
    await record.run(6, Step("failed"), workflow=other)
    # Runs that name no automation have nothing in common.
    await record.run(7, Step("failed"), workflow=None)

    steps = await failing_steps_of(client, project)
    of_other = await failing_steps_of(client, project, workflow_id="wf-other")
    first = await failing_steps_of(client, project, limit=1)

    def told(rows: Any) -> list[tuple[str, str, int, bool]]:
        return [
            (
                row["workflow_id"],
                row["action_name"],
                row["runs_failed"],
                row["failed_in_last_run"],
            )
            for row in rows
        ]

    assert told(steps) == [
        ("wf-other", "Open cart", 2, True),
        ("wf-import", "Open cart", 1, True),
        ("wf-import", "Pay", 3, False),
    ]
    assert told(of_other) == told(steps)[:1]
    assert told(first) == told(steps)[:1]


@pytest.mark.parametrize("wrong", [{"runs": 51}, {"runs": 0}, {"limit": 101}])
@pytest.mark.asyncio
async def test_failing_steps_refuse_a_number_out_of_range(
    client: httpx.AsyncClient, project: Project, wrong: dict[str, int]
) -> None:
    response = await client.get(
        f"{API}/analytics/reliability", params={"project_id": project.id, **wrong}
    )

    assert response.status_code == 422, response.text


# --- The search --------------------------------------------------------------


@pytest.mark.parametrize(
    ("search", "found"),
    [
        ("BUTTON", {"by title"}),
        ("überweisung", {"by description"}),
        ("checkout PAGE", {"by state"}),
        ("100%", {"100% wide button"}),
        ("a_b", {"a_b"}),
        ("/", {"and/or"}),
        ("\\", {"back\\slash"}),
        ("nothing like it", set()),
    ],
)
@pytest.mark.asyncio
async def test_issues_are_found_by_their_text(
    client: httpx.AsyncClient,
    project: Project,
    record: Recorder,
    session_factory: SessionFactory,
    search: str,
    found: set[str],
) -> None:
    run_id = uuid.UUID(await record.run(1))
    texts = {
        "by title": ("The Button is gone", "d", None),
        "by description": ("t", "Die ÜBERWEISUNG fehlt", None),
        "by state": ("t", "d", "Checkout page"),
        "100% wide button": ("100% wide", "d", None),
        "100 wide": ("100 wide", "d", None),
        "a_b": ("t", "a_b", None),
        "axb": ("t", "axb", None),
        "and/or": ("t", "and/or", None),
        "back\\slash": ("t", "back\\slash", None),
    }
    ids = {uuid.uuid4(): key for key in texts}
    async with session_factory() as db:
        for issue_id, key in ids.items():
            title, description, state = texts[key]
            db.add(
                ExecutionIssue(
                    id=issue_id,
                    run_id=run_id,
                    issue_type="other",
                    severity="low" if key == "by title" else "high",
                    source="automation",
                    title=title,
                    description=description,
                    state_name=state,
                )
            )
        await db.commit()

    listed = await read(client, "/issues", project_id=project.id, search=search)
    high = await read(
        client, "/issues", project_id=project.id, search=search, severity="high"
    )

    assert {ids[uuid.UUID(issue["id"])] for issue in listed["issues"]} == found
    assert listed["pagination"]["total"] == len(found)
    assert high["pagination"]["total"] == len(found - {"by title"})


@pytest.mark.parametrize(("length", "status"), [(200, 200), (201, 422)])
@pytest.mark.asyncio
async def test_a_search_has_at_most_200_characters(
    client: httpx.AsyncClient, project: Project, length: int, status: int
) -> None:
    response = await client.get(
        f"{API}/issues", params={"project_id": project.id, "search": "x" * length}
    )

    assert response.status_code == status, response.text
