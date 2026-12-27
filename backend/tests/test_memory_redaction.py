"""Unit tests for the memory-write secret sweep
(``app/services/memory_redaction.py``)."""

from __future__ import annotations

import secrets
import time

import pytest

from app.services.memory_redaction import redact_text

# Built from parts: a secret scanner reads a whole PEM marker in this file as a
# real key, even around a placeholder.
_PEM_BEGIN = "-----BEGIN " + "PRIVATE KEY-----"
_PEM_END = "-----END " + "PRIVATE KEY-----"


def test_clean_text_untouched() -> None:
    text = (
        "The runner retries the workflow three times before surfacing "
        "the failure to the operator. See phases.rs for details."
    )
    result = redact_text(text)
    assert result.text == text
    assert not result.redacted
    assert result.counts == {}


def test_aws_access_key_redacted() -> None:
    result = redact_text("creds were AKIAIOSFODNN7EXAMPLE in the env")
    assert "AKIAIOSFODNN7EXAMPLE" not in result.text
    assert "[REDACTED:aws_key]" in result.text
    assert result.counts == {"aws_key": 1}


def test_jwt_blob_redacted() -> None:
    jwt = (
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9."
        "eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9P"
    )
    result = redact_text(f"the bearer was {jwt} apparently")
    assert jwt not in result.text
    assert "[REDACTED:jwt]" in result.text
    assert result.counts.get("jwt") == 1


def test_private_key_block_redacted() -> None:
    pem = (
        "-----BEGIN RSA PRIVATE KEY-----\n"
        "MIIEpAIBAAKCAQEA7bq0\nmoresecretbytes\n"
        "-----END RSA PRIVATE KEY-----"
    )
    result = redact_text(f"found this in the repo:\n{pem}\nplease rotate")
    assert "MIIEpAIBAAKCAQEA7bq0" not in result.text
    assert "[REDACTED:private_key]" in result.text
    assert result.counts.get("private_key") == 1
    assert "please rotate" in result.text


def test_keyed_secret_assignment_redacted() -> None:
    result = redact_text("set api_key: sk-abcdef1234567890 in the config")
    assert "sk-abcdef1234567890" not in result.text
    assert "[REDACTED:keyed_secret]" in result.text
    # The key name itself stays readable.
    assert "api_key" in result.text


def test_password_equals_redacted_case_insensitive() -> None:
    result = redact_text("PASSWORD=hunter2hunter2")
    assert "hunter2hunter2" not in result.text
    assert result.counts.get("keyed_secret") == 1


def test_long_hex_after_secret_key_redacted() -> None:
    hex_blob = "deadbeef" * 8  # 64 hex chars
    result = redact_text(f"secret = {hex_blob}")
    assert hex_blob not in result.text
    assert result.counts.get("keyed_secret") == 1


def test_short_values_after_key_not_redacted() -> None:
    # < 8 chars after the key — not secret-shaped enough to sweep.
    result = redact_text("token = abc")
    assert result.text == "token = abc"
    assert not result.redacted


def test_multiple_classes_counted() -> None:
    result = redact_text(
        "AKIAIOSFODNN7EXAMPLE and AKIAIOSFODNN7EXAMPL2 plus password=supersecret123"
    )
    assert result.counts["aws_key"] == 2
    assert result.counts["keyed_secret"] == 1
    assert result.total == 3


# ---------------------------------------------------------------------------
# Passwords in URLs and connection strings
#
# Every secret below is generated at test time, so none enters the source.
# ---------------------------------------------------------------------------


def _jwt() -> str:
    return f"eyJ{secrets.token_hex(16)}.{secrets.token_hex(16)}"


_USERINFO = "[REDACTED:url_userinfo]"
_PARAM = "[REDACTED:password_param]"
_KEYED = "[REDACTED:keyed_secret]"


