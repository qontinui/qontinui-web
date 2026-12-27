"""Unit tests for the memory-write secret sweep
(``app/services/memory_redaction.py``)."""

from __future__ import annotations

import asyncio
import json
import random
import secrets
import time

import pytest

from app.services.memory_redaction import (
    locate_secrets,
    redact_text,
    redact_texts_off_loop,
)


def _random(size: int) -> str:
    """A random hex value of ``2 * size`` characters with a letter and a digit."""
    return f"a1{secrets.token_hex(size)[2:]}"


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
    return f"eyJ{_random(16)}.{_random(16)}"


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
    password = _random(password_bytes)
    result = redact_text(template.format(pw=password))
    assert password not in result.text
    assert result.text == expected
    assert result.redacted


def test_new_class_markers_survive_keyed_secret() -> None:
    password = _random(12)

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
    password, other = _random(12), _random(12)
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
    first, tail = _random(12), f"z{_random(2)}"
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
    password = _random(3)
    assert password not in redact_text(template.format(pw=password)).text


def test_a_marker_in_the_user_position_stays_whole() -> None:
    jwt = f"eyJ{_random(12)}.{_random(6)}"
    result = redact_text(f"https://{jwt}@db.internal/x")
    assert result.text == "https://[REDACTED:jwt]@db.internal/x"
    assert result.counts == {"jwt": 1}

    aws = f"AKIA{_random(8).upper()}"
    result = redact_text(f"s3://{aws}:{_random(12)}@bucket/x")
    assert result.text == f"s3://[REDACTED:aws_key]:{_USERINFO}@bucket/x"


def test_a_url_does_not_run_into_the_next_json_field() -> None:
    text = '{"repo":"https://github.com","owner":"bob","email":"bob@x.com"}'
    result = redact_text(text)
    assert result.text == text
    assert result.counts == {}


def test_a_url_password_in_compact_json_is_still_hidden() -> None:
    password = _random(12)
    text = f'{{"repo":"https://github.com","dsn":"postgresql://app:{password}@db/x"}}'
    result = redact_text(text)
    assert password not in result.text
    assert result.counts == {"url_userinfo": 1}


