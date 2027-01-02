"""Round trip of the cleanup archives through parquet, and what the cleanup deletes.

``cleanup_old_automation_data`` deletes rows from the database once their parquet
files are uploaded, so those files have to hold what was deleted. The first half of
this file writes frames of the shapes the tasks build and reads them back; the
second half runs the task against the database with a fake storage backend.

This file goes when ``app/worker`` goes. It imports pandas and names pyarrow, so it
would otherwise look like a remaining user of both to whoever decides whether the
two dependencies can be removed.
"""

import io
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pandas as pd
import pyarrow.parquet as pq
import pytest
from sqlalchemy import func, select

from app.models.automation import AutomationInputEvent, InputEventType
from app.models.automation_log import AutomationLog
from app.models.automation_screenshot import AutomationScreenshot
from app.models.automation_session import AutomationSession
from app.models.discovered_state import DiscoveredState
from app.models.project import Project
from app.models.screenshot_input_association import ScreenshotInputAssociation
from app.models.workflow_execution_history import WorkflowExecutionHistory
from app.services.object_storage import object_storage
from app.worker.tasks.automation_cleanup import (
    _prepare_input_event_records,
    _prepare_log_records,
    _prepare_screenshot_records,
    _prepare_session_records,
    cleanup_old_automation_data,
)
from app.worker.tasks.cleanup_utils import (
    dataframe_to_parquet_buffer,
    generate_archive_s3_keys,
)
from tests.test_cleanup_tasks import _patch_async_session_local

WHEN = datetime(2026, 3, 4, 5, 6, 7, 123456, tzinfo=UTC)
LATER = WHEN + timedelta(hours=1, microseconds=1)


def _round_trip(frame: pd.DataFrame) -> pd.DataFrame:
    buffer = dataframe_to_parquet_buffer(frame)
    metadata = pq.ParquetFile(io.BytesIO(buffer.getvalue())).metadata
    codecs = {
        metadata.row_group(group).column(column).compression
        for group in range(metadata.num_row_groups)
        for column in range(metadata.num_columns)
    }
    # A switch to another codec (brotli above all) has to be noticed here.
    assert codecs <= {"SNAPPY"}
    return pd.read_parquet(buffer, engine="pyarrow")


def _values(frame: pd.DataFrame, column: str) -> list[Any]:
    """A column as Python values, with every kind of null as ``None``."""
    return [None if pd.isna(value) else value for value in frame[column]]


def _session(**overrides: Any) -> SimpleNamespace:
    fields: dict[str, Any] = {
        "id": uuid4(),
        "project_id": None,
        "user_id": uuid4(),
        "runner_version": "1.0",
        "runner_os": "linux",
        "runner_hostname": "host",
        "status": "completed",
        "configuration_snapshot": {"a": 1},
        "max_duration_seconds": 28800,
        "created_at": WHEN,
        "ended_at": LATER,
        "logs": [],
        "screenshots": [],
        "input_events": [],
    }
    return SimpleNamespace(**(fields | overrides))


def _screenshot(project_id: UUID | None) -> SimpleNamespace:
    return SimpleNamespace(
        id=uuid4(),
        session_id=uuid4(),
        project_id=project_id,
        name="shot",
        storage_path="a/b.png",
        width=10,
        height=20,
        content_type="image/png",
        automation_metadata={},
        timestamp=WHEN,
        created_at=LATER,
    )


def _input_event(event_type: InputEventType, **overrides: Any) -> SimpleNamespace:
    optional = (
        "mouse_x mouse_y mouse_button drag_from_x drag_from_y drag_to_x drag_to_y "
        "drag_duration drag_path_points drag_avg_speed drag_max_speed text_typed "
        "character_count screenshot_before_id screenshot_after_id"
    ).split()
    fields: dict[str, Any] = dict.fromkeys(optional) | {
        "id": 1,
        "session_id": uuid4(),
        "event_type": event_type,
        "timestamp": WHEN,
        "created_at": LATER,
    }
    return SimpleNamespace(**(fields | overrides))