@pytest.mark.parametrize(
    ("template", "password_bytes", "expected"),
    [
        pytest.param(
            "postgresql://app:{pw}@db.internal:5432/orders",
            12,
            f"postgresql://app:{_USERINFO}@db.internal:5432/orders",
            id="dsn",
        ),
        pytest.param(
            "DATABASE_URL=postgresql+asyncpg://app:{pw}@db.internal/orders",
            12,
            f"DATABASE_URL=postgresql+asyncpg://app:{_USERINFO}@db.internal/orders",
            id="env-line",
        ),
        pytest.param(
            "postgresql://app:{pw}@db.internal/orders",
            3,
            f"postgresql://app:{_USERINFO}@db.internal/orders",
            id="six-characters",
        ),
        pytest.param(
            "postgresql://app:{pw}%40{pw}@db.internal/orders",
            6,
            f"postgresql://app:{_USERINFO}@db.internal/orders",
            id="encoded-at",
        ),
        pytest.param(
            "postgresql://app:{pw}@{pw}@db.internal/orders",
            6,
            f"postgresql://app:{_USERINFO}@db.internal/orders",
            id="unencoded-at",
        ),
        pytest.param(
            "redis://:{pw}@db.internal:6379/orders",
            12,
            f"redis://:{_USERINFO}@db.internal:6379/orders",
            id="empty-user",
        ),
        pytest.param(
            "postgresql://app:{pw}@[::1]:5432/orders",
            12,
            f"postgresql://app:{_USERINFO}@[::1]:5432/orders",
            id="ipv6-host",
        ),
        pytest.param(
            "from postgresql://a:{pw}@db.one/x to postgresql://b:{pw}@db.two/y",
            12,
            f"from postgresql://a:{_USERINFO}@db.one/x "
            f"to postgresql://b:{_USERINFO}@db.two/y",
            id="two-dsns",
        ),
        pytest.param(
            "postgresql://db.internal/orders?user=app&password={pw}",
            3,
            f"postgresql://db.internal/orders?user=app&password={_PARAM}",
            id="last-query-parameter",
        ),
        pytest.param(
            "Server=db.internal;Database=orders;Password={pw};Pooling=1",
            3,
            # `;Pooling=1` follows a key and is over the length threshold.
            f"Server=db.internal;Database=orders;Password={_PARAM}"
            "[REDACTED:keyed_secret]",
            id="connection-string",
        ),
        pytest.param(
            "Server=db.internal;Database=orders;Password={pw}",
            3,
            f"Server=db.internal;Database=orders;Password={_PARAM}",
            id="connection-string-password-last",
        ),
        # Further shapes.
        pytest.param(
            "Server=db.internal; Pwd={pw}; Pooling=1",
            3,
            f"Server=db.internal; Pwd={_PARAM}; Pooling=1",
            id="connection-string-with-spaces",
        ),
        pytest.param(
            'Server=db.internal;Pwd="{pw};{pw} {pw}";Pooling=1',
            3,
            f"Server=db.internal;Pwd={_PARAM};Pooling=1",
            id="quoted-connection-string-value",
        ),
        pytest.param(
            "Server=db.internal;Pwd={pw}#{pw}&{pw};Pooling=1",
            3,
            f"Server=db.internal;Pwd={_PARAM};Pooling=1",
            id="connection-string-value-with-url-separators",
        ),
        pytest.param(
            "postgresql://app:{pw}@/orders?host=/var/run/postgresql",
            12,
            f"postgresql://app:{_USERINFO}@/orders?host=/var/run/postgresql",
            id="unix-socket",
        ),
    ],
)
def test_a_url_password_is_redacted(
    template: str, password_bytes: int, expected: str
) -> None:
    password = secrets.token_hex(password_bytes)
    result = redact_text(template.format(pw=password))
    assert password not in result.text
    assert result.text == expected
    assert result.redacted


