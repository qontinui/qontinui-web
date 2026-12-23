#!/usr/bin/env python3
"""Wait for a background server in a CI step to answer, within a wall-clock deadline.

Plan 2026-12-05-web-e2e-backend-readiness-wait-is-a-fixed-30-attempts, Phase 3.

One helper for the readiness loops the workflows used to write by hand, which
counted attempts rather than time and mostly could not tell a slow server from
a dead one. Its exit code is the verdict, so a caller needs no second probe:

    0   ready: prints ``<label> up after <N> ms (deadline <M> ms)``
    2   the deadline passed
    3   the process named by ``--pid`` is gone
    64  usage

On 2 and 3 it prints the reason and the last lines of ``--log``. Redirects are
not followed: a 307 is an answer, and ``--expect`` says whether it counts.
"""

from __future__ import annotations

import argparse
import http.client
import os
import queue
import sys
import threading
import time
from pathlib import Path
from typing import NoReturn
from urllib.parse import urlsplit

EXIT_READY = 0
EXIT_DEADLINE = 2
EXIT_PROCESS_GONE = 3
EXIT_USAGE = 64

PROBE_TIMEOUT_S = 5.0
INTERVAL_S = 0.5
LOG_TAIL_LINES = 80
NO_ANSWER_YET = "no probe made"


class _Parser(argparse.ArgumentParser):
    """argparse exits 2 on a usage error, which here means "deadline"."""

    def error(self, message: str) -> NoReturn:
        self.print_usage(sys.stderr)
        self.exit(EXIT_USAGE, f"{self.prog}: error: {message}\n")


def _http_url(raw: str) -> str:
    parts = urlsplit(raw)
    # Reading `port` raises ValueError, a usage error to argparse, on a bad one.
    if (
        parts.scheme != "http"
        or not parts.hostname
        or parts.port == 0
        or any(char.isspace() for char in raw)
    ):
        raise argparse.ArgumentTypeError(f"not an http:// URL: {raw!r}")
    return raw


def _positive_seconds(raw: str) -> float:
    value = float(raw)
    if not 0 < value < float("inf"):
        raise argparse.ArgumentTypeError(f"must be a positive number: {raw!r}")
    return value


def _pid(raw: str) -> int:
    value = int(raw)
    # kill(0, 0) and kill(-n, 0) ask about process GROUPS, and succeed.
    if value <= 0:
        raise argparse.ArgumentTypeError(f"must be a positive pid: {raw!r}")
    return value


def _statuses(raw: str) -> frozenset[int]:
    return frozenset(int(part) for part in raw.split(","))


def process_gone(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    except PermissionError:
        return False
    # kill(pid, 0) succeeds on a dead process its parent has not reaped. (bash
    # reaps its own background children; other parents may not.) The state
    # follows the command name, which is parenthesised and may itself contain
    # spaces or parentheses.
    try:
        stat = Path(f"/proc/{pid}/stat").read_text(errors="replace")
    except OSError:
        # Gone since the kill above, or a platform without /proc.
        return Path("/proc/self/stat").exists()
    return stat.rpartition(")")[2].split()[0] == "Z"


def _get(url: str, timeout_s: float) -> int | str | None:
    """The status of one GET, what went wrong, or None on a timeout."""
    parts = urlsplit(url)
    assert parts.hostname
    connection = http.client.HTTPConnection(
        parts.hostname, parts.port, timeout=timeout_s
    )
    try:
        target = parts.path or "/"
        connection.request("GET", f"{target}?{parts.query}" if parts.query else target)
        return connection.getresponse().status
    except TimeoutError:
        return None
    except (OSError, http.client.HTTPException) as error:
        return f"{type(error).__name__}: {error}"
    finally:
        connection.close()


def probe(url: str, timeout_s: float) -> int | str | None:
    """One GET, over by `timeout_s`; None when there was no answer by then.

    http.client's timeout is per socket operation, so a server that sends a
    byte at a time never trips it. The thread is what bounds the whole GET.
    """
    answers: queue.SimpleQueue[int | str | None] = queue.SimpleQueue()
    threading.Thread(
        target=lambda: answers.put(_get(url, timeout_s)), daemon=True
    ).start()
    try:
        return answers.get(timeout=timeout_s)
    except queue.Empty:
        return None


def wait(
    url: str, deadline_s: float, expect: frozenset[int], pid: int | None
) -> tuple[int, int, str]:
    """Returns (exit code, elapsed ms, last answer)."""
    start = time.monotonic()
    last = NO_ANSWER_YET

    def result(code: int) -> tuple[int, int, str]:
        return code, round((time.monotonic() - start) * 1000), last

    while (remaining := deadline_s - (time.monotonic() - start)) > 0:
        if pid is not None and process_gone(pid):
            return result(EXIT_PROCESS_GONE)
        timeout_s = min(PROBE_TIMEOUT_S, remaining)
        answer = probe(url, timeout_s)
        if answer in expect:
            # With our process dead, the answer came from something else.
            if pid is not None and process_gone(pid):
                return result(EXIT_PROCESS_GONE)
            return result(EXIT_READY)
        if answer is not None:
            last = f"HTTP {answer}" if isinstance(answer, int) else answer
        elif timeout_s == PROBE_TIMEOUT_S or last == NO_ANSWER_YET:
            # A probe the deadline cut short does not replace an earlier answer.
            last = f"no answer within {timeout_s:.1f} s"
        remaining = deadline_s - (time.monotonic() - start)
        time.sleep(max(0.0, min(INTERVAL_S, remaining)))
    return result(EXIT_DEADLINE)


def log_tail(path: Path) -> str:
    try:
        lines = path.read_text(errors="replace").splitlines()
    except OSError as error:
        return f"(could not read {path}: {error})"
    return "\n".join(lines[-LOG_TAIL_LINES:])


def main(argv: list[str] | None = None) -> int:
    parser = _Parser(prog="wait_for_http.py", description=__doc__)
    parser.add_argument("--url", type=_http_url, required=True)
    parser.add_argument("--deadline-s", type=_positive_seconds, required=True)
    parser.add_argument(
        "--expect",
        type=_statuses,
        default=frozenset({200}),
        help="comma-separated statuses that count as ready (default 200)",
    )
    parser.add_argument("--pid", type=_pid, help="fail as soon as this process is gone")
    parser.add_argument("--log", type=Path, help="print its last lines on failure")
    parser.add_argument("--label", default="server")
    args = parser.parse_args(argv)

    code, elapsed_ms, last = wait(args.url, args.deadline_s, args.expect, args.pid)
    deadline_ms = round(args.deadline_s * 1000)
    if code == EXIT_READY:
        print(f"{args.label} up after {elapsed_ms} ms (deadline {deadline_ms} ms)")
        return code

    if code == EXIT_PROCESS_GONE:
        reason = f"process {args.pid} exited after {elapsed_ms} ms"
    else:
        reason = f"not ready after {elapsed_ms} ms (deadline {deadline_ms} ms)"
    reason = f"{args.label}: {reason}; last answer from {args.url}: {last}"
    print(reason)
    if os.environ.get("GITHUB_ACTIONS") == "true":
        print(f"::error title={args.label} never became ready::{reason}")
    if args.log is not None:
        print(f"--- last {LOG_TAIL_LINES} lines of {args.log}")
        print(log_tail(args.log))
    return code


if __name__ == "__main__":
    sys.exit(main())
