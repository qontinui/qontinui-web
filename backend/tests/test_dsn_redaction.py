"""The test database's password never reaches what pytest prints."""

from __future__ import annotations

import json
import os
import secrets
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import quote
from xml.etree import ElementTree

import pytest
from sqlalchemy.engine import make_url

from tests import _alembic_harness, _dsn_redaction
from tests._alembic_harness import admin_url_or_skip, backend_root, run_alembic
from tests._dsn_redaction import (
    redact_dsn_passwords,
    redact_known_password,
    redact_report,
    redacted_url,
    register_known_password,
)

# ---------------------------------------------------------------------------
# The redactor.
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        pytest.param(
            "at postgresql://u:pw@h:5432/db now",
            "at postgresql://u:***@h:5432/db now",
            id="password",
        ),
        pytest.param(
            "postgresql://u:p%40w%2F@h/db",
            "postgresql://u:***@h/db",
            id="percent-encoded password",
        ),
        pytest.param(
            "postgresql://u:p@w@h/db", "postgresql://u:***@h/db", id="@ in password"
        ),
        pytest.param(
            "postgresql://u:p:w@h/db", "postgresql://u:***@h/db", id=": in password"
        ),
        pytest.param(
            "postgresql://u@x:pw@h/db", "postgresql://u@x:***@h/db", id="@ in user"
        ),
        pytest.param("postgres://u:pw@h/db", "postgres://u:***@h/db", id="postgres"),
        pytest.param(
            "postgresql+asyncpg://u:pw@h/db",
            "postgresql+asyncpg://u:***@h/db",
            id="driver scheme",
        ),
        pytest.param(
            "postgresql://h/db?user=u&password=pw&sslmode=require",
            "postgresql://h/db?user=u&password=***&sslmode=require",
            id="query password",
        ),
        pytest.param(
            "host=h password=pw dbname=db",
            "host=h password=*** dbname=db",
            id="keyword DSN",
        ),
        pytest.param(
            "host=h password='p w' dbname=db",
            "host=h password='***' dbname=db",
            id="quoted keyword value",
        ),
        pytest.param(
            repr("host=h password='p w' x=\"y\""),
            repr("host=h password='***' x=\"y\""),
            id="repr of a quoted keyword value",
        ),
        pytest.param(
            "password   = 'p\\'w'\nport = 5432",
            "password   = '***'\nport = 5432",
            id="a --showlocals line",
        ),
        pytest.param(
            "{'user': 'u', 'password': 'pw', 'port': 5432}",
            "{'user': 'u', 'password': '***', 'port': 5432}",
            id="connect arguments",
        ),
        pytest.param(
            '{"password": "it\'s"}', '{"password": "***"}', id="double-quoted entry"
        ),
        pytest.param(
            "{'password': 'secr\nnext line",
            "{'password': '***\nnext line",
            id="cut value",
        ),
        pytest.param(
            "password=b'pw' {'password': b'pw'}",
            "password=b'***' {'password': b'***'}",
            id="bytes values",
        ),
        pytest.param(
            "a://u:pw@h/x,b://v:qw@i/y",
            "a://u:***@h/x,b://v:***@i/y",
            id="two URLs",
        ),
        pytest.param(
            "['db_url=postgresql://u:secr...', stdout='']",
            "['db_url=postgresql://u:***...', stdout='']",
            id="cut after the password starts",
        ),
        pytest.param(
            "CompletedProcess(args=['...ecret@h/db'])",
            "CompletedProcess(args=['...***@h/db'])",
            id="cut before the password ends",
        ),
        pytest.param(
            "x...//u:secret@h/db",
            "x...//u:***@h/db",
            id="cut before the slashes of a URL",
        ),
        pytest.param(
            "x.../u:secret@h/db",
            "x.../u:***@h/db",
            id="cut between the slashes of a URL",
        ),
        pytest.param(
            "x...//u:.secret@h/db",
            "x...//u:***@h/db",
            id="cut before the slashes, password starting with a dot",
        ),
        pytest.param(
            "'host=h application_name=x...=pw dbname=db'",
            "'host=h application_name=x...*** dbname=db'",
            id="cut before the equals sign",
        ),
        pytest.param(
            "...word='p w' dbname=db",
            "...word='***' dbname=db",
            id="cut inside the key",
        ),
        pytest.param(
            "{'host': 'h...cret', 'port': 1}",
            "{'host': 'h...***', 'port': 1}",
            id="cut inside a dict value",
        ),
        pytest.param(
            "'host=h pass...cret dbname=db'",
            "'host=h pass...*** dbname=db'",
            id="cut from the key into the value",
        ),
        pytest.param(
            "'host=h pass....cret dbname=db'",
            "'host=h pass...*** dbname=db'",
            id="cut before a dot in the value",
        ),
        pytest.param(
            "'host=h pass...s3cret='",
            "'host=h pass...***'",
            id="cut into a value that ends in an equals sign",
        ),
        pytest.param(
            "'host=h us...cret dbname=db'",
            "'host=h us...*** dbname=db'",
            id="cut from before the key into the value",
        ),
        pytest.param(
            "host=h password...3 cret' dbname=db",
            "host=h password...*** dbname=db",
            id="cut into a quoted value with a space",
        ),
        pytest.param(
            "host=h pas...d='s3 cret' dbname=db",
            "host=h pas...d='***' dbname=db",
            id="cut inside the key of a quoted value",
        ),
        pytest.param(
            "P(user='u...cret', database='d')",
            "P(user='u...***', database='d')",
            id="cut inside an argument",
        ),
        pytest.param(
            "password=...'pa cret' dbname=d",
            "password=*** dbname=d",
            id="cut before the opening quote",
        ),
        pytest.param(
            "h...cret target_session_attrs=any",
            "h...*** target_session_attrs=any",
            id="cut before target_session_attrs",
        ),
        pytest.param(
            "h...cret keepalives_idle=5",
            "h...*** keepalives_idle=5",
            id="cut before keepalives_idle",
        ),
        pytest.param(
            "h...cret passfile=f", "h...*** passfile=f", id="cut before passfile"
        ),
        pytest.param(
            "h...cret sslrootcert=f",
            "h...*** sslrootcert=f",
            id="cut before sslrootcert",
        ),
        pytest.param(
            "h...cret&sslmode=require",
            "h...***&sslmode=require",
            id="cut inside a query value",
        ),
        pytest.param(
            "h...cret==&sslmode=require",
            "h...***&sslmode=require",
            id="cut inside a query value that ends in equals signs",
        ),
    ],
)
def test_redact_dsn_passwords_masks(text: str, expected: str) -> None:
    assert redact_dsn_passwords(text) == expected
    # Idempotent, and the second pass reports "nothing to mask".
    assert redact_dsn_passwords(expected) is expected