def test_an_unclosed_quote_ends_with_its_line() -> None:
    result = redact_text(f'Server=d;Pwd="{_random(3)}\nsee "notes" below')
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
        "Server=d;Password=ab1;P=1",
        "secret = eyJ{pw}.{pw}",
        "Authorization: Bearer {pw}",
        '{{"token": "Bearer {pw}"}}',
    ],
)
def test_redacting_twice_changes_nothing(template: str) -> None:
    once = redact_text(template.format(pw=f"a1{_random(12)}"))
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
        ("secret = {jwt}", "secret = [REDACTED:jwt]", {"jwt": 1}),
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
    """Outputs recorded on the module as it was before the URL classes, except
    that a JWT after a key now counts once and keeps its class."""
    values = {
        "s": _random(12),
        "aws": f"AKIA{_random(8).upper()}",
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
        ("", 'a://a:b"}'),
        ("", '","'),
        ("", "\\"),
        ("", "postgres://a/"),
        ("", '"a://a:b","'),
        ("", '"?pwd=a",'),
        ("", '"token=abcdefgh",'),
        ("", "pwd='"),
        ("", "pwd={}} "),
        ("", '"password":"'),
        ("", '"password":\\"'),
        ("", '"password":\\\\\\"a\' '),
        ("", "A_"),
        ("", "A_TOKEN="),
        ("", '"A_TOKEN=abcdefgh",'),
        ("", 'A_TOKEN="abcdefgh '),
        ("", "a_token='abcdefgh;"),
        ("", "a_token=abcdefg1("),
        ("", '"pwd:abcdefgh",'),
        ("", "host=a "),
        ("", "pwd=a host=a "),
        ("", "?a_token="),
        ("", "&key=aaaaaaaaaaaaaaaaaaaaaaa"),
        ("", "a://aaaaaaaaaaaaaaaaaaaa1"),
        ("", "Bearer "),
        ("Bearer", " "),
        ("", "sk-ant-"),
        ("token=", "[REDACTED:jwt]"),
        ('"token=abcdefgh"', ")"),
        ('"token=abcdefgh"', "]"),
        ('"token=abcdefgh"', "}"),
        ('"token=abcdefgh"', ",["),
        ('"token=abcdefgh",', "["),
        ('"token=abcdefgh",{', " "),
        ("", '"Pwd=abcdefgh",'),
        ("", "Pwd=/aaaaaaa"),
        ("", "A_TOKEN=/"),
        ("", "a_token="),
        ("", "a_token:"),
        ("", "a_token=a://"),
        ("", ';pwd="a""'),
        ("", ';pwd="a""b'),
        ("", ";pwd={{a}}"),
        ("", "pwd:a"),
        ("", '"pwd":"/a '),
        ("", '"password":"a1 characters '),
        ("a://a:", "[REDACTED:jwt]"),
        ("", ';pwd="a"";pwd=\\"b'),
        ("", "pwd:required,"),
        ("", '"password":"a password '),
        ("", "a'pwd=a"),
        (";pwd=a", " "),
        ("", ";pwd=a  "),
        ("", "sk-ant-a"),
        ("", "Basic A"),
    ],
)
def test_redaction_is_linear_on_a_pathological_run(head: str, unit: str) -> None:
    """A quadratic pattern takes several seconds here; a linear one takes a
    fraction of one."""
    # A pattern can fail only at the end of the run, and what makes it fail
    # there depends on the character after it.
    for tail in ("", "x", "(", "[", '"'):
        text = head + unit * (120_000 // len(unit)) + tail
        # This thread's CPU time, and the best of three attempts: a loaded
        # machine can make one reading slow, a quadratic pattern makes all of
        # them slow.
        best = float("inf")
        for _ in range(3):
            started = time.thread_time()
            redact_text(text)
            best = min(best, time.thread_time() - started)
            if best < 2.5:
                break
        assert best < 2.5, tail


# ---------------------------------------------------------------------------
# Where a value ends
# ---------------------------------------------------------------------------


def _random_password(rng: random.Random, length: int = 14) -> str:
    """Punctuation, with a recognisable part at each end."""
    middle = "".join(rng.choice("\"'`,:;{}[]()@/\\&=#?!%$ab19") for _ in range(length))
    return f"a{rng.getrandbits(32):08x}{middle}z{rng.getrandbits(32):08x}"


def _parts(password: str) -> tuple[str, str]:
    return password[:9], password[-9:]


@pytest.mark.parametrize(
    "text",
    [
        '{"url":"http://localhost:8000/x","n":1,"email":"a@example.com"}',
        "{'repo':'https://github.com','o':'b@example.com'}",
        r'{"b":"{\"url\":\"http://localhost:8000/x\",\"email\":\"a@example.com\"}"}',
        '{"urls":[["http://localhost:8000/x"],["b"]],"email":"a@example.com"}',
        '{"http://localhost:8000":{"email":"a@example.com"}}',
        '{"log":"see-http://localhost:8000/x","email":"a@example.com"}',
        "{`url`:`http://localhost:8000/x`,`email`:`a@example.com`}",
        '{"url":"http://localhost:${PORT}/x","email":"a@example.com"}',
        '{"url":"http://localhost:<port>","email":"a@example.com"}',
        '{"url":"http://[::1]:8000/x","email":"a@example.com"}',
    ],
)
def test_compact_json_after_a_url_is_kept(text: str) -> None:
    result = redact_text(text)
    assert result.text == text
    assert result.counts == {}


@pytest.mark.parametrize(
    "template",
    [
        '{{"log":"token={pw}","result":"kept"}}',
        '{{"log":"https://h/x?password={pw}","result":"kept"}}',
        '{{"log":"S=d;Pwd={pw}","result":"kept"}}',
        '{{"log":"Pwd={pw}","result":"kept"}}',
        '{{"log":"postgresql://app:{pw}@h/x","result":"kept"}}',
        '{{"log":"DB_TOKEN={pw}","result":"kept"}}',
    ],
)
def test_compact_json_after_a_password_is_kept(template: str) -> None:
    password = _random(12)
    result = redact_text(template.format(pw=password)).text
    assert password not in result
    assert result.endswith('","result":"kept"}')


@pytest.mark.parametrize("context", ["{url}", '{{"d":"{url}"}}', "'{url}'"])
@pytest.mark.parametrize(
    "middle",
    ['"', '",', '"}', '":', "',", '","', '"}}', '",1,', '"]', "`,"],
)
def test_a_password_holding_a_quote_is_hidden_whole(context: str, middle: str) -> None:
    first, last = _random(6), _random(6)
    url = f"postgresql://u:{first}{middle}{last}@h"
    result = redact_text(context.format(url=url)).text
    assert first not in result
    assert last not in result


def test_an_at_sign_before_a_quote_does_not_end_the_password() -> None:
    """A host holds no quote, so that `@` was inside the password."""
    first, last = _random(6), _random(6)
    result = redact_text(f'{{"d":"x://u:{first}@{last}"{last}","{last}@h"}}').text
    assert first not in result
    assert last not in result


@pytest.mark.parametrize(
    "template",
    ['postgresql://"$U":{pw}@h/x', '"postgresql://"+u+":{pw}@h"'],
)
def test_a_password_after_a_quoted_or_joined_user_is_hidden(template: str) -> None:
    password = _random(12)
    assert password not in redact_text(template.format(pw=password)).text


def test_a_lone_password_rule_leaves_a_connection_string_alone() -> None:
    password = _random(12)
    result = redact_text(f"Pwd={password};Server=db.internal")
    assert result.text == f"Pwd={_PARAM};Server=db.internal"
    assert result.counts == {"password_param": 1}


def test_a_database_user_may_hold_a_slash() -> None:
    password = _random(12)
    result = redact_text(f"postgresql://corp/app:{password}@h/x")
    assert result.text == f"postgresql://corp/app:{_USERINFO}@h/x"
    # In `http` the slash ends the host, so nothing here is a password.
    path = "http://h/a:b@c"
    assert redact_text(path).text == path


@pytest.mark.parametrize(
    "value",
    [
        "x://u:{pw}@h/p",
        "token={pw}",
        "https://h/x?password={pw}",
        "S=d;Pwd={pw}",
        "Pwd={pw}",
    ],
)
def test_no_part_of_a_password_in_json_survives(value: str) -> None:
    rng = random.Random(20261226)
    for _ in range(1500):
        password = _random_password(rng)
        if "Pwd=" in value:
            # Unquoted, a connection-string value ends at its `;`.
            password = password.replace(";", ".")
        inner = json.dumps(
            {"d": value.replace("{pw}", password), "n": 1}, separators=(",", ":")
        )
        for text in (inner, json.dumps({"body": inner, "n": 2})):
            result = redact_text(text).text
            for part in _parts(password):
                assert part not in result, text


def test_a_raw_quote_and_a_json_like_tail_are_a_known_limit() -> None:
    """Nothing in this text tells the password's end from the JSON after it."""
    first, last = _random(6), _random(6)
    result = redact_text(f'{{"d":"x://u:{first}@{first}":{{"{last}@h"}}').text
    assert result == f'{{"d":"x://u:{_USERINFO}@{first}":{{"{last}@h"}}'


# ---------------------------------------------------------------------------
# A marker counts once
# ---------------------------------------------------------------------------


def test_a_second_pass_never_shows_what_the_first_hid() -> None:
    rng = random.Random(20261226)
    shapes = [
        "x://u:{pw}@h ",
        "token={pw} ",
        "S=d;Pwd={pw};P=1 ",
        "?password={pw}&x=1 ",
        '{{"password":"{pw}"}} ',
    ]
    for _ in range(3000):
        password = _random(12)
        text = "".join(
            rng.choice(shapes).format(pw=password) for _ in range(rng.randint(1, 4))
        )
        once = redact_text(text)
        assert password not in once.text
        twice = redact_text(once.text)
        assert password not in twice.text
        assert twice.text == once.text, text


def test_text_after_an_earlier_marker_is_still_hidden() -> None:
    """It may be the rest of the secret the earlier sweep found."""
    result = redact_text(f"secret = {_jwt()}/rest")
    assert result.text == f"secret = {_KEYED}"


# ---------------------------------------------------------------------------
# The constants
# ---------------------------------------------------------------------------


def test_only_a_short_rest_after_a_marker_is_kept() -> None:
    kept = f"password={_KEYED}{_random(3)}"
    assert redact_text(kept).text == kept
    longer = _random(4)
    assert longer not in redact_text(f"password={_KEYED}{longer}").text


def test_every_lone_password_in_a_run_is_hidden() -> None:
    first, second = _random(6), _random(6)
    result = redact_text(f'{{"a":"Pwd={first}","b":"Pwd={second}"}}')
    assert result.text == f'{{"a":"Pwd={_KEYED}","b":"Pwd={_KEYED}"}}'
    result = redact_text(f'[{{"e":"PWD=/home/app"}},{{"e":"passwd={second}"}}]')
    assert result.text == f'[{{"e":"PWD=/home/app"}},{{"e":"passwd={_KEYED}"}}]'


@pytest.mark.parametrize("tail", ["{rest", "[rest", "[[rest"])
def test_a_bracket_without_json_content_does_not_end_a_value(tail: str) -> None:
    first, last = _random(6), _random(6)
    result = redact_text(f'"token={first}",{tail}{last}').text
    assert first not in result
    assert last not in result


def test_an_apostrophe_in_a_word_opens_no_string() -> None:
    first, last = _random(6), _random(6)
    result = redact_text(f"don't use token={first}','{last} ok")
    assert result.text == f"don't use token={_KEYED} ok"
    result = redact_text(f'{{"a":"don\'t use token={first}","b":1}}')
    assert result.text == f'{{"a":"don\'t use token={_KEYED}","b":1}}'


def test_a_quote_before_the_closer_makes_a_value_run_on() -> None:
    first, middle, last = (_random(6) for _ in range(3))
    result = redact_text(f'{{"a":"token={first}"{middle}","{last}"}}').text
    assert not [part for part in (first, middle, last) if part in result]


@pytest.mark.parametrize("escapes", ["", "\\", "\\\\\\"])
def test_text_after_a_value_in_nested_json_is_kept(escapes: str) -> None:
    quote = f'{escapes}"'
    text = f"{{{quote}a{quote}:{quote}token=%s{quote},{quote}b{quote}:1}}"
    result = redact_text(text % _random(6))
    assert result.text == text % _KEYED


def test_an_escaped_opener_may_be_closed_by_a_bare_quote() -> None:
    first, last = _random(6), _random(6)
    result = redact_text(f'Server=d;Pwd=\\"{first} ;{last}";P=1')
    assert result.text == f"Server=d;Pwd={_PARAM};P=1"


@pytest.mark.parametrize(
    "text",
    [
        "org-secrets-npm-and-pypi-tokens-are-readable-by-every-public-repo-push.md",
        "sk-proj-migration-of-the-old-project-names",
        "glpat-rotation-runbook-for-the-build-hosts",
        "2026-12-01-sk-proj-key-rotation-v2-plan.md",
        "see glpat-rotation-runbook-2026-12",
        "sk-ant-api-key-handling-in-phase-2",
        "passwd: required for login",
        "passphrase: optional but recommended",
        '{"password":"The password the user types at login"}',
        '{"password":"Must be at least 8 characters"}',
        '{"password":"required|string|min:8"}',
        "basic authentication-middleware2 is used",
        "basic authentication2middleware-name is used",
        '{"cmd":"pwd:","out":"/home/app","note":"kept"}',
        '{"label":"Passphrase:","hint":"kept"}',
        '{"a":"Pwd=x","b":"kept","c":[1,2]}',
        '{"k":"pwd=1234567","next":"kept"}',
        '{"pwd":"/home/app/project","shell":"bash"}',
        '{"env":{"OLDPWD":"C:\\\\app","PWD":"/srv/app"}}',
        "host=ci pwd=/home/app/project user=bob",
        '{"password":"boolean","token":"identifier"}',
        '{"password":"varchar(255)","passwd":"str | None"}',
        "passwd: Authentication token manipulation error",
        '{"token":"A unit of text the model reads"}',
        '{"api_key":"Paste the key from your account page"}',
        "pwd: `/d/work/app` and then",
        "**PWD:** `C:/x/y`",
        "PWD: `$HOME/app1`",
        "pwd = os.getcwd()  # keep",
        "const pwd = process.cwd();",
        "passphrase = getpass.getpass()",
        "pwd: qontinui-web/backend then run",
        "pwd: confirms the directory",
        '{"pwd":"qontinui-web/backend"}',
        "pwd=/home/app was wrong; cwd=/srv/x",
        'ROUTE_REGISTRATION_TOKEN = "/coord/fleet/ci-runner/registration-token"',
        '{"token": "2026-08-20-runner-residual-coord-plans-surface"}',
        '{"token": "/plan-stem"}',
        '{"secret":"qontinui/prod/db"}',
        '{"password":"{{ db_password }}"}',
        "https://h/x?key=an-ordinary-name-of-words",
        "https://an-ordinary-name-of-words@h/x",
        "Bearer authentication-middleware-name",
        "ASIAAAAAAAAAAAAAAAAAAAAAAAA",
        "pwd: qontinui-web/backend2",
        "pwd: agent-worktrees/01a2b005/qontinui-web",
        "pwd: `src/app/v2`",
        "(pwd: src/app/services)",
        'pwd = "qontinui-web/backend2"',
        '{"pwd":"/d/app2024/(auth)/login"}',
        '{"PWD":"$HOME/x"}',
        "passwd = config.password",
        "const passwd = process.env.DB_PASSWD;",
        'passphrase = os.environ["SSH_PASSPHRASE"]',
        "pwd = Path(__file__).parent",
        "passwd = getpass.getpass('Password: ')",
        '{"api_key":"OPENAI_API_KEY"}',
        '{"token":"2026-08-24-ui-bridge-v2-x"}',
        'plan_token = "2026-08-24-ui-bridge-v2"',
        '"token": "colorTextPrimary"',
        '{"token":"Use (2) keys + a name"}',
        '{"token":"release-2026a-name"}',
        '{"token":"first=second+third"}',
        "passwd: Permission denied",
        "sudo: passwd: Operation not permitted",
        "passphrase: protects the SSH key",
    ],
)
def test_a_name_or_a_label_is_not_a_secret(text: str) -> None:
    result = redact_text(text)
    assert result.text == text
    assert result.counts == {}


@pytest.mark.parametrize(
    "template",
    [
        'conn = "Server=db;Password="{first} {last}""',
        '<add connectionString="Server=db;Pwd="{first};{last}"" />',
        "conn = 'Server=db;Pwd='{first};{last}''",
        'S=d;Pwd="{first};{last}"";P=1',
    ],
)
def test_a_password_before_a_doubled_quote_is_hidden(template: str) -> None:
    first, last = _random(3), _random(4)
    result = redact_text(template.format(first=first, last=last)).text
    assert first not in result
    assert last not in result


def test_a_template_variable_does_not_hide_the_rest_of_the_line() -> None:
    for variable in ("{{pw}}", "{{ pw }}"):
        text = f'{{"dsn":"S=d;Pwd=%s;Database=x","note":"{variable} kept","z":1}}'
        assert redact_text(text % variable).text == text % _PARAM


def test_text_between_doubled_quotes_is_kept() -> None:
    text = 'c = "S=d;Pwd="%s"" and then ""kept"" here'
    assert redact_text(text % _random(6)).text == (
        f'c = "S=d;Pwd={_PARAM} and then ""kept"" here'
    )


def test_text_after_a_doubled_quote_in_an_unclosed_value_is_hidden() -> None:
    last = _random(6)
    assert last not in redact_text(f'S=d;Pwd="ab1;""{last}').text


def test_a_backslash_may_end_a_quoted_connection_value() -> None:
    result = redact_text(f'S=d;Pwd="{_random(6)};1\\" and \\"x\\"')
    assert result.text == f'S=d;Pwd={_PARAM} and \\"x\\"'


def test_a_second_pass_keeps_json_after_a_redacted_url() -> None:
    url = f"https://x-access-token:{_random(12)}@github.com/o/r.git"
    once = redact_text(f'{{"a":"{url}","b":"kept","email":"m@n.com"}}').text
    assert '"b":"kept","email":"m@n.com"' in once
    assert redact_text(once).text == once


def test_a_closed_quote_before_a_key_opens_no_string() -> None:
    first, last = _random(6), _random(6)
    result = redact_text(f'said "hi" then password={first}","{last} next').text
    assert result == f'said "hi" then password={_KEYED} next'


@pytest.mark.parametrize(
    "start", ['said "hi", then ', '(see "notes") ', '"x": 1, ', '"a"; ']
)
def test_a_password_after_a_closed_quote_is_hidden_whole(start: str) -> None:
    last = _random(6)
    assert last not in redact_text(f'{start}password={_random(6)}","{last}').text


def test_a_closed_quote_that_looks_open_is_a_known_limit() -> None:
    last = _random(6)
    result = redact_text(f'"src/app/", password={_random(6)}","{last}')
    assert result.text == f'"src/app/", password={_KEYED}","{last}'


def test_a_quote_after_a_string_prefix_opens_a_string() -> None:
    result = redact_text(f'[f"token={_random(6)}","kept"]')
    assert result.text == f'[f"token={_KEYED}","kept"]'


def test_a_password_beside_a_describing_word_is_hidden() -> None:
    result = redact_text(f'{{"password":"a1{_random(6)} required"}}')
    assert result.text == f'{{"password":"{_KEYED}"}}'


@pytest.mark.parametrize("key", ["db_password = ", '"password": '])
def test_a_password_of_plain_words_is_hidden(key: str) -> None:
    assert redact_text(f'{key}"correct-horse-battery"').text == f'{key}"{_KEYED}"'


def test_a_token_with_dashes_is_hidden() -> None:
    token = "-".join(f"a1{_random(3)}" for _ in range(4))
    assert redact_text(f'{{"token": "{token}"}}').text == f'{{"token": "{_KEYED}"}}'


def test_a_quote_on_an_earlier_line_opens_no_string() -> None:
    first, last = _random(6), _random(6)
    assert (
        redact_text(f'say "x\ntoken={first}","{last}').text == f'say "x\ntoken={_KEYED}'
    )


def test_a_quoted_keyed_value_runs_past_its_inner_json() -> None:
    first, last = _random(6), _random(6)
    assert last not in redact_text(f'"a password="{first}","{last}"').text


def test_a_connection_value_is_searched_again_on_a_later_line() -> None:
    first, last = _random(6), _random(6)
    text = f"S=d;Pwd={{x\nS=d;Pwd={{{first} ;{last}}}}}"
    assert last not in redact_text(text).text


@pytest.mark.parametrize("first", ["/home/app", "$HOME", "`/srv/app`"])
def test_a_password_after_a_working_directory_is_hidden(first: str) -> None:
    result = redact_text(f"PWD={first},passwd={_random(6)}")
    assert result.text == f"PWD={first},passwd={_KEYED}"


@pytest.mark.parametrize(
    "template", ["Passwd=%s", '{"token":"%s"}', 'my_secret = "%s"']
)
def test_a_short_value_with_symbols_is_hidden(template: str) -> None:
    value = f"a1!{secrets.token_hex(1)}#{secrets.token_hex(1)}"
    assert redact_text(template % value).text == template % _KEYED


def test_a_token_part_of_six_characters_is_hidden() -> None:
    token = f"{_random(3)}-name-of"
    assert redact_text(f'{{"token":"{token}"}}').text == f'{{"token":"{_KEYED}"}}'


def test_a_connection_password_like_a_path_is_hidden_whole() -> None:
    result = redact_text(f"Server=d;Password=/ab {_random(6)};User=x")
    assert result.text == f"Server=d;Password={_PARAM};User=x"


def test_a_short_part_before_a_closer_makes_a_value_run_on() -> None:
    last = _random(6)
    assert last not in redact_text(f'"token=ab1","{last}"').text


def test_a_closing_bracket_after_a_marker_is_kept() -> None:
    result = redact_text(f"(secret={_jwt()}).")
    assert result.text == "(secret=[REDACTED:jwt])."


def test_json_after_a_password_ending_in_a_backslash_is_kept() -> None:
    text = json.dumps({"password": f"{_random(6)}\\", "n": "kept"})
    assert redact_text(text).text == f'{{"password": "{_KEYED}", "n": "kept"}}'


def test_a_provider_token_keeps_its_class_in_a_url() -> None:
    token = f"ghp_a1{_random(17)}"
    result = redact_text(f"https://{token}@github.com/o/r.git")
    assert result.counts == {"provider_token": 1}


def test_a_token_does_not_hide_the_key_after_it() -> None:
    token, password = f"a1{_random(12)}", _random(8)
    for text in (
        f"glpat-{token}-db-password: {password}",
        f"xoxb-{token}postgresql://u:{password}@h/",
    ):
        result = redact_text(text).text
        assert token not in result
        assert password not in result


def test_a_passphrase_of_words_is_hidden() -> None:
    result = redact_text('{"password": "correct horse battery staple"}')
    assert result.text == f'{{"password": "{_KEYED}"}}'


def test_a_keyed_value_needs_eight_characters() -> None:
    assert redact_text("token = abcdefg").text == "token = abcdefg"
    assert redact_text("token = abcdefgh").text == f"token = {_KEYED}"


def test_a_jwt_header_needs_twenty_characters() -> None:
    short, enough = f"eyJ{'a' * 19}.b", f"eyJ{'a' * 20}.b"
    assert redact_text(short).text == short
    assert redact_text(enough).text == "[REDACTED:jwt]"


@pytest.mark.parametrize("text", ["xpassword=ab1;a=1", "-password=ab1;a=1"])
def test_a_password_key_starts_its_name(text: str) -> None:
    assert redact_text(text).text == text
    assert redact_text(text[1:]).text == f"password={_PARAM};a=1"


# ---------------------------------------------------------------------------
# Connection-string values
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "template",
    [
        "S=d;Pwd={{" + "x}}}}" * 5 + ";{pw}}};P=1",
        "S=d;Pwd={{" + "x}}}}" * 50 + ";{pw}}};P=1",
        "S=d;Pwd={{" + "x;" * 150 + "{pw}}};P=1",
        r"S=d;Pwd='x\';{pw}';P=1",
        r"{{'dsn': 'S=d;Pwd=\'x;{pw}\';P=1'}}",
        r'{{"dsn":"S=d;Pwd=\"x\"\";{pw}\";P=1"}}',
        "pwd=\"x'y;z';{pw}\";S=d",
        'S=d;Pwd="x;{pw}\\";P=1',
        "S=d;Pwd=x {pw};P=1",
        "Pwd={pw} ;Server=d",
    ],
    ids=[
        "5-doubled-braces",
        "50-doubled-braces",
        "300-characters",
        "escaped-quote",
        "escaped-single-quotes",
        "escaped-doubled-quote",
        "string-in-string",
        "last-is-backslash",
        "space",
        "space-before-semicolon",
    ],
)
def test_an_awkward_connection_string_password_is_hidden(template: str) -> None:
    password = _random(3)
    result = redact_text(template.format(pw=password)).text
    assert password not in result
    # The rest of the string is kept.
    assert "P=1" in result or "S=d" in result or "Server=d" in result