def test_new_class_markers_survive_keyed_secret() -> None:
    password = secrets.token_hex(12)

    query = redact_text(f"https://api.internal/login?password={password}&x=1")
    # `&x=1` could be the end of the password, so it goes too.
    assert query.text == f"https://api.internal/login?password={_PARAM}{_KEYED}"
    assert query.counts == {"password_param": 1, "keyed_secret": 1}

    # `token:` is a key inside the URL, so what follows the marker is redacted
    # as that key's value. The marker itself stands.
    token = redact_text(f"https://x-access-token:{password}@github.com/o/r.git")
    assert password not in token.text
    assert token.text == (f"https://x-access-token:{_USERINFO}[REDACTED:keyed_secret]")
    assert token.counts == {"url_userinfo": 1, "keyed_secret": 1}


def test_a_key_before_a_whole_url_still_redacts_it() -> None:
    """The URL can carry a secret neither URL class knows about."""
    password, other = secrets.token_hex(12), secrets.token_hex(12)
    result = redact_text(
        f"password: postgresql://app:{password}@db.internal/app,{other}"
    )
    assert password not in result.text
    assert other not in result.text
    assert result.text == f"password: {_KEYED}"


@pytest.mark.parametrize(
    "template",
    [
        # `host:port` reads as `user:password`, up to an `@` in a later value.
        "https://api.internal:8443/x?password={a}@{b}",
        "http://localhost:8000/cb?token={a}@{b}",
        "Server=tcp://db:1433;Password={a}@{b};Database=x",
        "http://localhost:8000,api_key={a}@{b}",
        "https://token:8443/x?secret={a}@{b}",
        "https://token:8443/x?access_token={a}@{b}",
        "https://token:{a}@{b}",
        # A tail that looks like the next parameter.
        "https://h/x?password={a}&{b}=1",
        "Server=d;Password={a};{b}==",
        'Server=d;Password="{a};{b}=1',
        # A password holding the separator that ends the value.
        "Server=d;Password={a};{b}",
        "https://h/x?password={a}&{b}",
        "Server=d;Password={{{a};{b}}}",
        'Server=d;Password="{a}""{b}"',
    ],
)
def test_the_end_of_a_password_is_not_left_behind(template: str) -> None:
    """The whole value was redacted before the URL classes existed."""
    # The tail is under `keyed_secret`'s length threshold on purpose.
    first, tail = secrets.token_hex(12), f"z{secrets.token_hex(2)}"
    result = redact_text(template.format(a=first, b=tail))
    assert first not in result.text
    assert tail not in result.text


@pytest.mark.parametrize(
    "template",
    [
        # Text directly before the scheme: a shell default, a diff line.
        "${{DATABASE_URL:-postgresql://app:{pw}@db.internal/x}}",
        "+postgresql://app:{pw}@db.internal/x",
        "the-connection-string-for-production-is-postgresql://app:{pw}@db/x",
        # As it appears inside JSON.
        r"postgresql:\/\/app:{pw}@db.internal\/x",
        "Pwd={pw};Server=db.internal",
        "Server=db.internal;Pwd = {pw};Pooling=1",
        "Server=db.internal;\nPwd={pw};",
        "Driver=x;Pwd={{{pw};{pw}}};Server=db.internal",
        'Server=db.internal;Pwd="{pw}""{pw}";Pooling=1',
        'Server=db.internal;Pwd="{pw}""x;{pw}";Pooling=1',
        "Server=db.internal;Pwd={{x{{y;{pw}}};Pooling=1",
        "Server=db.internal;Pwd={{x}}}};{pw}}};Pooling=1",
        r'{{"dsn": "Server=db.internal;Pwd=\"x;{pw}\";Pooling=1"}}',
        'connectionString="Pwd={pw};Server=db.internal"',
        '{{"dsn":"Pwd={pw};Server=db.internal"}}',
        "`Pwd={pw};Server=db.internal`",
        "dsn=Pwd={pw};Server=db.internal",
        "Server=db.internal;Passwd={pw};Pooling=1",
        "https://api.internal/login?passwd={pw}&x=1",
        "https://api.internal/login?pwd={pw};{pw}&x=1",
    ],
)
def test_a_password_is_found_whatever_surrounds_it(template: str) -> None:
    password = secrets.token_hex(3)
    assert password not in redact_text(template.format(pw=password)).text


