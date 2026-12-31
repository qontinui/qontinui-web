"""
Service for Unified Workflow business logic.

Handles workflow CRUD, duplication, import/export, and response mapping.

What is stored
--------------
``POST`` / ``PUT /api/v1/unified-workflows`` keep every field of the canonical
``UnifiedWorkflow`` and any field web does not know, in ``UnifiedWorkflow.definition``
(JSONB). :mod:`app.services.workflow_definition` gives each field one name, drops a
null that the runner refuses, and answers 422 for a workflow it could not parse.
The typed ORM columns (``name``, ``setup_steps``, ``provider``, ...) are a
*derived denormalized index* projected from ``definition`` via the single
:func:`_project_definition_to_columns` function; dispatch + list/search read
those columns. The runner updates the columns and never ``definition``, so a read
takes a field that has a column from the column: see :func:`_stored_definition`.

The request body is a ``dict``, not the generated ``UnifiedWorkflow`` model. That model
refuses unknown fields, and storing its output would rewrite the steps. It only
validates: what is stored is what was sent, cleaned.
"""

import json
from datetime import datetime
from typing import Any
from uuid import UUID

import structlog
from fastapi import HTTPException, status
from pydantic import BaseModel
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.driver_errors import UNIQUE_VIOLATION, sqlstate
from app.models.organization import PermissionLevel
from app.models.task_run import TaskRun
from app.models.unified_workflow import UnifiedWorkflow
from app.repositories.unified_workflow import UnifiedWorkflowRepository
from app.services.workflow_access import get_accessible_workflow
from app.services.workflow_definition import (
    canonical_keys,
    clean_definition,
    validate_definition,
)
from app.utils.permission_utils import check_project_permission

logger = structlog.get_logger(__name__)


# =============================================================================
# Canonical <-> column projection
# =============================================================================
#
# The canonical payload is camelCase (see qontinui-schemas `UnifiedWorkflow`).
# Step arrays (`setupSteps`, ...) carry FullRunnerStep-shaped objects whose
# *own* fields are already camelCase (`autoFix`, `criterionIds`, `phase`, ...)
# — the same JSON the typed `*_steps` columns store today (the previous code
# stored `FullRunnerStep.model_dump(mode="json")`, which emits exactly these
# camelCase keys). So step projection is a verbatim pass-through: we copy the
# canonical step objects into the columns untouched.

# Maps a typed ORM column kwarg (snake_case) -> the canonical key (camelCase)
# that feeds it, paired with the default to use when the key is absent. Mirrors
# the defaults previously baked into `_model_to_response` so list/search/dispatch
# behaviour is unchanged for older rows.
_COLUMN_SOURCES: dict[str, tuple[str, Any]] = {
    "description": ("description", ""),
    "category": ("category", "general"),
    "tags": ("tags", []),
    "setup_steps": ("setupSteps", []),
    "verification_steps": ("verificationSteps", []),
    "agentic_steps": ("agenticSteps", []),
    "completion_steps": ("completionSteps", []),
    # None means no cap, to the runner too.
    "max_iterations": ("maxIterations", None),
    "timeout_seconds": ("timeoutSeconds", None),
    "provider": ("provider", None),
    "model": ("model", None),
    "skip_ai_summary": ("skipAiSummary", False),
    "log_watch_enabled": ("logWatchEnabled", True),
    "health_check_enabled": ("healthCheckEnabled", True),
    "health_check_urls": ("healthCheckUrls", []),
    "preflight_check_enabled": ("preflightCheckEnabled", True),
    "log_source_selection": ("logSourceSelection", "default"),
    "context_ids": ("contextIds", []),
    "disabled_context_ids": ("disabledContextIds", []),
    "auto_include_contexts": ("autoIncludeContexts", True),
    "prompt_template": ("promptTemplate", None),
    "enable_sweep": ("enableSweep", False),
    "max_sweep_iterations": ("maxSweepIterations", 5),
    "generated_by_task_run_id": ("generatedByTaskRunId", None),
    "stages": ("stages", None),
    "stop_on_failure": ("stopOnFailure", False),
    "approval_gate": ("approvalGate", False),
    "reflection_mode": ("reflectionMode", True),
    "constraint_overrides": ("constraintOverrides", {}),
    "model_overrides": ("modelOverrides", {}),
    "completion_prompts_first": ("completionPromptsFirst", False),
    "is_favorite": ("isFavorite", False),
    "ai_reviewed": ("aiReviewed", True),
    "strict_cwd": ("strictCwd", False),
    "enforce_token_budget": ("enforceTokenBudget", False),
    "flow_control_json": ("flowControlJson", None),
    "phase_timeouts_json": ("phaseTimeoutsJson", None),
    "tool_tags": ("toolTags", []),
    "dependency_graph": ("dependencyGraph", None),
    "cost_annotations": ("costAnnotations", None),
    "quality_report": ("qualityReport", None),
    "acceptance_criteria": ("acceptanceCriteria", None),
}