PROJECT = uuid4()
PROJECT_CASES = pytest.mark.parametrize(
    "project_ids",
    [[PROJECT], [None], [PROJECT, None]],
    ids=["with-project", "without-project", "both"],
)


@PROJECT_CASES
def test_sessions_round_trip(project_ids: list[UUID | None]) -> None:
    sessions = [_session(project_id=project_id) for project_id in project_ids]
    frame = _round_trip(pd.DataFrame(_prepare_session_records(sessions)))

    assert _values(frame, "project_id") == [p and str(p) for p in project_ids]
    assert _values(frame, "id") == [str(s.id) for s in sessions]
    assert _values(frame, "created_at") == [WHEN] * len(sessions)


def test_sessions_keep_the_maximum_duration() -> None:
    frame = _round_trip(pd.DataFrame(_prepare_session_records([_session()])))

    assert _values(frame, "max_duration_seconds") == [28800]


def test_datetimes_keep_the_instant_the_timezone_and_nulls() -> None:
    sessions = [_session(ended_at=None), _session()]
    frame = _round_trip(pd.DataFrame(_prepare_session_records(sessions)))

    assert _values(frame, "ended_at") == [None, LATER]
    assert str(frame["ended_at"].dt.tz) == "UTC"
    assert str(frame["created_at"].dt.tz) == "UTC"


@PROJECT_CASES
def test_screenshots_round_trip(project_ids: list[UUID | None]) -> None:
    session = _session(screenshots=[_screenshot(p) for p in project_ids])
    frame = _round_trip(pd.DataFrame(_prepare_screenshot_records([session])))

    assert _values(frame, "project_id") == [p and str(p) for p in project_ids]
    assert _values(frame, "width") == [10] * len(project_ids)
    assert _values(frame, "timestamp") == [WHEN] * len(project_ids)


def test_logs_round_trip() -> None:
    log = SimpleNamespace(
        id=uuid4(),
        session_id=uuid4(),
        sequence_number=3,
        level="info",
        message="größe",
        log_data={"k": [1]},
        timestamp=WHEN,
        created_at=LATER,
    )
    records = _prepare_log_records([_session(logs=[log])])
    frame = _round_trip(pd.DataFrame(records))

    assert frame.to_dict("records") == records


def test_input_events_round_trip_set_and_null() -> None:
    before = uuid4()
    drag = _input_event(
        InputEventType.MOUSE_DRAGGED,
        mouse_x=4,
        mouse_button="left",
        drag_duration=0.25,
        drag_path_points=[{"x": 1}],
        text_typed="hé",
        character_count=2,
        screenshot_before_id=before,
    )
    bare = _input_event(InputEventType.KEYBOARD_TEXT_TYPED, id=2)
    session = _session(input_events=[drag, bare])
    frame = _round_trip(pd.DataFrame(_prepare_input_event_records([session])))

    assert _values(frame, "event_type") == ["mouse.dragged", "keyboard.text_typed"]
    assert _values(frame, "id") == [1, 2]
    assert _values(frame, "mouse_x") == [4, None]
    assert _values(frame, "mouse_button") == ["left", None]
    assert _values(frame, "drag_duration") == [0.25, None]
    assert _values(frame, "drag_path_points") == ["[{'x': 1}]", None]
    assert _values(frame, "text_typed") == ["hé", None]
    assert _values(frame, "character_count") == [2, None]
    assert _values(frame, "screenshot_before_id") == [str(before), None]
    # Null in every row, so the column has no type of its own.
    assert _values(frame, "screenshot_after_id") == [None, None]


