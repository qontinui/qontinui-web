"""The CI readiness wait: ``scripts/ci/wait_for_http.py``.

Plan ``2026-12-05-web-e2e-backend-readiness-wait-is-a-fixed-30-attempts``,
Phase 3. Each case runs the script as the workflows do, as a process, and
asserts its exit code, which is the caller's whole verdict.
"""

from __future__ import annotations

import http.server
import os
import re
import socket
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / "scripts" / "ci" / "wait_for_http.py"
# The workflows whose readiness loops the helper replaced. backend-ci runs on a
# change to any of them; it does not for every workflow, so scanning them all
# would let a PR land green and redden the next one.
WORKFLOWS = {
    "cross-browser-survey.yml": 1,
    "e2e-playwright-stack.yml": 1,
    "spec-ci.yml": 3,
    "style-gate.yml": 1,
}
LOOP_WITH_CURL = re.compile(
    r"^[ ]*(?:for|while|until)\b(?:[^\n]*\n(?![ ]*done\b))*?[^\n]*\bcurl\b",
    re.MULTILINE,
)
requires_posix = pytest.mark.skipif(
    os.name == "nt",
    reason=(
        "the helper is for the Linux CI runners: on Windows kill(pid, 0) does not "
        "check whether a process lives"
    ),
)


def _run(*args: str, **env: str) -> tuple[int, str, float]:
    """(exit code, stdout, seconds). GITHUB_ACTIONS is unset unless a case sets it."""
    base = {k: v for k, v in os.environ.items() if k != "GITHUB_ACTIONS"}
    start = time.monotonic()
    done = subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        capture_output=True,
        text=True,
        timeout=60,
        env=base | env,
    )
    return done.returncode, done.stdout, time.monotonic() - start


@pytest.fixture
def serve() -> Iterator[Callable[..., str]]:
    """Starts a server and returns its URL.

    It answers with each status in turn, then repeats the last one, and calls
    `before` ahead of every answer.
    """
    servers: list[http.server.HTTPServer] = []

    def start(*statuses: int, before: Callable[[], object] = lambda: None) -> str:
        left = list(statuses)

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                before()
                status = left.pop(0) if len(left) > 1 else left[0]
                self.send_response(status)
                if status == 307:
                    self.send_header("Location", "/elsewhere")
                self.end_headers()

            def log_message(self, *args: object) -> None:
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        servers.append(server)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return f"http://127.0.0.1:{server.server_port}/health"

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


@pytest.fixture
def closed_url() -> str:
    """A URL on a port that was free a moment ago."""
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    return f"http://127.0.0.1:{port}/health"


def test_a_ready_server_exits_0_with_its_time(serve: Callable[..., str]) -> None:
    code, out, _ = _run("--url", serve(200), "--deadline-s", "20", "--label", "backend")
    assert code == 0
    assert re.fullmatch(r"backend up after \d+ ms \(deadline 20000 ms\)\n", out)


def test_a_server_that_is_not_ready_at_first_is_waited_for(
    serve: Callable[..., str],
) -> None:
    code, out, _ = _run("--url", serve(503, 503, 200), "--deadline-s", "30")
    assert code == 0
    match = re.search(r"up after (\d+) ms", out)
    # Two pauses of 0.5 s, both measured on the script's own clock.
    assert match and int(match[1]) >= 900


def test_nothing_listening_exits_2_at_the_deadline(closed_url: str) -> None:
    # Windows takes 2 s to refuse a closed port.
    deadline_s = 5 if os.name == "nt" else 2
    code, out, seconds = _run("--url", closed_url, "--deadline-s", str(deadline_s))
    assert code == 2
    assert re.search(rf"not ready after \d+ ms \(deadline {deadline_s}000 ms\)", out)
    assert "ConnectionRefusedError" in out
    assert deadline_s <= seconds < deadline_s + 8


@pytest.mark.parametrize("drips", [False, True])
def test_a_server_that_never_finishes_an_answer_exits_2_on_time(drips: bool) -> None:
    done = threading.Event()

    def drip(listener: socket.socket) -> None:
        connection, _ = listener.accept()
        with connection:
            connection.sendall(b"HTTP/1.1 200 OK\r\n")
            while not done.wait(0.3):
                try:
                    connection.sendall(b"X-Drip: 1\r\n")
                except OSError:
                    return

    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        if drips:
            threading.Thread(target=drip, args=(listener,), daemon=True).start()
        url = f"http://127.0.0.1:{listener.getsockname()[1]}/health"
        try:
            code, out, _ = _run("--url", url, "--deadline-s", "2")
        finally:
            done.set()
    assert code == 2
    assert "no answer within 2.0 s" in out
    match = re.search(r"not ready after (\d+) ms", out)
    # The one probe is cut to the deadline; its own limit would be 5 s.
    assert match and 2000 <= int(match[1]) < 4500


def test_one_stalled_probe_does_not_use_up_the_deadline() -> None:
    def stall_then_answer(listener: socket.socket) -> None:
        stalled, _ = listener.accept()
        with stalled:
            connection, _ = listener.accept()
            with connection:
                connection.recv(4096)
                connection.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")

    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        threading.Thread(
            target=stall_then_answer, args=(listener,), daemon=True
        ).start()
        url = f"http://127.0.0.1:{listener.getsockname()[1]}/health"
        code, out, _ = _run("--url", url, "--deadline-s", "30")
    assert code == 0
    match = re.search(r"up after (\d+) ms", out)
    # The first probe gives up at its 5 s cap.
    assert match and 5000 <= int(match[1]) < 20_000