def _project_definition_to_columns(definition: dict[str, Any]) -> dict[str, Any]:
    """Project the canonical (camelCase) workflow onto typed ORM column kwargs.

    This is the ONE place camelCase->snake_case translation happens. It is
    called from both create and update, so web's own writes keep the two in step.
    The runner writes only the columns: see :func:`_stored_definition`.

    ``name`` is intentionally not included here — it is required and handled by
    the callers directly so a missing/empty name is a hard validation error
    rather than a silent default.
    """
    columns: dict[str, Any] = {}
    for column, (canonical_key, default) in _COLUMN_SOURCES.items():
        columns[column] = definition.get(canonical_key, default)
    return columns


# =============================================================================
# Response Schemas
# =============================================================================


class Pagination(BaseModel):
    """Pagination metadata for list responses."""

    total: int
    limit: int
    offset: int
    has_more: bool


class UnifiedWorkflowListResponse(BaseModel):
    """Response for listing workflows.

    Items are the lossless canonical workflow objects (camelCase) augmented
    with server-authoritative fields. They are plain dicts rather than a typed
    model so no field is ever dropped on serialization.
    """

    items: list[dict[str, Any]]
    pagination: Pagination


# =============================================================================
# Response Mapping
# =============================================================================


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value is not None else None


def _columns_to_definition(workflow: UnifiedWorkflow) -> dict[str, Any]:
    """Reconstruct a canonical (camelCase) object from the typed columns.

    Inverse of :func:`_project_definition_to_columns`. The runner writes only the
    columns, so they are all that some rows have.
    """
    canonical: dict[str, Any] = {"name": workflow.name}
    for column, (canonical_key, default) in _COLUMN_SOURCES.items():
        value = getattr(workflow, column)
        canonical[canonical_key] = default if value is None else value
    return canonical


def _stored_definition(workflow: UnifiedWorkflow) -> dict[str, Any]:
    """The canonical workflow a row holds: its ``definition`` under its columns.

    The columns win because the runner updates them and leaves ``definition`` as it
    was. ``definition`` adds the fields this model has no column for.
    """
    stored = workflow.definition if isinstance(workflow.definition, dict) else {}
    return clean_definition(
        {
            **canonical_keys(stored),
            **_columns_to_definition(workflow),
        }
    )


def _model_to_response(workflow: UnifiedWorkflow) -> dict[str, Any]:
    """Return the canonical workflow for a stored row.

    The server-authoritative fields overwrite any stale copies in the stored
    definition.

    Each field has one name, because the runner refuses an object that holds two.
    """
    response = _stored_definition(workflow)

    created_at = _iso(workflow.created_at)
    modified_at = _iso(workflow.updated_at)

    response.update(
        {
            "id": str(workflow.id),
            "createdByUserId": (
                str(workflow.created_by_user_id)
                if workflow.created_by_user_id
                else None
            ),
            "projectId": str(workflow.project_id) if workflow.project_id else None,
            "createdAt": created_at,
            "modified_at": modified_at,
        }
    )
    return response


