"""An imported project keeps the pauses and retries of its actions.

The web app exports them in an action's ``base`` and ``execution``, where the
qontinui library reads them.
"""

import copy
from typing import Any

import pytest

from app.models.project import Project
from app.services.export_import import ExportImportService

ACTION_SETTINGS: dict[str, dict[str, Any]] = {
    "base": {"pauseBeforeBegin": 500, "pauseAfterEnd": 250},
    "execution": {
        "timeout": 4000,
        "retryCount": 2,
        "continueOnError": True,
        "repetition": {"count": 3, "pauseBetween": 100},
    },
}


def _configuration(**settings: Any) -> dict[str, Any]:
    action = {
        "id": "click",
        "type": "CLICK",
        "config": {"target": {"type": "currentPosition"}},
        "position": [0, 0],
        **settings,
    }
    return {
        "version": "2.12.0",
        "metadata": {
            "name": "Project",
            "created": "2026-01-01T00:00:00Z",
            "modified": "2026-01-01T00:00:00Z",
        },
        "images": [],
        "workflows": [
            {
                "id": "w",
                "name": "W",
                "version": "1.0.0",
                "format": "graph",
                "actions": [action],
                "connections": {},
            }
        ],
        "states": [],
        "transitions": [],
        "categories": [],
        "settings": {},
    }


@pytest.mark.parametrize("merge", [False, True])
def test_import_keeps_base_and_execution(merge: bool) -> None:
    project = Project(name="Project", configuration=_configuration())
    imported = ExportImportService().import_project(
        project, _configuration(**copy.deepcopy(ACTION_SETTINGS)), merge=merge
    )

    action = imported["workflows"][0]["actions"][0]
    assert {key: action.get(key) for key in ACTION_SETTINGS} == ACTION_SETTINGS
