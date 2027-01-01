"""The reach walk in ``tests/_project_reach.py`` finds what it must, and the checks
it trusts refuse a stranger.

The walk cases run on the small app below, so each one depends on one rule. The
check cases run the real functions on the test database.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any, Protocol
from uuid import UUID, uuid4

import pytest
from fastapi import (
    APIRouter,
    Depends,
    FastAPI,
    HTTPException,
    WebSocket,
)
from pydantic import BaseModel
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.responses import PlainTextResponse
from starlette.routing import Route

from app.auth.config import current_active_user, current_superuser
from app.db.base import Base
from app.db.session import get_async_db
from app.models.execution_issue import ExecutionIssue
from app.models.organization import PermissionLevel, ProjectAccessControl
from app.models.project import Project
from app.models.task_run import TaskRun, TaskRunSession
from app.models.user import User
from app.services.permission_service import PermissionService, permission_service
from app.services.permissions.project_access import can_user_access_project
from app.utils import authorization
from tests import _project_reach as reach

ISSUES = "project.execution_issues"

# --------------------------------------------------------------------------- #
# The small app
# --------------------------------------------------------------------------- #

router = APIRouter()


async def _read_issues(db: AsyncSession, project_id: UUID) -> list[ExecutionIssue]:
    query = select(ExecutionIssue).where(ExecutionIssue.run_id == project_id)
    return list((await db.execute(query)).scalars().all())


class IssueService:
    async def issues_of(self, db: AsyncSession, project_id: UUID) -> list[Any]:
        return await _read_issues(db, project_id)

    async def ping(self) -> str:
        return "pong"


issue_service = IssueService()


def get_issue_service() -> IssueService:
    return IssueService()


def untyped_service():
    return globals()["issue_service"]


def get_permission_service() -> PermissionService:
    return permission_service


async def checked_project_id(
    project_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    user: User = Depends(current_active_user),
) -> UUID:
    if not await can_user_access_project(db, user.id, project_id, PermissionLevel.VIEW):
        raise HTTPException(status_code=404)
    return project_id


async def verify_project_access(project_id: UUID) -> None:
    """Has the name of a check and checks nothing."""


@router.get("/no-check/{project_id}")
async def no_check(project_id: UUID, db: AsyncSession = Depends(get_async_db)):
    return await _read_issues(db, project_id)


@router.get("/no-data")
async def no_data(service: IssueService = Depends(get_issue_service)):
    return await service.ping()


@router.get("/by-hand/{project_id}")
async def by_hand(
    project_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    user: User = Depends(current_active_user),
):
    project = await db.get_one(Project, project_id)
    authorization.verify_project_access(project, user)
    return await _read_issues(db, project_id)


@router.get("/as-dependency/{project_id}")
async def as_dependency(
    project_id: UUID = Depends(checked_project_id),
    db: AsyncSession = Depends(get_async_db),
):
    return await _read_issues(db, project_id)


@router.get("/through-instance/{project_id}")
async def through_instance(
    project_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    service: IssueService = Depends(get_issue_service),
):
    return await service.issues_of(db, project_id)


@router.get("/raw-sql")
async def raw_sql(db: AsyncSession = Depends(get_async_db)):
    return (await db.execute(text("SELECT id FROM project.execution_issues"))).all()


@router.get("/local-import/{project_id}")
async def local_import(project_id: UUID, db: AsyncSession = Depends(get_async_db)):
    from tests.test_project_reach import _read_issues as read

    return await read(db, project_id)


@router.get("/same-name/{project_id}")
async def same_name(project_id: UUID, db: AsyncSession = Depends(get_async_db)):
    await verify_project_access(project_id)
    return await _read_issues(db, project_id)


@router.get("/lost-call")
async def lost_call(
    db: AsyncSession = Depends(get_async_db),
    service: Any = Depends(untyped_service),
):
    return await service.issues_of(db, uuid4())


@router.get("/lost-getattr")
async def lost_getattr(
    db: AsyncSession = Depends(get_async_db),
    service: Any = Depends(untyped_service),
):
    read = getattr(service, "issues_of")  # noqa: B009
    return await read(db, uuid4())


@router.get("/lost-after-a-model")
async def lost_after_a_model(
    db: AsyncSession = Depends(get_async_db),
    build: Any = Depends(untyped_service),
):
    return await build(User).issues_of(db, uuid4())


@router.get("/picked-method/{name}")
async def picked_method(
    name: str,
    db: AsyncSession = Depends(get_async_db),
    service: IssueService = Depends(get_issue_service),
):
    return await getattr(service, name)(db, uuid4())


@router.get("/picked-method-in-a-variable/{name}")
async def picked_method_in_a_variable(
    name: str,
    db: AsyncSession = Depends(get_async_db),
    service: IssueService = Depends(get_issue_service),
):
    read = getattr(service, name, None)
    return await read(db, uuid4()) if read else None


@router.get("/unknown-callback/{name}")
async def unknown_callback(name: str, readers: Any = Depends(untyped_service)):
    read = readers.by_name[name]
    return await read()


async def _twice(step: Callable[[], Awaitable[Any]]) -> Any:
    await step()
    return await step()


@router.get("/given-callback/{project_id}")
async def given_callback(project_id: UUID, db: AsyncSession = Depends(get_async_db)):
    return await _twice(lambda: _read_issues(db, project_id))


class Switch:
    def __init__(self) -> None:
        self._readers: dict[str, Callable[..., Any]] = {"issues": self._issues}

    async def _issues(self, db: AsyncSession, project_id: UUID) -> Any:
        return await _read_issues(db, project_id)

    async def read(self, kind: str, db: AsyncSession, project_id: UUID) -> Any:
        return await self._readers[kind](db, project_id)


switch = Switch()


@router.get("/switched/{project_id}/{kind}")
async def switched(
    project_id: UUID, kind: str, db: AsyncSession = Depends(get_async_db)
):
    return await switch.read(kind, db, project_id)


@router.get("/untyped-sql")
async def untyped_sql(
    driver: Any = Depends(untyped_service), statement: Any = Depends(untyped_service)
):
    return await driver.fetch(statement)


@router.websocket("/ws/relay")
async def relay(websocket: WebSocket) -> None:
    await websocket.accept()
    await websocket.send_text(await websocket.receive_text())


@router.get("/organization-only/{project_id}")
async def organization_only(
    project_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    user: User = Depends(current_active_user),
):
    await permission_service.check_organization_membership(db, user.id, project_id)
    return await _read_issues(db, project_id)


@router.get("/service-provider/{project_id}")
async def service_provider(
    project_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    user: User = Depends(current_active_user),
    service: PermissionService = Depends(get_permission_service),
):
    if not await service.can_user_access_project(
        db, user.id, project_id, PermissionLevel.VIEW
    ):
        raise HTTPException(status_code=404)
    return await _read_issues(db, project_id)


class Relay:
    async def run(self, db: AsyncSession, project_id: UUID) -> Any:
        await self.admit(db, project_id)
        return await _read_issues(db, project_id)

    async def admit(self, db: AsyncSession, project_id: UUID) -> None:
        """Checks nothing."""


class CheckedRelay(Relay):
    async def admit(self, db: AsyncSession, project_id: UUID) -> None:
        await can_user_access_project(db, uuid4(), project_id, PermissionLevel.VIEW)


class OpenRelay(Relay):
    async def admit(self, db: AsyncSession, project_id: UUID) -> None:
        """Checks nothing."""


@router.get("/sibling/{project_id}")
async def sibling(project_id: UUID, db: AsyncSession = Depends(get_async_db)):
    return await OpenRelay().run(db, project_id)


async def one_of_several(relay: Relay, db: AsyncSession, project_id: UUID) -> Any:
    return await relay.run(db, project_id)


class Admits(Protocol):
    async def admit(self, db: AsyncSession, project_id: UUID) -> None: ...


class Gate:
    async def admit(self, db: AsyncSession, project_id: UUID) -> None:
        await can_user_access_project(db, uuid4(), project_id, PermissionLevel.VIEW)


async def one_implementer(door: Admits, db: AsyncSession, project_id: UUID) -> Any:
    await door.admit(db, project_id)
    return await _read_issues(db, project_id)


async def one_of_a_union(
    door: Gate | IssueService, db: AsyncSession, project_id: UUID
) -> Any:
    if isinstance(door, Gate):
        await door.admit(db, project_id)
    return await _read_issues(db, project_id)


async def not_a_union(door: Gate | None, db: AsyncSession, project_id: UUID) -> Any:
    if door is not None:
        await door.admit(db, project_id)
    return await _read_issues(db, project_id)


class FilterBody(BaseModel):
    project_id: UUID


@router.post("/project-id-only")
async def project_id_only(body: FilterBody) -> str:
    return str(body.project_id)


@router.get("/built-sql")
async def built_sql(table: str, db: AsyncSession = Depends(get_async_db)):
    return (await db.execute(text(f"SELECT 1 FROM {table}"))).all()


@router.get("/fixed-sql")
async def fixed_sql(db: AsyncSession = Depends(get_async_db)):
    where = " AND ".join(["1 = 1", "2 = 2"])
    return (await db.execute(text(f"SELECT 1 WHERE {where}"))).all()


@router.get("/evaluated")
async def evaluated() -> Any:
    return eval("1 + 1")  # noqa: S307


@router.get("/user-filtered")
async def user_filtered(
    db: AsyncSession = Depends(get_async_db),
    user: User = Depends(current_active_user),
):
    query = select(TaskRun).where(TaskRun.created_by_user_id == user.id)
    return (await db.execute(query)).scalars().all()


async def _own_rows[T: Base](db: AsyncSession, model: type[T], user_id: UUID) -> Any:
    query = select(model).where(model.created_by_user_id == user_id)  # type: ignore
    return (await db.execute(query)).scalars().all()


@router.get("/user-generic")
async def user_generic(
    db: AsyncSession = Depends(get_async_db),
    user: User = Depends(current_active_user),
):
    return await _own_rows(db, TaskRun, user.id)


@router.get("/user-tested/{run_id}")
async def user_tested(
    run_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    user: User = Depends(current_active_user),
):
    result = await db.execute(select(TaskRun).where(TaskRun.id == run_id))
    run = result.scalar_one_or_none()
    if run is None or run.created_by_user_id != user.id:
        raise HTTPException(status_code=404)
    return run


@router.get("/user-related")
async def user_related(
    db: AsyncSession = Depends(get_async_db),
    user: User = Depends(current_active_user),
):
    mine = TaskRunSession.task_run.has(created_by_user_id=user.id)
    return (await db.execute(select(TaskRunSession).where(mine))).scalars().all()


@router.get("/user-related-to-none")
async def user_related_to_none(db: AsyncSession = Depends(get_async_db)):
    nobody = TaskRunSession.task_run.has(created_by_user_id=None)
    return (await db.execute(select(TaskRunSession).where(nobody))).scalars().all()


@router.get("/user-compared-with-none")
async def user_compared_with_none(db: AsyncSession = Depends(get_async_db)):
    nobody = None
    query = select(TaskRun).where(
        TaskRun.created_by_user_id == None,  # noqa: E711
        TaskRun.created_by_user_id != nobody,
    )
    run = (await db.execute(query)).scalars().first()
    if run is None or run.created_by_user_id is None:
        raise HTTPException(status_code=404)
    return run


@router.post("/user-assigned/{run_id}")
async def user_assigned(
    run_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    user: User = Depends(current_active_user),
):
    run = await db.get_one(TaskRun, run_id)
    run.created_by_user_id = user.id
    db.add(TaskRun(created_by_user_id=user.id))
    return {"owner": run.created_by_user_id}


@router.get("/owner-compared/{project_id}")
async def owner_compared(
    project_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    user: User = Depends(current_active_user),
):
    project = await db.get_one(Project, project_id)
    if project.owner_id != user.id:
        raise HTTPException(status_code=404)
    return project


@router.get("/owner-compared-with-none/{project_id}")
async def owner_compared_with_none(
    project_id: UUID, db: AsyncSession = Depends(get_async_db)
):
    project = await db.get_one(Project, project_id)
    if project.owner_id == None:  # noqa: E711
        raise HTTPException(status_code=404)
    return project


@router.get("/owner-passed-on/{project_id}")
async def owner_passed_on(project_id: UUID, db: AsyncSession = Depends(get_async_db)):
    project = await db.get_one(Project, project_id)
    return await db.get(User, project.owner_id)


@router.get("/admin")
async def admin(
    db: AsyncSession = Depends(get_async_db),
    user: User = Depends(current_active_user),
):
    authorization.verify_superuser(user)
    return (await db.execute(select(Project))).scalars().all()


@router.get("/admin-in-name")
async def admin_in_name(db: AsyncSession = Depends(get_async_db)):
    """verify_superuser"""
    verify_superuser = "app.utils.authorization.verify_superuser"
    return verify_superuser, (await db.execute(select(Project))).scalars().all()


async def unreached_reader(db: AsyncSession) -> Any:
    return (await db.execute(select(ExecutionIssue))).all()


#: Only what the small app needs, so that the rules look at nothing else.
SMALL_PACKAGES = (
    __name__,
    "app.services.permissions",
    "app.utils.authorization",
)


def small_walk(**options: Any) -> reach.Walk:
    return reach.Walk(
        base=Base,
        checks=map(reach.resolve_dotted, reach.PROJECT_CHECKS),
        structural=[checked_project_id],
        packages=SMALL_PACKAGES,
        **options,
    )


def small_app() -> FastAPI:
    small = FastAPI()
    small.include_router(router)
    return small


@pytest.fixture(scope="module")
def walked() -> tuple[reach.Walk, dict[str, reach.Operation], reach.Result]:
    walk, routes = small_walk(), small_app().routes
    operations = {o.path: o for o in reach.enumerate_operations(routes)}
    return walk, operations, reach.walk_routes(walk, routes)


@pytest.fixture(scope="module")
def records(walked: Any) -> dict[str, reach.Record]:
    return {r.path.split("/{")[0]: r for r in walked[2].records}


# --------------------------------------------------------------------------- #
# Reach and checks
# --------------------------------------------------------------------------- #


def test_a_route_without_a_check_is_reported(records: Any) -> None:
    record = records["/no-check"]
    assert record.tables == [ISSUES]
    assert record.protection == "none"
    assert record.unchecked


def test_a_service_in_sight_does_not_reach_all_its_methods(records: Any) -> None:
    assert records["/no-data"].tables == []
    assert not records["/no-data"].unchecked


def test_a_check_called_by_hand_is_reach_only(records: Any) -> None:
    record = records["/by-hand"]
    assert ISSUES in record.tables
    assert record.protection == "reach-only"
    assert "app.utils.authorization:verify_project_access" in record.checks


def test_a_check_as_a_dependency_is_structural(records: Any) -> None:
    assert ISSUES in records["/as-dependency"].tables
    assert records["/as-dependency"].protection == "structural"


def test_a_query_behind_a_service_instance_is_found(records: Any) -> None:
    assert records["/through-instance"].tables == [ISSUES]
    assert records["/through-instance"].unchecked


def test_raw_sql_is_found(records: Any) -> None:
    assert records["/raw-sql"].tables == [ISSUES]


def test_an_import_inside_a_function_is_followed(records: Any) -> None:
    assert records["/local-import"].tables == [ISSUES]


def test_a_name_alone_is_not_a_check(records: Any) -> None:
    assert records["/same-name"].checks == []
    assert records["/same-name"].unchecked


def test_asking_about_the_organization_is_not_a_project_check(records: Any) -> None:
    record = records["/organization-only"]
    assert ISSUES in record.tables
    assert record.checks == []
    assert record.unchecked


def test_a_dependency_that_provides_a_service_is_not_structural(records: Any) -> None:
    assert records["/service-provider"].protection == "reach-only"


def test_a_sibling_class_does_not_lend_its_check(records: Any) -> None:
    assert records["/sibling"].tables == [ISSUES]
    assert records["/sibling"].checks == []


@pytest.mark.parametrize(
    ("handler", "counts"),
    [
        (one_of_several, False),
        (one_implementer, False),
        (one_of_a_union, False),
        (not_a_union, True),
    ],
)
def test_a_check_in_one_of_several_classes_does_not_count(
    handler: Any, counts: bool
) -> None:
    walk = small_walk()
    starts = walk.nodes(handler)
    assert ISSUES in walk.reached_tables(walk.reach(starts))
    assert can_user_access_project in {f.fn for f in walk.reach(starts)}
    certain = {f.fn for f in walk.reach(starts, certain=True)}
    assert (can_user_access_project in certain) is counts


def test_a_function_table_kept_on_the_instance_is_followed(records: Any) -> None:
    assert records["/switched"].tables == [ISSUES]


def test_a_function_given_to_a_helper_is_followed(records: Any) -> None:
    assert records["/given-callback"].tables == [ISSUES]
    assert records["/given-callback"].rules == {}


TWO_ON_A_LINE = (lambda: 1, lambda: 2)


def test_two_lambdas_on_one_line_are_an_error() -> None:
    with pytest.raises(reach.ReachError, match="<lambda> start on one line"):
        small_walk().reach(small_walk().nodes(TWO_ON_A_LINE[1]))


# --------------------------------------------------------------------------- #
# Rules R1 to R5
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("path", ["/lost-call", "/lost-getattr", "/lost-after-a-model"])
def test_r1_reports_a_call_the_walk_lost(records: Any, path: str) -> None:
    assert records[path].tables == []
    assert records[path].rules == {"R1": ["issues_of"]}


def test_r1_ignores_framework_names_and_says_which() -> None:
    ignored = reach.framework_names()
    assert {"get", "execute", "strip", "scalars"} <= ignored
    assert "issues_of" not in ignored


def test_r2_reports_a_reader_no_route_reaches(walked: Any) -> None:
    unreached = walked[2].unreached
    assert unreached[f"{__name__}:unreached_reader"] == [ISSUES]
    assert f"{__name__}:_read_issues" not in unreached


def test_r3_reports_a_project_id_that_touches_nothing(records: Any) -> None:
    assert records["/project-id-only"].rules == {"R3": ["project_id"]}
    assert "R3" not in records["/no-check"].rules


def test_r4_reports_sql_built_at_run_time_and_eval(records: Any) -> None:
    assert records["/built-sql"].rules == {"R4": [f"{__name__}:built_sql: sql"]}
    assert records["/evaluated"].rules == {"R4": [f"{__name__}:evaluated: eval"]}
    assert records["/fixed-sql"].rules == {}
    assert records["/untyped-sql"].rules == {"R4": [f"{__name__}:untyped_sql: sql"]}


@pytest.mark.parametrize(
    "handler", [picked_method, picked_method_in_a_variable, unknown_callback]
)
def test_r4_reports_a_call_of_an_unknown_function(records: Any, handler: Any) -> None:
    record = records["/" + handler.__name__.replace("_", "-")]
    assert record.rules == {
        "R4": [f"{reach.dotted(handler)}: call of an unknown function"]
    }


def test_r5_reports_a_socket_without_a_query(records: Any) -> None:
    assert records["/ws/relay"].tables == []
    assert records["/ws/relay"].rules == {"R5": ["no check"]}


# --------------------------------------------------------------------------- #
# Proofs for reviewed rows
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize(
    ("path", "proven"),
    [
        ("/user-filtered", True),
        ("/user-generic", True),
        ("/user-tested/{run_id}", True),
        ("/user-related", True),
        ("/user-related-to-none", False),
        ("/user-compared-with-none", False),
        ("/user-assigned/{run_id}", False),
        ("/no-check/{project_id}", False),
    ],
)
def test_a_user_column_must_be_compared(walked: Any, path: str, proven: bool) -> None:
    walk, operations, _ = walked
    found = walk.compares_user_column(operations[path], TaskRun, "created_by_user_id")
    assert found is proven


def test_a_user_column_must_belong_to_an_owned_model(walked: Any) -> None:
    walk, operations, _ = walked
    assert not walk.compares_user_column(operations["/user-filtered"], User, "id")


@pytest.mark.parametrize(
    ("path", "proven"),
    [
        ("/owner-compared/{project_id}", True),
        ("/owner-compared-with-none/{project_id}", False),
        ("/owner-passed-on/{project_id}", False),
    ],
)
def test_an_owner_must_be_compared(walked: Any, path: str, proven: bool) -> None:
    walk, operations, _ = walked
    assert walk.handler_compares_owner(operations[path]) is proven


@pytest.mark.parametrize(
    ("path", "proven"), [("/admin", True), ("/admin-in-name", False)]
)
def test_an_admin_check_must_be_reached(walked: Any, path: str, proven: bool) -> None:
    walk, operations, _ = walked
    check = reach.resolve_dotted("app.utils.authorization.verify_superuser")
    assert walk.reaches(operations[path], check) is proven


# --------------------------------------------------------------------------- #
# Enumeration, tables and the registry
# --------------------------------------------------------------------------- #


def test_mounts_are_entered_and_methods_are_separate() -> None:
    inner, outer = FastAPI(), FastAPI()
    inner.add_api_route("/both", no_data, methods=["GET", "POST"])
    outer.mount("/inner", inner)
    keys = [o.key for o in reach.enumerate_operations(outer.routes)]
    assert keys == ["GET /inner/both", "POST /inner/both"]


def test_every_handler_behind_a_shared_key_is_kept() -> None:
    app = FastAPI()
    app.add_api_route("/same", no_data)
    app.add_api_route("/same", raw_sql)
    handlers = [o.endpoint for o in reach.enumerate_operations(app.routes)]
    assert handlers == [no_data, raw_sql]


def test_an_unknown_route_type_is_an_error() -> None:
    async def page(request: Any) -> PlainTextResponse:
        return PlainTextResponse("")

    with pytest.raises(reach.ReachError, match="/page"):
        reach.enumerate_operations([Route("/page", page)])


def test_a_table_with_a_project_id_must_be_declared() -> None:
    walk = small_walk(declared={})
    assert walk.tables.undeclared == tuple(sorted(reach.DECLARED_OWNERSHIP))
    with pytest.raises(reach.ReachError, match="project.unified_workflows"):
        reach.walk_routes(walk, [])


def test_the_owned_tables_follow_the_schema() -> None:
    tables = reach.owned_tables(Base, reach.DECLARED_OWNERSHIP)
    assert tables.undeclared == ()
    assert tables.stale_declarations == ()
    assert {"project.projects", "project.task_runs", ISSUES} <= tables.derived
    # Two foreign keys away from the project.
    assert "project.task_run_findings" in tables.derived
    assert "auth.users" not in tables.owned


@pytest.mark.parametrize(
    ("sql", "found"),
    [
        ("SELECT 1 FROM project.execution_issues", {ISSUES}),
        ('DELETE FROM "project"."execution_issues"', {ISSUES}),
        ("select * from execution_issues i", {ISSUES}),
        ("SELECT 1 FROM coord.execution_issues", set()),
        ("SELECT 1 FROM execution_issues_archive", set()),
        ("the execution_issues of a run", set()),
    ],
)
def test_sql_text_names_a_table(sql: str, found: set[str]) -> None:
    tables = reach.owned_tables(Base, reach.DECLARED_OWNERSHIP)
    assert tables.in_sql(sql) == found


def test_the_live_app_enumerates() -> None:
    from app.main import app

    operations = reach.enumerate_operations(app.routes)
    print(f"operations enumerated: {len(operations)}")
    assert len(operations) > 1200


def test_the_registry_names_functions() -> None:
    checks = [*reach.PROJECT_CHECKS, *reach.STRUCTURAL_CHECKS]
    resolved = [reach.resolve_dotted(path) for path in checks]
    assert len(set(resolved)) == len(checks) > 0


def test_a_registry_entry_that_is_gone_is_an_error() -> None:
    with pytest.raises(reach.ReachError):
        reach.resolve_dotted("app.utils.authorization.no_such_check")
    with pytest.raises(reach.ReachError):
        reach.resolve_dotted("app.models.organization.PermissionLevel")


def test_an_older_checkout_is_walked_without_the_checks_it_lacks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    gone = "app.utils.authorization.no_such_check"
    monkeypatch.setattr(reach, "PROJECT_CHECKS", (*reach.PROJECT_CHECKS, gone))
    with pytest.raises(reach.ReachError, match="no_such_check"):
        reach.app_walk()
    absent: list[str] = []
    assert can_user_access_project in reach.app_walk(absent).checks
    assert absent == [gone]


# --------------------------------------------------------------------------- #
# Every registered check refuses a stranger
# --------------------------------------------------------------------------- #

Check = Callable[[Any, AsyncSession, Project, User], Awaitable[bool]]


async def _bool_with_level(
    fn: Any, db: AsyncSession, project: Project, user: User
) -> bool:
    return bool(await fn(db, user.id, project.id, PermissionLevel.VIEW))


async def _level(fn: Any, db: AsyncSession, project: Project, user: User) -> bool:
    return await fn(db, user.id, project.id) is not None


async def _listed(fn: Any, db: AsyncSession, project: Project, user: User) -> bool:
    return project.id in {p.id for p in await fn(db, user.id)}


async def _service_level(
    fn: Any, db: AsyncSession, project: Project, user: User
) -> bool:
    return await fn(permission_service, db, user.id, project.id) is not None


async def _service_bool(
    fn: Any, db: AsyncSession, project: Project, user: User
) -> bool:
    level = PermissionLevel.VIEW
    return bool(await fn(permission_service, db, user.id, project.id, level))


async def _service_listed(
    fn: Any, db: AsyncSession, project: Project, user: User
) -> bool:
    return project.id in {p.id for p in await fn(permission_service, db, user.id)}


async def _loaded_raises(
    fn: Any, db: AsyncSession, project: Project, user: User
) -> bool:
    fn(project, user)
    return True


async def _loaded_bool(fn: Any, db: AsyncSession, project: Project, user: User) -> bool:
    return bool(fn(project, user))


async def _found(fn: Any, db: AsyncSession, project: Project, user: User) -> bool:
    return await fn(db, project.id, user.id) is not None


async def _path_type(fn: Any, db: AsyncSession, project: Project, user: User) -> bool:
    return await fn(project.id, db, user) == project.id


def _raises(last: Callable[[Project, User], tuple[Any, ...]]) -> Check:
    async def call(fn: Any, db: AsyncSession, project: Project, user: User) -> bool:
        await fn(db, *last(project, user))
        return True

    return call


_by_user = _raises(lambda p, u: (p.id, u))
_by_user_and_level = _raises(lambda p, u: (p.id, u, PermissionLevel.VIEW))
_by_user_and_word = _raises(lambda p, u: (p.id, u, "view"))

#: How to ask each check, and whether it admits a user who may view the project
#: (else only the owner, or a user who may edit it).
ASK: dict[str, tuple[Check, bool]] = {
    "app.services.permissions.project_access.can_user_access_project": (
        _bool_with_level,
        True,
    ),
    "app.services.permissions.project_access.get_user_permission_level": (_level, True),
    "app.services.permissions.project_access.get_user_accessible_projects": (
        _listed,
        True,
    ),
    "app.services.permissions.permission_service.PermissionService"
    ".can_user_access_project": (_service_bool, True),
    "app.services.permissions.permission_service.PermissionService"
    ".get_user_permission_level": (_service_level, True),
    "app.services.permissions.permission_service.PermissionService"
    ".get_user_accessible_projects": (_service_listed, True),
    "app.utils.authorization.verify_project_access": (_loaded_raises, False),
    "app.utils.authorization.is_project_owner": (_loaded_bool, False),
    "app.utils.permission_utils.check_project_permission": (
        _raises(lambda p, u: (p.id, u.id, PermissionLevel.VIEW)),
        True,
    ),
    "app.crud.project.get_owned_project": (_found, False),
    "app.api.v1.endpoints.ai_prompts.verify_project_access": (_by_user, False),
    "app.api.v1.endpoints.code_packages.verify_project_access": (
        _raises(lambda p, u: (p.id, u.id)),
        False,
    ),
    "app.api.v1.endpoints.collaboration.verify_project_permission": (
        _by_user_and_word,
        True,
    ),
    "app.api.v1.endpoints.conflicts.verify_project_permission": (
        _by_user_and_word,
        True,
    ),
    "app.api.v1.endpoints.custom_functions.verify_project_access": (_by_user, False),
    "app.api.v1.endpoints.element_annotations._check_project_access": (_by_user, True),
    "app.api.v1.endpoints.integration_testing.verify_project_access": (
        _raises(lambda p, u: (str(p.id), u.id)),
        False,
    ),
    "app.api.v1.endpoints.rag_builder.check_project_access": (_by_user_and_level, True),
    "app.api.v1.endpoints.rag_dashboard.check_project_access": (
        _by_user_and_level,
        True,
    ),
    "app.api.project_deps.readable_project_id": (_path_type, True),
    "app.api.project_deps.writable_project_id": (_path_type, False),
}


def test_every_registered_check_is_asked() -> None:
    assert set(ASK) == {*reach.PROJECT_CHECKS, *reach.STRUCTURAL_CHECKS}


async def _new_user(db: AsyncSession, name: str) -> User:
    tag = f"{name}_{uuid4().hex[:10]}"
    user = User(
        email=f"{tag}@example.com", username=tag, is_active=True, is_verified=True
    )
    db.add(user)
    await db.flush()
    return user


async def _admits(ask: Check, *args: Any) -> bool:
    try:
        return await ask(*args)
    except HTTPException as refusal:
        assert refusal.status_code in (403, 404)
        return False


@pytest.mark.asyncio
@pytest.mark.parametrize("path", [*reach.PROJECT_CHECKS, *reach.STRUCTURAL_CHECKS])
async def test_a_check_refuses_a_stranger_and_admits_a_member(
    path: str, async_db_session: AsyncSession
) -> None:
    db = async_db_session
    owner, member, stranger = [
        await _new_user(db, name) for name in ("owner", "member", "stranger")
    ]
    project = Project(name="shared", configuration={}, owner_id=owner.id)
    other = Project(name="other", configuration={}, owner_id=stranger.id)
    db.add_all([project, other])
    await db.flush()
    db.add(
        ProjectAccessControl(
            project_id=project.id,
            user_id=member.id,
            permission_level=PermissionLevel.VIEW.value,
        )
    )
    await db.flush()

    ask, admits_shared = ASK[path]
    check = reach.resolve_dotted(path)
    assert await _admits(ask, check, db, project, stranger) is False
    assert await _admits(ask, check, db, project, owner) is True
    assert await _admits(ask, check, db, project, member) is admits_shared


def test_the_sign_in_dependencies_are_known(walked: Any) -> None:
    """The handler's own comparison counts, a sign-in dependency's does not."""
    for call in (current_active_user, current_superuser):
        modules = {f.__module__ for f in reach.functions_of(call)}
        assert all(m.startswith(reach.SIGN_IN_MODULES) for m in modules)