def test_a_marker_in_the_user_position_stays_whole() -> None:
    jwt = f"eyJ{secrets.token_hex(12)}.{secrets.token_hex(6)}"
    result = redact_text(f"https://{jwt}@db.internal/x")
    assert result.text == "https://[REDACTED:jwt]@db.internal/x"
    assert result.counts == {"jwt": 1}

    aws = f"AKIA{secrets.token_hex(8).upper()}"
    result = redact_text(f"s3://{aws}:{secrets.token_hex(12)}@bucket/x")
    assert result.text == f"s3://[REDACTED:aws_key]:{_USERINFO}@bucket/x"


def test_a_url_does_not_run_into_the_next_json_field() -> None:
    text = '{"repo":"https://github.com","owner":"bob","email":"bob@x.com"}'
    result = redact_text(text)
    assert result.text == text
    assert result.counts == {}


def test_a_url_password_in_compact_json_is_still_hidden() -> None:
    password = secrets.token_hex(12)
    text = f'{{"repo":"https://github.com","dsn":"postgresql://app:{password}@db/x"}}'
    result = redact_text(text)
    assert password not in result.text
    assert result.counts == {"url_userinfo": 1}


def test_an_unclosed_quote_ends_with_its_line() -> None:
    result = redact_text(f'Server=d;Pwd="{secrets.token_hex(3)}\nsee "notes" below')
    assert result.text == f'Server=d;Pwd={_PARAM}\nsee "notes" below'


def test_a_port_and_a_later_at_sign_read_as_a_password() -> None:
    """The cost of splitting at the last `@`: this URL holds no secret."""
    result = redact_text("http://localhost:4873/@scope/pkg")
    assert result.text == f"http://localhost:{_USERINFO}@scope/pkg"


def test_an_empty_password_is_not_a_redaction() -> None:
    for text in ("Server=d;Password=", "x;pwd= ", "https://app:@db/x", "?pwd=&x=1"):
        result = redact_text(text)
        assert result.text == text
        assert result.counts == {}


@pytest.mark.parametrize(
    "template",
    [
        "postgresql://app:{pw}@db.internal/x",
        "https://x-access-token:{pw}@github.com/o/r.git",
        "https://api.internal/login?password={pw}&x=1",
        "Server=db.internal;Password={pw};Pooling=1",
        "Server=db.internal;Pwd={pw};Pooling=1",
        "api_key: {pw}",
    ],
)
def test_redacting_twice_changes_nothing(template: str) -> None:
    once = redact_text(template.format(pw=secrets.token_hex(12)))
    assert once.redacted
    twice = redact_text(once.text)
    assert twice.text == once.text
    assert twice.counts == {}


def test_a_jwt_url_password_keeps_its_class() -> None:
    result = redact_text(f"https://user:{_jwt()}@host.internal/x")
    assert result.text == "https://user:[REDACTED:jwt]@host.internal/x"
    assert result.counts == {"jwt": 1}


@pytest.mark.parametrize(
    "text",
    [
        "https://host.internal/search?q=walrus&page=2",
        "write to ops@host.internal about it",
        "ssh://git@github.com/o/r.git",
        "http://host.internal:8080/path",
        "postgresql://app:@db.internal/orders",
    ],
)
def test_urls_without_credentials_are_untouched(text: str) -> None:
    result = redact_text(text)
    assert result.text == text
    assert result.counts == {}