@pytest.mark.parametrize(
    "text",
    [
        pytest.param("no URL here", id="no URL"),
        pytest.param("text = 'a long...string'", id="a cut string"),
        pytest.param("...id=5 x", id="another cut key"),
        pytest.param("see .../docs/a.md, mail a@b.c", id="a cut path"),
        pytest.param("...slmode=require&port=1", id="a cut query key"),
        pytest.param("postgresql://h:5432/db", id="no userinfo"),
        pytest.param("postgresql://u@h/db", id="no password"),
        pytest.param("postgresql://u:@h/db", id="empty password"),
        pytest.param("postgresql://u:***@h/db", id="already masked"),
        pytest.param("{'password': None, 'x': ''}", id="no password value"),
        pytest.param("http://localhost:3000/a@b", id="@ after the authority"),
    ],
)
def test_redact_dsn_passwords_returns_the_same_object(text: str) -> None:
    assert redact_dsn_passwords(text) is text


def test_redaction_is_linear_on_long_captured_output() -> None:
    """A quadratic pattern takes minutes on these; a linear one, well under a second."""
    texts = ["a" * 1_000_000, "://" + "a:" * 300_000, "..." * 300_000]
    texts += ["password" * 100_000, "password" + " " * 1_000_000]
    for text in texts:
        started = time.process_time()
        assert redact_dsn_passwords(text) is text
        assert time.process_time() - started < 20


