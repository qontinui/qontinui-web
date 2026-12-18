"""The Beanstalk deployment residue is gone, and the runner is dialled on loopback.

Plan 2026-12-07-residual-defects-found-while-authoring-the-in-house-follow-ups,
Phase 6. The backend deploys to ECS through deploy-web.yml; the Beanstalk files
described a deploy path that no longer exists. The runner binds the IPv4
loopback only, and `localhost` can resolve to `::1` first, so every runner
address is spelled `127.0.0.1`.
"""

from pathlib import Path

from app.api.v1.endpoints import constraints, runs_drift, screenshots
from app.crud import workflow_step_type

BACKEND = Path(__file__).resolve().parents[1]


def test_the_beanstalk_files_are_gone() -> None:
    assert not (BACKEND / ".platform").exists()
    assert not (BACKEND / "Dockerrun.aws.json").exists()


def test_no_runner_address_says_localhost() -> None:
    addresses = {
        "runs_drift.RUNNER_BASE_URL": runs_drift.RUNNER_BASE_URL,
        "workflow_step_type.RUNNER_STEP_TYPES_URL": (
            workflow_step_type.RUNNER_STEP_TYPES_URL
        ),
        "constraints.RUNNER_HOST": constraints.RUNNER_HOST,
        "screenshots._RUNNER_HOST": screenshots._RUNNER_HOST,
    }
    assert {name: a for name, a in addresses.items() if "localhost" in a} == {}