# ---------------------------------------------------------------------------
# Values named or shaped as secrets: one case per decision
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "template",
    [
        '{{"password":"{pw}"}}',
        '{{"api_key": "{pw}"}}',
        "'token': '{pw}'",
        '{{"db_password": "{pw}", "n": 1}}',
        r'{{"body":"{{\"password\":\"{pw}\"}}"}}',
        '{{"password":"{pw} {pw}"}}',
        '{{"password":"{pw}',
    ],
)
def test_a_quoted_key_hides_its_value(template: str) -> None:
    password = _random(12)
    result = redact_text(template.format(pw=password))
    assert password not in result.text
    assert result.counts == {"keyed_secret": 1}


def test_a_quoted_password_key_hides_a_short_value() -> None:
    assert redact_text('{"password":"ab1","n":1}').text == (
        f'{{"password":"{_KEYED}","n":1}}'
    )
    # The other names are ordinary words too.
    assert redact_text('{"token":"ab1"}').text == '{"token":"ab1"}'


@pytest.mark.parametrize("depth", [1, 2, 3])
def test_a_quote_inside_a_quoted_value_does_not_end_it(depth: int) -> None:
    first, last = _random(6), _random(6)
    for middle in ('"', '\\"', '","', "\\", '\\\\"'):
        text = json.dumps({"password": f"{first}{middle}{last}", "n": "kept"})
        for _ in range(depth - 1):
            text = json.dumps({"body": text})
        result = redact_text(text).text
        assert first not in result
        assert last not in result
        assert "kept" in result