@pytest.fixture
def known_password(monkeypatch: pytest.MonkeyPatch) -> None:
    """Lets a test register a password, then restores the one conftest did."""
    monkeypatch.setattr(_dsn_redaction, "_known_password", None)


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        pytest.param("it is s3/cr'et%Zq9 here", "it is *** here", id="decoded"),
        pytest.param("s3%2Fcr'et%25Zq9", "***", id="as in the URL"),
        pytest.param("s3%2Fcr%27et%25Zq9", "***", id="fully encoded"),
        pytest.param("{'host': 'h...t%Zq9'}", "{'host': 'h...***'}", id="last value"),
        pytest.param("x...t%25Zq9", "x...***", id="end of the encoded form"),
        pytest.param("x...%Zq9", "x...***", id="shortest end"),
        pytest.param("at s3/cr'...x", "at ***...x", id="start"),
        pytest.param("at s3/c...x", "at ***...x", id="shortest start"),
        pytest.param("s3/cr'e...et%Zq9", "***...***", id="both sides of a cut"),
        pytest.param(
            "password=s3/cr'et%Zq9 x=1", "password=*** x=1", id="quote in a bare value"
        ),
    ],
)
@pytest.mark.usefixtures("known_password")
def test_a_registered_password_is_masked_without_its_surroundings(
    text: str, expected: str
) -> None:
    assert redact_dsn_passwords(text) != expected
    register_known_password("postgresql://probe:s3%2Fcr'et%25Zq9@h/probe_db")
    assert redact_dsn_passwords(text) == expected
    assert redact_dsn_passwords(expected) is expected
    assert redact_known_password(text) == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        pytest.param("x..._password=other y", "x...***=*** y", id="bare value"),
        pytest.param("x...dev_password='o r'", "x...***='***'", id="quoted value"),
        pytest.param("x..._password   = 'other'", "x...***   = '***'", id="a local"),
        pytest.param(
            "{'a': 1...v_password': 'other', 'b': 2}",
            "{'a': 1...***': '***', 'b': 2}",
            id="dict entry",
        ),
        pytest.param("x...dev_password y", "x...*** y", id="not a key"),
        pytest.param(
            "qontinui_dev_password: no", "***: no", id="whole, before a colon"
        ),
    ],
)
@pytest.mark.usefixtures("known_password")
def test_a_registered_password_that_reads_as_a_cut_key_keeps_its_value_masked(
    text: str, expected: str
) -> None:
    """CI's password ends in "password", so its end is also the end of a key."""
    register_known_password("postgresql://probe:qontinui_dev_password@h/probe_db")
    assert redact_dsn_passwords(text) == expected
    assert redact_dsn_passwords(expected) is expected


@pytest.mark.parametrize(
    ("password", "text", "expected"),
    [
        pytest.param(
            "it's_password", "password=it's_password: no", "password=*** no", id="quote"
        ),
        pytest.param(
            "my secret pw9",
            "'password=my secret pw9': no",
            "'password=***': no",
            id="space",
        ),
        pytest.param(
            "s3/cr'et%Zq9", "db://u:s3/cr'et%Zq9:5@h", "db://u:***@h", id="in a URL"
        ),
        pytest.param(
            "my-dev-password", "x...v-password=other y", "x...***=*** y", id="hyphens"
        ),
        pytest.param(
            "hunterhunter", "x...hunterhunter: no", "x...***: no", id="repeat"
        ),
    ],
)
@pytest.mark.usefixtures("known_password")
def test_a_registered_password_before_a_mark_is_masked_to_its_end(
    password: str, text: str, expected: str
) -> None:
    encoded = quote(password, safe="")
    register_known_password(f"postgresql://probe:{encoded}@h/probe_db")
    assert redact_dsn_passwords(text) == expected
    assert redact_dsn_passwords(expected) is expected


@pytest.mark.usefixtures("known_password")
def test_a_registered_password_is_masked_as_repr_and_json_escape_it() -> None:
    password = "ab\\cd\"ef'gh"
    register_known_password(f"postgresql://probe:{quote(password)}@h/probe_db")
    for text in (repr(password), json.dumps(password)):
        assert redact_dsn_passwords(text) == f"{text[0]}***{text[0]}"


@pytest.mark.parametrize(
    "text",
    [
        pytest.param("a ...word b", id="end of the word password"),
        pytest.param("a ...password b", id="the word password"),
        pytest.param("D:/work/qontinui...", id="start of the user"),
        pytest.param("qontinui_...", id="longer start of the user"),
        pytest.param("a ...ord b", id="three characters"),
        pytest.param("a _password b", id="an end with no cut before it"),
        pytest.param("a qontinui_dev b", id="a start with no cut after it"),
    ],
)
@pytest.mark.usefixtures("known_password")
def test_ordinary_text_survives_the_ci_password(text: str) -> None:
    register_known_password("postgresql://qontinui_user:qontinui_dev_password@h/db")
    assert redact_dsn_passwords(text) is text