# =============================================================================
# Service
# =============================================================================


def _uuid(value: Any, field: str) -> UUID | None:
    """A UUID from a request body, where null and ``""`` both mean none."""
    if value is None or value == "":
        return None
    try:
        return UUID(str(value))
    except ValueError as e:
        raise HTTPException(
            status_code=422, detail=f"Workflow '{field}' must be a UUID."
        ) from e


def _pop_project_id(definition: dict[str, Any]) -> UUID | None:
    """Take the project out of ``definition``: it is stored in its own column."""
    legacy = definition.pop("project_id", None)
    return _uuid(definition.pop("projectId", None) or legacy, "projectId")


async def _load(
    db: AsyncSession, workflow_id: UUID, user_id: UUID, *, lock: bool = False
) -> UnifiedWorkflow:
    workflow = await get_accessible_workflow(db, workflow_id, user_id, lock=lock)
    if workflow is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Workflow not found: {workflow_id}",
        )
    return workflow


async def _forget_unknown_task_run(
    db: AsyncSession, definition: dict[str, Any], user_id: UUID
) -> None:
    """Drop a reference to a task run that only the runner, or another user, has.

    The column is a foreign key, so the workflow could not be saved with the first,
    and keeping the second would say that the run exists.
    """
    task_run_id = definition.get("generatedByTaskRunId")
    if task_run_id is not None and not await db.scalar(
        select(TaskRun.id).where(
            TaskRun.id == task_run_id,
            or_(
                TaskRun.created_by_user_id == user_id,
                TaskRun.created_by_user_id.is_(None),
            ),
        )
    ):
        definition["generatedByTaskRunId"] = None


def _changed(patch: dict[str, Any], stored: dict[str, Any]) -> dict[str, Any]:
    """The fields of ``patch`` that differ from ``stored``.

    Compared as JSON, because Python takes ``1`` and ``true`` for the same value.
    """
    return {
        key: value
        for key, value in patch.items()
        if key not in stored
        or json.dumps(value, sort_keys=True) != json.dumps(stored[key], sort_keys=True)
    }


async def _project_if_editable(
    db: AsyncSession, project_id: UUID | None, user_id: UUID
) -> UUID | None:
    """The project for a copy: none where the user may not edit it."""
    if project_id is None:
        return None
    try:
        await check_project_permission(db, project_id, user_id, PermissionLevel.EDIT)
    except HTTPException:
        return None
    return project_id