@pytest.mark.parametrize(
    ("template", "marker"),
    [
        ("https://{t}@github.com/o/r.git", _USERINFO),
        ("https://{t}:@github.com/o/r.git", _USERINFO),
        ("https://h/x?access_token={t}&n=1", _KEYED),
        ("https://h/x?X-Amz-Signature={t}&n=1", _KEYED),
        ("https://h/x?sig={t}", _KEYED),
        ("https://h/x?key={t}", _KEYED),
        ("host=db user=app password={t} dbname=x", _PARAM),
        ("password={t} host=db", _PARAM),
        ("Pwd={t}", _KEYED),
        ("passwd: {t}", _KEYED),
        ("DB_PASSWORD={t}", _KEYED),
        ("AWS_SECRET_ACCESS_KEY={t}", _KEYED),
        ('export GITHUB_TOKEN="{t}"', _KEYED),
        ("auth_token = '{t}'", _KEYED),
        ("auth_token = {t}", _KEYED),
        ("Authorization: Bearer {t}", "[REDACTED:bearer_token]"),
        ("Authorization: Basic {t}==", "[REDACTED:bearer_token]"),
    ],
)
def test_a_covered_shape_is_hidden(template: str, marker: str) -> None:
    token = f"a1{_random(16)}"
    result = redact_text(template.format(t=token))
    assert token not in result.text
    assert marker in result.text
    assert redact_text(result.text).text == result.text