@pytest.mark.parametrize(
    ("url", "text"),
    [
        pytest.param("a://u:sevench@h/db", "sevench", id="seven characters"),
        pytest.param("a://postgres:postgres@h/db", "postgres...", id="the user"),
        pytest.param("a://u:db.example@db.example/x", "db.example", id="the host"),
        pytest.param("a://u:warehouse@h/warehouse", "warehouse", id="the database"),
        pytest.param("a://u:password@h/db", "a password b", id="the word password"),
        pytest.param("a://u@h/db", "u h db", id="no password"),
    ],
)
@pytest.mark.usefixtures("known_password")
def test_an_ordinary_password_is_not_registered(url: str, text: str) -> None:
    register_known_password(url)
    assert redact_dsn_passwords(text) is text


@pytest.mark.usefixtures("known_password")
def test_a_url_that_cannot_be_parsed_is_not_quoted() -> None:
    with pytest.raises(ValueError, match="cannot be parsed") as caught:
        register_known_password("postgresql://u:unquotable\u2100@h/db")
    assert "unquotable" not in str(caught.value)


@pytest.mark.usefixtures("known_password")
def test_registered_password_masking_is_linear() -> None:
    register_known_password("postgresql://probe:aaaaaaaaaaaaaaaaaaaaaaab@h/probe_db")
    for text in ("..." * 300_000, "aaa" * 300_000, "...a" * 250_000):
        started = time.process_time()
        assert redact_known_password(text) is text
        assert time.process_time() - started < 20


@pytest.mark.parametrize(
    "url",
    [
        pytest.param("postgresql://u:pw@h:5432/db", id="str"),
        pytest.param(make_url("postgresql://u:pw@h:5432/db"), id="sqlalchemy URL"),
    ],
)
def test_redacted_url_keeps_everything_but_the_password(url: object) -> None:
    assert redacted_url(url) == "postgresql://u:***@h:5432/db"


@pytest.mark.parametrize("password", ["p/w", "p#w", "p?w", "p w", "p\nw", "p@:/w"])
def test_redacted_url_masks_a_password_that_should_be_encoded(password: str) -> None:
    assert redacted_url(f"postgresql://u:{password}@h/db") == "postgresql://u:***@h/db"
    assert redacted_url(f"u:{password}@h/db") == "u:***@h/db"


def test_redacted_url_masks_a_scheme_less_tail_and_never_raises() -> None:
    assert redacted_url("u:pw@h/db") == "u:***@h/db"
    assert redacted_url("u:pw@h/db?x=a://b") == "u:***@h/db?x=a://b"
    assert redacted_url("postgresql://h/db?x=a@b") == "postgresql://h/db?x=a@b"
    assert redacted_url("not a url") == "not a url"
    assert redacted_url("") == ""


# ---------------------------------------------------------------------------
# The harness.
# ---------------------------------------------------------------------------


@pytest.fixture
def password(monkeypatch: pytest.MonkeyPatch) -> str:
    """A random password in ``DATABASE_URL``, on a server that never answers."""
    value = secrets.token_hex(12)
    monkeypatch.setenv(
        "DATABASE_URL", f"postgresql://probe:{value}@127.0.0.1:1/probe_db"
    )
    monkeypatch.setattr(_alembic_harness, "can_connect", lambda _url: False)
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    return value


@pytest.mark.parametrize(
    ("fail_in_ci", "github_actions", "outcome"),
    [
        (False, None, pytest.skip.Exception),
        (False, "true", pytest.skip.Exception),
        (True, None, pytest.skip.Exception),
        (True, "true", pytest.fail.Exception),
    ],
)
def test_admin_url_or_skip_never_prints_the_password(
    monkeypatch: pytest.MonkeyPatch,
    password: str,
    fail_in_ci: bool,
    github_actions: str | None,
    outcome: type[BaseException],
) -> None:
    if github_actions is not None:
        monkeypatch.setenv("GITHUB_ACTIONS", github_actions)
    with pytest.raises(outcome) as caught:
        admin_url_or_skip(fail_in_ci=fail_in_ci)
    message = str(caught.value)
    # Compared as booleans, so a failure here does not print the password.
    leaked = password in message
    assert not leaked
    assert "probe:***@127.0.0.1:1/probe_db" in message


def test_admin_url_or_skip_returns_the_usable_url(
    monkeypatch: pytest.MonkeyPatch, password: str
) -> None:
    monkeypatch.setattr(_alembic_harness, "can_connect", lambda _url: True)
    usable = admin_url_or_skip().split("@")[0].endswith(f":{password}")
    assert usable