class UnifiedWorkflowService:
    """Service for unified workflow business logic."""

    def __init__(
        self,
        repo: UnifiedWorkflowRepository | None = None,
    ) -> None:
        self.repo = repo or UnifiedWorkflowRepository()

    @staticmethod
    def _validate_name(definition: dict[str, Any]) -> str:
        """Extract and validate the required, non-empty workflow name."""
        name = definition.get("name")
        if not isinstance(name, str) or not name.strip():
            raise HTTPException(
                status_code=422,
                detail="Workflow 'name' is required and must be a non-empty string.",
            )
        return name

    async def create_workflow(
        self,
        db: AsyncSession,
        data: dict[str, Any],
        user_id: UUID,
    ) -> dict[str, Any]:
        """Create a new unified workflow from a canonical (camelCase) payload.

        The full incoming object is stored in ``definition``; the
        typed columns are derived from it via
        :func:`_project_definition_to_columns`. Server-authoritative fields
        (``created_by_user_id``, ``project_id``, optional client-supplied
        ``id`` for runner migration) are applied on top.
        """
        definition = canonical_keys(data)
        name = self._validate_name(definition)

        # Server-authoritative / non-canonical fields are routed to columns and
        # must not pollute the stored canonical definition.
        project_id = _pop_project_id(definition)
        supplied_id = _uuid(definition.get("id"), "id")
        definition = clean_definition(definition)
        validate_definition(definition)
        await _forget_unknown_task_run(db, definition, user_id)
        if project_id is not None:
            await check_project_permission(
                db, project_id, user_id, PermissionLevel.EDIT
            )

        workflow = UnifiedWorkflow(
            id=supplied_id,
            created_by_user_id=user_id,
            project_id=project_id,
            name=name,
            definition=definition,
            **_project_definition_to_columns(definition),
        )

        try:
            created = await self.repo.create(db, workflow)
            await db.commit()
        except Exception as e:
            await db.rollback()
            if sqlstate(e) == UNIQUE_VIOLATION:
                raise HTTPException(
                    status_code=409,
                    detail=f"Workflow with ID {supplied_id} already exists",
                ) from e
            raise

        logger.info(
            "Created workflow",
            workflow_id=str(created.id),
            name=name,
            user_id=str(user_id),
        )

        return _model_to_response(created)

    async def update_workflow(
        self,
        db: AsyncSession,
        workflow_id: UUID,
        data: dict[str, Any],
        user_id: UUID,
    ) -> dict[str, Any]:
        """Update a workflow by merging a canonical (camelCase) patch.

        The incoming patch is shallow-merged into the stored workflow
        (incoming top-level keys overwrite). The result is written to
        ``definition``, and ALL typed columns are re-derived from it via
        :func:`_project_definition_to_columns`. An unowned workflow becomes the
        caller's.
        """
        workflow = await _load(db, workflow_id, user_id, lock=True)

        patch = canonical_keys(data)

        # Pull server-authoritative / non-canonical fields out of the patch.
        project_id_set = "projectId" in patch or "project_id" in patch
        project_id = _pop_project_id(patch)
        # A client sends the whole workflow back, so an unchanged project must not
        # stop a user who can no longer edit it from saving.
        if project_id is not None and project_id != workflow.project_id:
            await check_project_permission(
                db, project_id, user_id, PermissionLevel.EDIT
            )

        # Shallow-merge the patch into the stored canonical definition. Assign a
        # fresh dict (not in-place mutation) so SQLAlchemy flags the JSONB column
        # dirty and persists the change.
        stored = _stored_definition(workflow)
        merged = {**stored, **patch}

        # Validate the post-merge name (a partial update must not erase it).
        name = self._validate_name(merged)
        # Only what changes: clients send the whole workflow back, and a bad field
        # stored earlier must not block another edit.
        validate_definition({"name": name, **_changed(clean_definition(patch), stored)})
        # After the merge, so that a null resets the stored field.
        merged = clean_definition(merged)
        if "generatedByTaskRunId" in patch:
            await _forget_unknown_task_run(db, merged, user_id)

        workflow.definition = merged
        workflow.name = name
        for column, value in _project_definition_to_columns(merged).items():
            setattr(workflow, column, value)

        if project_id_set:
            workflow.project_id = project_id
        if workflow.created_by_user_id is None:
            workflow.created_by_user_id = user_id

        updated = await self.repo.update(db, workflow)
        await db.commit()

        logger.info(
            "Updated workflow",
            workflow_id=str(workflow_id),
            patched_keys=list(patch.keys()),
            user_id=str(user_id),
        )

        return _model_to_response(updated)

    async def delete_workflow(
        self,
        db: AsyncSession,
        workflow_id: UUID,
        user_id: UUID,
    ) -> None:
        """Delete a unified workflow."""
        workflow = await _load(db, workflow_id, user_id, lock=True)

        await self.repo.delete(db, workflow)
        await db.commit()

        logger.info(
            "Deleted workflow",
            workflow_id=str(workflow_id),
            user_id=str(user_id),
        )

    async def get_workflow(
        self,
        db: AsyncSession,
        workflow_id: UUID,
        user_id: UUID,
    ) -> dict[str, Any]:
        """Get a unified workflow by ID."""
        workflow = await _load(db, workflow_id, user_id)
        return _model_to_response(workflow)

    async def list_workflows(
        self,
        db: AsyncSession,
        user_id: UUID | None = None,
        project_id: UUID | None = None,
        category: str | None = None,
        offset: int = 0,
        limit: int = 50,
    ) -> UnifiedWorkflowListResponse:
        """List unified workflows with optional filters."""
        workflows, total = await self.repo.list_workflows(
            db,
            user_id=user_id,
            project_id=project_id,
            category=category,
            offset=offset,
            limit=limit,
        )
        items = [_model_to_response(w) for w in workflows]
        # Runners that sync from this list insert another copy of every workflow each
        # time they start, once they can parse it. The second name for ``createdAt``
        # keeps the list unreadable to them. Delete it only when web can refuse
        # runners without the fix in plan
        # 2026-12-26-runner-workflow-sync-keeps-web-ids-and-unsent-edits.
        for item in items:
            item["created_at"] = item["createdAt"]
        return UnifiedWorkflowListResponse(
            items=items,
            pagination=Pagination(
                total=total,
                limit=limit,
                offset=offset,
                has_more=(offset + limit) < total,
            ),
        )

    async def search_workflows(
        self,
        db: AsyncSession,
        user_id: UUID | None = None,
        q: str | None = None,
        category: str | None = None,
        tag: str | None = None,
        offset: int = 0,
        limit: int = 50,
    ) -> UnifiedWorkflowListResponse:
        """Search unified workflows with text query."""
        workflows, total = await self.repo.search(
            db,
            user_id=user_id,
            q=q,
            category=category,
            tag=tag,
            offset=offset,
            limit=limit,
        )
        return UnifiedWorkflowListResponse(
            items=[_model_to_response(w) for w in workflows],
            pagination=Pagination(
                total=total,
                limit=limit,
                offset=offset,
                has_more=(offset + limit) < total,
            ),
        )

    async def duplicate_workflow(
        self,
        db: AsyncSession,
        workflow_id: UUID,
        user_id: UUID,
    ) -> dict[str, Any]:
        """Duplicate an existing workflow losslessly.

        Clones the full canonical ``definition`` (so no field is lost), renames
        the copy, drops the original id, and re-derives the typed columns via
        the shared projection.
        """
        original = await _load(db, workflow_id, user_id)

        definition = _stored_definition(original)
        # New row: drop the cloned id and bump the name.
        definition.pop("id", None)
        new_name = f"{original.name} (copy)"
        definition["name"] = new_name

        clone = UnifiedWorkflow(
            created_by_user_id=user_id,
            project_id=await _project_if_editable(db, original.project_id, user_id),
            name=new_name,
            definition=definition,
            **_project_definition_to_columns(definition),
        )

        created = await self.repo.create(db, clone)
        await db.commit()

        logger.info(
            "Duplicated workflow",
            original_id=str(workflow_id),
            new_id=str(created.id),
            user_id=str(user_id),
        )

        return _model_to_response(created)

    async def export_workflow(
        self,
        db: AsyncSession,
        workflow_id: UUID,
        user_id: UUID,
    ) -> dict[str, Any]:
        """Export a workflow as the lossless canonical object."""
        workflow = await _load(db, workflow_id, user_id)

        return _model_to_response(workflow)

    async def import_workflow(
        self,
        db: AsyncSession,
        data: dict[str, Any],
        user_id: UUID,
    ) -> dict[str, Any]:
        """Import a workflow from exported canonical data.

        The whole exported object is treated as the canonical definition. The
        original id is dropped so a fresh row is created, and so is a project the
        user may not edit: the file may be another user's.
        """
        definition = canonical_keys(data)
        definition.pop("id", None)
        definition["projectId"] = await _project_if_editable(
            db, _pop_project_id(definition), user_id
        )
        return await self.create_workflow(db, definition, user_id)