def test_analytics_frames_round_trip() -> None:
    # Built inline by ``archive_old_analytics_to_s3``, so the shape is repeated here.
    events = pd.DataFrame(
        {
            "id": ["1", "2"],
            "event_name": ["login", "login"],
            "user_id": [str(PROJECT), None],
            "timestamp": [WHEN, LATER],
        }
    )
    events["date"] = pd.to_datetime(events["timestamp"]).dt.date
    summary = (
        events.groupby(["date", "event_name"])
        .agg({"id": "count", "user_id": "nunique"})
        .reset_index()
    )
    summary.columns = ["date", "event_name", "event_count", "unique_users"]

    frame = _round_trip(events)
    assert _values(frame, "user_id") == [str(PROJECT), None]
    assert _values(frame, "date") == [date(2026, 3, 4)] * 2
    assert _values(frame, "timestamp") == [WHEN, LATER]
    assert _round_trip(summary).to_dict("records") == [
        {
            "date": date(2026, 3, 4),
            "event_name": "login",
            "event_count": 2,
            "unique_users": 1,
        }
    ]


def test_empty_frame_round_trips() -> None:
    assert _round_trip(pd.DataFrame()).empty


def test_two_runs_on_one_day_write_different_keys() -> None:
    keys = [
        generate_archive_s3_keys("automation", ["sessions"], when)["sessions"]
        for when in (WHEN, WHEN + timedelta(microseconds=1))
    ]

    assert keys[0] == (
        "archives/automation/2026/03/sessions_20260304T050607123456Z.parquet"
    )
    assert keys[0] != keys[1]


class _FakeStorage:
    """Keeps uploads in memory; refuses the keys that contain ``fail_on``."""

    def __init__(self, fail_on: str | None = None) -> None:
        self.fail_on = fail_on
        self.files: dict[str, bytes] = {}

    def upload_file(self, *, file_obj: io.BytesIO, key: str, **_: Any) -> None:
        if self.fail_on and self.fail_on in key:
            raise RuntimeError("storage is down")
        self.files[key] = file_obj.read()

    def archived(self, data_type: str) -> pd.DataFrame:
        (content,) = [v for k, v in self.files.items() if f"/{data_type}_" in k]
        return pd.read_parquet(io.BytesIO(content), engine="pyarrow")


@pytest.fixture
def storage(monkeypatch: pytest.MonkeyPatch) -> _FakeStorage:
    fake = _FakeStorage()
    monkeypatch.setattr(object_storage, "backend", fake)
    return fake


async def _old_session(db, user, project_id: UUID | None = None) -> AutomationSession:
    """An expired session with one log, one screenshot and one input event."""
    old = datetime.now(UTC) - timedelta(days=200)
    session = AutomationSession(
        id=uuid4(),
        project_id=project_id,
        user_id=user.id,
        runner_version="1.0",
        runner_os="linux",
        runner_hostname="host",
        status="completed",
        created_at=old,
    )
    db.add(session)
    await db.flush()
    db.add_all(
        [
            AutomationLog(
                id=uuid4(),
                session_id=session.id,
                sequence_number=1,
                level="info",
                message="m",
                timestamp=old,
            ),
            AutomationScreenshot(
                id=uuid4(),
                session_id=session.id,
                project_id=project_id,
                name="shot",
                storage_path="a/b.png",
                width=1,
                height=1,
                timestamp=old,
            ),
            AutomationInputEvent(
                session_id=session.id,
                event_type=InputEventType.MOUSE_CLICKED,
                timestamp=old,
            ),
        ]
    )
    await db.flush()
    return session


async def _count(db, model: Any) -> int:
    return (await db.execute(select(func.count()).select_from(model))).scalar_one()


CHILDREN = (AutomationLog, AutomationScreenshot, AutomationInputEvent)


@pytest.mark.asyncio
async def test_old_session_with_a_project_is_archived_then_deleted(
    async_db_session, test_user, monkeypatch, storage
) -> None:
    db = async_db_session
    _patch_async_session_local(monkeypatch, db)
    project = Project(name="p", configuration={}, owner_id=test_user.id)
    db.add(project)
    await db.flush()
    session = await _old_session(db, test_user, project.id)
    session_id = str(session.id)

    result = await cleanup_old_automation_data({})

    assert result["status"] == "success", result
    assert result["sessions_archived"] == 1
    assert result["sessions_skipped_unarchived_dependents"] == 0
    for model in (AutomationSession, *CHILDREN):
        assert await _count(db, model) == 0, model
    sessions = storage.archived("sessions")
    assert _values(sessions, "id") == [session_id]
    assert _values(sessions, "project_id") == [str(project.id)]
    assert _values(storage.archived("screenshots"), "project_id") == [str(project.id)]
    assert len(storage.archived("logs")) == len(storage.archived("input_events")) == 1


