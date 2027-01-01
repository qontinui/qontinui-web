"""``research_env/research_env.py`` starts.

It is a stand-alone script with its own requirements, so OpenCV, which the
backend does not install, is a stand-in here when it is missing. What this
checks is that every name the script takes from its own package exists.
"""

import subprocess
import sys
from pathlib import Path

RESEARCH_ENV = Path(__file__).resolve().parents[2] / "research_env"

START = """
import importlib.util, sys
from unittest.mock import MagicMock

for name in ("cv2", "numpy"):
    if importlib.util.find_spec(name) is None:
        sys.modules[name] = MagicMock()
sys.path.insert(0, sys.argv[1])
import research_env

names = [d.name for d in research_env.ResearchEnvironment().detectors]
print("DETECTORS", len(names))
"""


def test_the_research_script_starts(tmp_path: Path) -> None:
    run = subprocess.run(
        [sys.executable, "-c", START, str(RESEARCH_ENV)],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        timeout=120,
    )

    assert run.returncode == 0, run.stderr
    assert "DETECTORS 7" in run.stdout