@pytest.mark.parametrize(
    ("template", "expected", "counts"),
    [
        ("The runner retries three times.", "The runner retries three times.", {}),
        ("creds were {aws} here", "creds were [REDACTED:aws_key] here", {"aws_key": 1}),
        ("the bearer was {jwt} ok", "the bearer was [REDACTED:jwt] ok", {"jwt": 1}),
        (
            f"found:\n{_PEM_BEGIN}\n{{s}}\n{{s}}\n{_PEM_END}\nplease rotate",
            "found:\n[REDACTED:private_key]\nplease rotate",
            {"private_key": 1},
        ),
        ("set api_key: sk-{s} in", f"set api_key: {_KEYED} in", {"keyed_secret": 1}),
        ("PASSWORD={s}", f"PASSWORD={_KEYED}", {"keyed_secret": 1}),
        ("secret = {s}{s}", f"secret = {_KEYED}", {"keyed_secret": 1}),
        ("token = abc", "token = abc", {}),
        (
            "{aws} and {aws} plus password={s}",
            f"[REDACTED:aws_key] and [REDACTED:aws_key] plus password={_KEYED}",
            {"aws_key": 2, "keyed_secret": 1},
        ),
        ('token = "{s}"', f"token = {_KEYED}", {"keyed_secret": 1}),
        ("token = '{s}'", f"token = {_KEYED}", {"keyed_secret": 1}),
        ("api-key={s}", f"api-key={_KEYED}", {"keyed_secret": 1}),
        ("apikey:{s}", f"apikey:{_KEYED}", {"keyed_secret": 1}),
        ("Password : {s}", f"Password : {_KEYED}", {"keyed_secret": 1}),
        ("secret = {jwt}", f"secret = {_KEYED}", {"jwt": 1, "keyed_secret": 1}),
        (
            "token: https://api.internal/x?access_token={s}",
            f"token: {_KEYED}",
            {"keyed_secret": 1},
        ),
        ("so token={s} was used", f"so token={_KEYED} was used", {"keyed_secret": 1}),
        # The hand-written linear scans must match what their regexes matched.
        ("x-{jwt}", "x-[REDACTED:jwt]", {"jwt": 1}),
        ("x_{jwt}", "x_{jwt}", {}),
        ("eyJab-{jwt}, {jwt}", "[REDACTED:jwt], [REDACTED:jwt]", {"jwt": 2}),
        ("eyJab.{jwt}", "eyJab.[REDACTED:jwt]", {"jwt": 1}),
        (
            f"{_PEM_BEGIN}\n{{s}}\n{_PEM_BEGIN}\n{{s}}\n{_PEM_END} {_PEM_BEGIN}",
            f"[REDACTED:private_key] {_PEM_BEGIN}",
            {"private_key": 1},
        ),
    ],
)
def test_existing_behaviour_is_byte_identical(
    template: str, expected: str, counts: dict[str, int]
) -> None:
    """Outputs recorded on the module as it was before the URL classes."""
    values = {
        "s": secrets.token_hex(12),
        "aws": f"AKIA{secrets.token_hex(8).upper()}",
        "jwt": _jwt(),
    }
    result = redact_text(template.format(**values))
    assert result.text == expected.format(**values)
    assert result.counts == counts


@pytest.mark.parametrize(
    ("head", "unit"),
    [
        ("", "a://a:"),
        ("", "a."),
        ("", "a+"),
        ("a://", "b."),
        ("", "eyJ-"),
        ("", _PEM_BEGIN),
        ("", ";pwd="),
        ("", 'pwd="" '),
        ('pwd="', '""'),
        ("pwd={", "}}"),
        ("", ";pwd={"),
        ("", ';pwd=\\"'),
        ("a://a:", "@token "),
    ],
)
def test_redaction_is_linear_on_a_pathological_run(head: str, unit: str) -> None:
    """A quadratic pattern takes tens of seconds here, far over the limit; a
    linear one takes well under one."""
    text = head + unit * (400_000 // len(unit))
    started = time.perf_counter()
    redact_text(text)
    assert time.perf_counter() - started < 5
