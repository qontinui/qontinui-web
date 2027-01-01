"""The production image, and run.py like it, keep idle connections open longer
than the proxy in front of them does.

uvicorn closes an idle connection after 5 s by default. A proxy that keeps the
connection longer can send a request on it while uvicorn closes it, and that
request is lost. See the comment above CMD in backend/Dockerfile.
"""

import ast
import json
import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]

# Go's http.Transport, as Caddy configures it, drops an idle connection after
# two minutes.
CADDY_IDLE_SECONDS = 120


def _flag_value(argv: list[str]) -> int:
    return int(argv[argv.index("--timeout-keep-alive") + 1])


def _image_seconds() -> int:
    text = (REPO_ROOT / "backend" / "Dockerfile").read_text(encoding="utf-8")
    commands = re.findall(r"^CMD (\[.*\])$", text, flags=re.MULTILINE)
    return _flag_value(json.loads(commands[-1]))


def _run_py_seconds() -> int:
    tree = ast.parse((REPO_ROOT / "backend" / "run.py").read_text(encoding="utf-8"))
    (call,) = [
        node
        for node in ast.walk(tree)
        if isinstance(node, ast.Call) and ast.unparse(node.func) == "uvicorn.run"
    ]
    keywords = {keyword.arg: keyword.value for keyword in call.keywords}
    return int(ast.literal_eval(keywords["timeout_keep_alive"]))


def test_the_image_outlasts_caddys_idle_connections() -> None:
    assert _image_seconds() > CADDY_IDLE_SECONDS


def test_run_py_matches_the_image() -> None:
    assert _run_py_seconds() == _image_seconds()