def test_run_alembic_records_a_masked_url(password: str) -> None:
    url = f"postgresql://probe:{password}@127.0.0.1:1/probe_db"
    proc = run_alembic(backend_root(), url, "heads")
    leaked = any(password in arg for arg in proc.args)
    assert not leaked
    assert "db_url=postgresql://probe:***@127.0.0.1:1/probe_db" in proc.args


# ---------------------------------------------------------------------------
# The report hooks.
# ---------------------------------------------------------------------------

_LEAK = "postgresql://u:pw@h/db"
_MASKED = "postgresql://u:***@h/db"


def _report(**overrides: object) -> pytest.TestReport:
    fields: dict[str, object] = {
        "nodeid": "tests/test_x.py::test_x",
        "location": ("tests/test_x.py", 1, "test_x"),
        "keywords": {},
        "outcome": "failed",
        "longrepr": None,
        "when": "call",
    }
    return pytest.TestReport(**{**fields, **overrides})  # type: ignore[arg-type]


def test_redact_report_keeps_a_skip_tuple() -> None:
    report = _report(outcome="skipped", longrepr=("t.py", 3, f"Skipped: {_LEAK}"))
    redact_report(report)
    assert report.longrepr == ("t.py", 3, f"Skipped: {_MASKED}")


def _failure_with_local(value: str) -> object:
    try:
        raise ValueError(f"cannot use {value}")
    except ValueError as exc:
        return pytest.ExceptionInfo.from_exception(exc).getrepr(showlocals=True)


def test_redact_report_masks_a_failure_and_its_locals() -> None:
    report = _report(longrepr=_failure_with_local(_LEAK))
    # The message and the `value` local both show it.
    assert str(report.longrepr).count("u:pw@") >= 2
    redact_report(report)
    assert "u:pw@" not in str(report.longrepr)
    assert _MASKED in str(report.longrepr)
    # Still structured: the summary line and junit `message` read this.
    crash = getattr(report.longrepr, "reprcrash", None)
    assert crash is not None
    assert crash.message == f"ValueError: cannot use {_MASKED}"


def test_redact_report_leaves_a_clean_failure_structured() -> None:
    longrepr = _failure_with_local("nothing secret")
    report = _report(longrepr=longrepr)
    redact_report(report)
    assert report.longrepr is longrepr


def test_redact_report_masks_sections_and_xfail_reasons() -> None:
    report = _report(sections=[("Captured stdout call", f"at {_LEAK}")])
    report.wasxfail = f"reason: {_LEAK}"
    redact_report(report)
    assert report.sections == [("Captured stdout call", f"at {_MASKED}")]
    assert report.wasxfail == f"reason: {_MASKED}"


def test_redact_report_accepts_an_xfail_without_a_reason() -> None:
    # `xfail(reason=None)`. An error here would stop the whole session.
    report = _report()
    report.wasxfail = None  # type: ignore[assignment]
    redact_report(report)
    assert report.wasxfail is None


def test_a_subtest_message_need_not_be_text(subtests: pytest.Subtests) -> None:
    # conftest's hooks handle this very report.
    with subtests.test(5):  # type: ignore[arg-type]
        pass


def test_redact_report_withholds_a_failure_it_cannot_render() -> None:
    class Unrenderable:
        def __str__(self) -> str:
            raise RuntimeError(_LEAK)

    report = _report(longrepr=Unrenderable())
    report.user_properties = [("x", Unrenderable())]
    redact_report(report)
    assert report.user_properties == [
        ("x", "<property withheld: it could not be shown>")
    ]
    assert str(report.longrepr).startswith("<failure report withheld")


@pytest.mark.parametrize(
    "hook", ["pytest_runtest_makereport", "pytest_make_collect_report"]
)
def test_conftest_registers_the_report_hooks(
    request: pytest.FixtureRequest, hook: str
) -> None:
    conftest = str(Path(__file__).with_name("conftest.py"))
    impls = getattr(request.config.pluginmanager.hook, hook).get_hookimpls()
    assert conftest in {
        impl.function.__code__.co_filename for impl in impls if impl.wrapper
    }