def test_the_last_real_answer_survives_a_probe_the_deadline_cut_short() -> None:
    def answer_once(listener: socket.socket) -> None:
        connection, _ = listener.accept()
        with connection:
            connection.recv(4096)
            connection.sendall(b"HTTP/1.1 503 Busy\r\nContent-Length: 0\r\n\r\n")

    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        threading.Thread(target=answer_once, args=(listener,), daemon=True).start()
        url = f"http://127.0.0.1:{listener.getsockname()[1]}/health"
        code, out, _ = _run("--url", url, "--deadline-s", "2")
    assert code == 2
    assert "HTTP 503" in out


@requires_posix
def test_an_exited_process_exits_3_with_the_log_tail(
    closed_url: str, tmp_path: Path
) -> None:
    dead = subprocess.Popen([sys.executable, "-c", ""])
    dead.wait()
    log = tmp_path / "backend.log"
    log.write_text("".join(f"line {n}\n" for n in range(1, 101)))
    code, out, seconds = _run(
        "--url", closed_url, "--deadline-s", "30",
        "--pid", str(dead.pid), "--log", str(log),
    )  # fmt: skip
    assert code == 3
    assert seconds < 15
    assert f"process {dead.pid} exited" in out
    lines = out.splitlines()
    assert lines[-1] == "line 100"
    assert lines[-80] == "line 21"
    assert "line 20" not in lines


@pytest.mark.skipif(not Path("/proc/self/stat").exists(), reason="needs /proc")
def test_an_unreaped_dead_child_is_a_zombie_and_exits_3(closed_url: str) -> None:
    zombie = subprocess.Popen([sys.executable, "-c", ""])
    try:
        stat = Path(f"/proc/{zombie.pid}/stat")
        give_up = time.monotonic() + 20
        while stat.read_text().rpartition(")")[2].split()[0] != "Z":
            assert time.monotonic() < give_up, "the child never became a zombie"
            time.sleep(0.05)
        os.kill(zombie.pid, 0)  # still "alive" to kill(pid, 0)
        code, _, seconds = _run(
            "--url", closed_url, "--deadline-s", "30", "--pid", str(zombie.pid)
        )
    finally:
        zombie.wait()
    assert code == 3
    assert seconds < 15


@requires_posix
def test_an_answer_from_another_process_is_not_ready(
    serve: Callable[..., str],
) -> None:
    ours = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])

    def die() -> None:
        ours.kill()
        ours.wait()

    try:
        # Alive when the probe starts, dead by the time the 200 arrives.
        code, _, _ = _run(
            "--url", serve(200, before=die), "--deadline-s", "20",
            "--pid", str(ours.pid),
        )  # fmt: skip
    finally:
        die()
    assert code == 3


@pytest.mark.parametrize(("status", "expected"), [(200, 0), (307, 0), (500, 2)])
def test_expect_lists_the_statuses_that_count(
    serve: Callable[..., str], status: int, expected: int
) -> None:
    code, _, _ = _run(
        "--url", serve(status), "--deadline-s", "2", "--expect", "200,307"
    )
    assert code == expected


def test_only_200_counts_by_default(serve: Callable[..., str]) -> None:
    code, out, _ = _run("--url", serve(307), "--deadline-s", "1")
    assert code == 2
    assert "HTTP 307" in out


def test_a_failure_in_actions_is_annotated(closed_url: str) -> None:
    code, out, _ = _run(
        "--url", closed_url, "--deadline-s", "1", "--label", "backend",
        GITHUB_ACTIONS="true",
    )  # fmt: skip
    assert code == 2
    assert "\n::error title=backend never became ready::backend: " in out


@pytest.mark.parametrize(
    "args",
    [
        [],
        ["--url", "http://127.0.0.1:1/"],
        ["--url", "127.0.0.1:1", "--deadline-s", "1"],
        ["--url", "https://127.0.0.1/", "--deadline-s", "1"],
        ["--url", "http://127.0.0.1:abc/", "--deadline-s", "1"],
        ["--url", "http://127.0.0.1:99999/", "--deadline-s", "1"],
        ["--url", "http://127.0.0.1:1/a b", "--deadline-s", "1"],
        ["--url", "http://127.0.0.1:1/", "--deadline-s", "0"],
        ["--url", "http://127.0.0.1:1/", "--deadline-s", "soon"],
        ["--url", "http://127.0.0.1:1/", "--deadline-s", "1", "--expect", "ok"],
        ["--url", "http://127.0.0.1:1/", "--deadline-s", "1", "--pid", "0"],
        ["--url", "http://127.0.0.1:1/", "--deadline-s", "1", "--pid", ""],
    ],
)
def test_a_usage_error_exits_64(args: list[str]) -> None:
    assert _run(*args)[0] == 64


@pytest.mark.parametrize(("name", "calls"), WORKFLOWS.items())
def test_a_workflow_waits_through_the_helper_and_not_by_hand(
    name: str, calls: int
) -> None:
    text = (REPO_ROOT / ".github" / "workflows" / name).read_text()
    assert text.count("scripts/ci/wait_for_http.py") == calls
    assert LOOP_WITH_CURL.findall(text) == []


@pytest.mark.parametrize(
    "loop",
    [
        "for i in $(seq 1 15); do\n  if curl -fsS $U; then\n    break\n  fi\ndone\n",
        "while (( SECONDS < 180 )); do\n  # wait\n  curl -s $U && break\ndone\n",
        "until curl -s $U; do\n  sleep 1\ndone\n",
    ],
)
def test_the_by_hand_check_sees_each_kind_of_loop(loop: str) -> None:
    assert LOOP_WITH_CURL.search(loop)
    assert not LOOP_WITH_CURL.search("for i in 1; do\n  :\ndone\ncurl -s $U\n")