async def _add_history(db, session: AutomationSession) -> Any:
    db.add(
        WorkflowExecutionHistory(
            session_id=session.id,
            workflow_id="w",
            workflow_name="w",
            execution_status="completed",
            started_at=session.created_at,
        )
    )
    return WorkflowExecutionHistory


async def _add_state(db, session: AutomationSession) -> Any:
    db.add(
        DiscoveredState(
            source_type="automation_session", automation_session_id=session.id
        )
    )
    return DiscoveredState


async def _associate(db, shot_of: AutomationSession, log_of: AutomationSession) -> Any:
    shot = await db.scalar(
        select(AutomationScreenshot.id).where(
            AutomationScreenshot.session_id == shot_of.id
        )
    )
    log = await db.scalar(
        select(AutomationLog.id).where(AutomationLog.session_id == log_of.id)
    )
    db.add(
        ScreenshotInputAssociation(
            screenshot_id=shot, log_id=log, input_type="click", timestamp_diff_ms=1
        )
    )
    return ScreenshotInputAssociation


async def _add_association(db, session: AutomationSession) -> Any:
    return await _associate(db, session, session)


@pytest.mark.asyncio
@pytest.mark.parametrize("add_dependent", [_add_history, _add_state, _add_association])
async def test_session_with_an_unarchived_dependent_is_kept_and_counted(
    async_db_session, test_user, monkeypatch, storage, add_dependent
) -> None:
    db = async_db_session
    _patch_async_session_local(monkeypatch, db)
    kept = (await _old_session(db, test_user)).id
    dependent = await add_dependent(db, await db.get(AutomationSession, kept))
    await db.flush()

    # Alone, it takes the early return.
    result = await cleanup_old_automation_data({})
    assert result["status"] == "success", result
    assert result["sessions_archived"] == 0
    assert result["sessions_skipped_unarchived_dependents"] == 1
    assert storage.files == {}

    # Beside a session that can go, only that one goes.
    gone = str((await _old_session(db, test_user)).id)
    result = await cleanup_old_automation_data({})
    assert result["sessions_archived"] == 1, result
    assert result["sessions_skipped_unarchived_dependents"] == 1
    assert _values(storage.archived("sessions"), "id") == [gone]
    assert (await db.execute(select(AutomationSession.id))).scalars().all() == [kept]
    for model in (dependent, *CHILDREN):
        assert await _count(db, model) == 1, model


@pytest.mark.asyncio
async def test_association_between_two_sessions_keeps_both(
    async_db_session, test_user, monkeypatch, storage
) -> None:
    db = async_db_session
    _patch_async_session_local(monkeypatch, db)
    first = await _old_session(db, test_user)
    second = await _old_session(db, test_user)
    await _associate(db, first, second)
    await db.flush()

    result = await cleanup_old_automation_data({})

    assert result["sessions_skipped_unarchived_dependents"] == 2, result
    assert await _count(db, AutomationSession) == 2
    assert await _count(db, ScreenshotInputAssociation) == 1


@pytest.mark.asyncio
async def test_failed_upload_deletes_nothing(
    async_db_session, test_user, monkeypatch, storage
) -> None:
    db = async_db_session
    _patch_async_session_local(monkeypatch, db)
    await _old_session(db, test_user)
    storage.fail_on = "/logs_"

    result = await cleanup_old_automation_data({})

    assert result["status"] == "partial_success", result
    for model in (AutomationSession, *CHILDREN):
        assert await _count(db, model) == 1, model