def test_a_short_password_in_a_keyword_dsn_is_hidden() -> None:
    result = redact_text("host=db user=app password=ab1 dbname=x")
    assert result.text == f"host=db user=app password={_PARAM} dbname=x"


@pytest.mark.parametrize("separator", [";", "&", "|", ")", "<"])
def test_an_environment_value_is_hidden_past_a_separator(separator: str) -> None:
    first, last = _random(6), _random(3)
    for text in (
        f"DB_PASSWORD={first}{separator}{last}",
        f'DB_PASSWORD="{first}{separator} {last}"',
    ):
        result = redact_text(text).text
        assert first not in result
        assert last not in result


@pytest.mark.parametrize(
    ("prefix", "length"),
    [
        ("ghp_", 36),
        ("github_pat_", 40),
        ("glpat-", 20),
        ("xoxb-", 24),
        ("sk-ant-", 40),
        ("sk-proj-", 40),
        ("sk_live_", 24),
        ("AIza", 35),
        ("npm_", 36),
        ("pypi-AgE", 40),
        ("ASIA", 16),
    ],
)
def test_a_provider_token_is_hidden(prefix: str, length: int) -> None:
    token = prefix + f"A1{_random(32)}".upper()[:length]
    result = redact_text(f"it was {token} here")
    assert result.text == "it was [REDACTED:provider_token] here"
    assert result.counts == {"provider_token": 1}