def _run_probe(
    target: str, password: str, junit: Path, workers: list[str]
) -> tuple[subprocess.CompletedProcess[str], str]:
    """Run probe cases against ``password``. Returns the run and its junit XML."""
    dsn = f"postgresql://probe:{password}@127.0.0.1:1/db"
    env = {
        **os.environ,
        "QONTINUI_REDACTION_PROBE_DSN": dsn,
        # The one that conftest.py registers.
        "QONTINUI_TEST_PG_DSN": dsn,
        "PYTHONIOENCODING": "utf-8",
        "COLUMNS": "200",
    }
    env.pop("PYTEST_ADDOPTS", None)
    run = subprocess.run(
        [sys.executable, "-m", "pytest", target, *workers]
        + ["--junitxml", str(junit), "-p", "no:cacheprovider", "--no-cov"],
        cwd=backend_root(),
        env=env,
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        timeout=600,
    )
    return run, junit.read_text(encoding="utf-8") if junit.exists() else ""


def _assert_no_leak(
    run: subprocess.CompletedProcess[str], report: str, password: str
) -> None:
    # Counts, so that a failure here does not print the password.
    leaks = {
        f"{name}, {part}": text.count(secret)
        for name, text in (
            ("stdout", run.stdout),
            ("stderr", run.stderr),
            ("junit", report),
        )
        for part, secret in (("whole", password), ("end", password[-10:]))
    }
    assert leaks == dict.fromkeys(leaks, 0)


@pytest.mark.parametrize(
    "workers", [pytest.param([], id="one process"), pytest.param(["-n", "2"], id="-n2")]
)
def test_reports_never_carry_a_dsn_password_end_to_end(
    tmp_path: Path, workers: list[str]
) -> None:
    password = secrets.token_hex(12)
    run, report = _run_probe(
        "tests/_redaction_probe_cases.py", password, tmp_path / "junit.xml", workers
    )
    if not report:
        pytest.fail(f"the probe wrote no junit report, exit {run.returncode}")
    _assert_no_leak(run, report, password)

    # Every case ran and was rendered, so an absent password was masked.
    outcomes = [
        (child.tag, child.get("type", ""))
        for case in ElementTree.fromstring(report).iter("testcase")
        for child in case
    ]
    # Two of them are one failed subtest and the test that holds it.
    assert outcomes.count(("failure", "")) == 6
    assert outcomes.count(("skipped", "pytest.skip")) == 1
    assert outcomes.count(("skipped", "pytest.xfail")) == 1
    for rendered in (
        "connecting to postgresql://probe:***@",  # captured stdout
        "only the end of it: ...***",  # nothing but the registered password shows it
        "url        = 'postgresql://probe:***@",  # --showlocals
        "CompletedProcess(args=['alembic', 'postgresql://probe:***@",
        "'password': '***'",  # a driver's connect arguments
        "password   = '***'",  # a `password` local
        "no Postgres at postgresql://probe:***@",  # -ra summary
        "psycopg2_connection - psycopg2.OperationalError",  # one-line reasons survive
        "test_an_id_shows_the_password[***]",
        "[message postgresql://probe:***@",  # a subtest's message
        "url='postgresql://probe:***@",  # a subtest's argument
        "printed in a subtest: postgresql://probe:***@",
        "UserWarning: warned about postgresql://probe:***@",
    ):
        assert rendered in run.stdout
    properties = {
        prop.get("name"): prop.get("value", "")
        for prop in ElementTree.fromstring(report).iter("property")
    }
    assert properties["text"].startswith("postgresql://probe:***@")
    assert properties["list"].startswith("['postgresql://probe:***@")


@pytest.mark.parametrize(
    ("case", "workers", "rendered"),
    [
        # Not under xdist, whose controller reports a crashed worker instead.
        ("test_exit", [], "exiting: postgresql://probe:***@"),
        ("test_stop", [], "stopping: postgresql://probe:***@"),
        ("test_stop", ["-n", "2"], "stopping: postgresql://probe:***@"),
        ("test_fail", [], "failing: postgresql://probe:***@"),
        ("test_internal_error", [], "hook failed: postgresql://probe:***@"),
        ("test_internal_error", ["-n", "2"], "hook failed: postgresql://probe:***@"),
    ],
)
def test_an_aborted_run_never_prints_a_dsn_password(
    tmp_path: Path, workers: list[str], case: str, rendered: str
) -> None:
    password = secrets.token_hex(12)
    run, report = _run_probe(
        f"tests/_redaction_probe_aborts.py::{case}",
        password,
        tmp_path / "junit.xml",
        workers,
    )
    _assert_no_leak(run, report, password)
    assert rendered in run.stdout + run.stderr