@pytest.mark.parametrize(
    "text",
    [
        pytest.param("app:hunter2x1@db.internal", id="no-scheme-reads-as-ssh"),
        pytest.param("Pwd=ab1", id="lone-short-password-is-mostly-a-placeholder"),
        pytest.param("x://app:ab1 cd2@h/x", id="a-space-is-where-prose-starts"),
        pytest.param("auth_token = get_token", id="no-digit-reads-as-code"),
        pytest.param("auth_token = get_token1(request)", id="a-call-is-code"),
        pytest.param("https://h/x?key=ordinary-word", id="key-is-a-word"),
        pytest.param("a basic understanding", id="basic-is-a-word"),
        pytest.param("PWD=/home/app/project", id="a-path"),
        pytest.param("DB_PASSWORD=$OTHER_SECRET", id="a-variable"),
        pytest.param('{"password": "<password>"}', id="a-placeholder"),
        pytest.param('{"password": "string"}', id="a-type-name"),
        pytest.param('{"token": "${GITHUB_TOKEN}"}', id="a-shell-variable"),
    ],
)
def test_a_declined_shape_is_untouched(text: str) -> None:
    result = redact_text(text)
    assert result.text == text
    assert result.counts == {}


# ---------------------------------------------------------------------------
# Off the event loop
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_event_loop_answers_while_a_batch_is_redacted() -> None:
    unit = ";pwd={"
    batch = [unit * (8_192 // len(unit))] * 100
    pass_ = asyncio.create_task(redact_texts_off_loop(batch))
    ticks = 0
    while not pass_.done():
        await asyncio.sleep(0.005)
        ticks += 1
    assert len(await pass_) == 100
    # Run on the loop itself, the pass would finish within the first tick.
    assert ticks >= 5


def test_located_values_carry_their_own_line_class_and_text() -> None:
    pem = f"{_PEM_BEGIN}\n{_random(16)}\n{_random(16)}\n{_PEM_END}"
    in_url, keyed = _random(8), _random(8)
    # The key block is replaced first and takes three line breaks with it, so
    # the lines after it are right only if they are counted in the given text.
    text = f"first\n{pem}\nthen postgres://app:{in_url}@db/x\n\napi_key={keyed}\nlast"

    hits = locate_secrets(text)

    assert [(h.cls, h.line, h.value) for h in hits] == [
        ("private_key", 2, pem),
        ("url_userinfo", 6, in_url),
        ("keyed_secret", 8, keyed),
    ]
    assert not any(value in repr(hits) for value in (in_url, keyed))


def test_one_hit_is_located_for_each_marker_written() -> None:
    jwt = f"eyJ{_random(12)}.{_random(12)}.{_random(12)}"
    text = (
        f"secret = {jwt}-rest-{_random(8)}\n"
        f"?password={_random(6)}&x=1&token={_random(8)}\n"
        f"AKIA{'A1B2C3D4E5F6G7H8'} [REDACTED:jwt] and nothing here\n"
    )

    counts: dict[str, int] = {}
    for hit in locate_secrets(text):
        counts[hit.cls] = counts.get(hit.cls, 0) + 1

    assert counts == redact_text(text).counts
    assert len(counts) >= 4
    assert locate_secrets("an ordinary sentence") == []


def test_a_located_value_holds_all_of_a_value_an_earlier_stage_hid() -> None:
    jwt = f"eyJ{_random(12)}.{_random(12)}.{_random(12)}"

    hits = {h.cls: h.value for h in locate_secrets(f"a\n?sig=abc-{jwt}&x=1")}

    assert hits["jwt"] == jwt
    assert hits["keyed_secret"] == f"abc-{jwt}"
