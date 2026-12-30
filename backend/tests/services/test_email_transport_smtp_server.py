"""The SMTP leg of ``EmailTransportService``, driven against a real SMTP server.

The other transport tests patch ``aiosmtplib.send``, so they pass whatever
aiosmtplib does with the arguments. These run the library for real: an
``aiosmtpd`` server listens on a loopback port inside the test's own event
loop, and the service connects to it. A major version of aiosmtplib that
renames an argument, stops upgrading to TLS, stops checking the certificate or
raises a different exception for a refused login fails here.

The TLS tests make a certificate for 127.0.0.1 and trust it through
``SSL_CERT_FILE``, which OpenSSL reads for the default trust store. The service
passes no certificate option of its own, so its default verification is what
runs.
"""

import asyncio
import datetime
import ipaddress
import ssl
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from email import message_from_bytes
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import aiosmtplib
import pytest
from aiosmtpd.smtp import SMTP, AuthResult, Envelope, LoginPassword, Session
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from app.services.email import email_transport_service
from app.services.email.email_transport_service import EmailTransportService

HOST = "127.0.0.1"
SENDER = "no-reply@example.com"
RECIPIENT = "to@example.com"
USER = "mailer"
GOOD_LOGIN = "right"
BAD_LOGIN = "wrong"


class _Mailbox:
    """aiosmtpd handler that keeps each delivered envelope and its TLS state."""

    def __init__(self) -> None:
        self.envelopes: list[Envelope] = []
        self.over_tls: list[bool] = []

    async def handle_DATA(
        self, server: SMTP, session: Session, envelope: Envelope
    ) -> str:
        self.envelopes.append(envelope)
        self.over_tls.append(session.ssl is not None)
        return "250 OK"


def _authenticate(
    server: SMTP, session: Session, envelope: Envelope, mechanism: str, data: Any
) -> AuthResult:
    accepted = data == LoginPassword(USER.encode(), GOOD_LOGIN.encode())
    # handled=False lets aiosmtpd send its own 535 when the login is refused.
    return AuthResult(success=accepted, handled=False)


@asynccontextmanager
async def _smtp_server(mailbox: _Mailbox, **options: Any) -> AsyncIterator[int]:
    """Serve ``mailbox`` on a free loopback port and yield that port."""
    loop = asyncio.get_running_loop()
    server = await loop.create_server(
        lambda: SMTP(mailbox, loop=loop, **options), HOST, 0
    )
    try:
        yield server.sockets[0].getsockname()[1]
    finally:
        server.close()


@pytest.fixture
def certificate(tmp_path: Path) -> tuple[Path, ssl.SSLContext]:
    """A self-signed certificate for 127.0.0.1: its PEM file, and a server context."""
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, HOST)])
    now = datetime.datetime.now(datetime.UTC)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(days=1))
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(
            x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address(HOST))]),
            critical=False,
        )
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )
    cert_file = tmp_path / "cert.pem"
    cert_file.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    key_file = tmp_path / "key.pem"
    key_file.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert_file, key_file)
    return cert_file, context


@pytest.fixture
def configure(monkeypatch: pytest.MonkeyPatch) -> Callable[..., None]:
    """Point the transport's settings at a test server, SMTP leg only."""

    def _configure(port: int, *, tls: bool, user: str = "", login: str = "") -> None:
        monkeypatch.setattr(
            email_transport_service,
            "settings",
            SimpleNamespace(
                USE_SES_API=False,
                SMTP_HOST=HOST,
                SMTP_PORT=port,
                SMTP_TLS=tls,
                SMTP_USER=user,
                SMTP_PASSWORD=login,
                SMTP_FROM_EMAIL=SENDER,
            ),
        )

    return _configure


def _assert_delivered(mailbox: _Mailbox, *, over_tls: bool) -> None:
    assert mailbox.over_tls == [over_tls]
    (envelope,) = mailbox.envelopes
    assert envelope.mail_from == SENDER
    assert envelope.rcpt_tos == [RECIPIENT]
    assert isinstance(envelope.content, bytes)
    assert b"Subject: Hello" in envelope.content
    # The parts travel encoded, so compare what a mail client would show.
    parts = [
        (part.get_content_type(), part.get_payload(decode=True))
        for part in message_from_bytes(envelope.content).walk()
        if not part.is_multipart()
    ]
    assert parts == [
        ("text/plain", b"plain body"),
        ("text/html", b"<p>html body</p>"),
    ]


@pytest.mark.asyncio
async def test_a_message_is_delivered_without_starttls(
    configure: Callable[..., None],
    certificate: tuple[Path, ssl.SSLContext],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The server offers STARTTLS with a certificate the client trusts, so
    # plaintext here means SMTP_TLS=False was obeyed, not that TLS was missing.
    cert_file, context = certificate
    monkeypatch.setenv("SSL_CERT_FILE", str(cert_file))
    mailbox = _Mailbox()
    async with _smtp_server(mailbox, tls_context=context) as port:
        configure(port, tls=False)
        sent = await EmailTransportService().send_email(
            RECIPIENT, "Hello", "plain body", "<p>html body</p>"
        )

    assert sent is True
    _assert_delivered(mailbox, over_tls=False)


@pytest.mark.asyncio
async def test_a_message_is_delivered_over_starttls_with_a_login(
    configure: Callable[..., None],
    certificate: tuple[Path, ssl.SSLContext],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cert_file, context = certificate
    monkeypatch.setenv("SSL_CERT_FILE", str(cert_file))
    mailbox = _Mailbox()
    async with _smtp_server(
        mailbox,
        tls_context=context,
        require_starttls=True,
        authenticator=_authenticate,
        auth_required=True,
    ) as port:
        configure(port, tls=True, user=USER, login=GOOD_LOGIN)
        sent = await EmailTransportService().send_email(
            RECIPIENT, "Hello", "plain body", "<p>html body</p>"
        )

    assert sent is True
    _assert_delivered(mailbox, over_tls=True)


@pytest.mark.asyncio
async def test_an_untrusted_certificate_is_refused_before_anything_is_sent(
    configure: Callable[..., None],
    certificate: tuple[Path, ssl.SSLContext],
) -> None:
    _, context = certificate  # served, but never added to the trust store
    mailbox = _Mailbox()
    async with _smtp_server(mailbox, tls_context=context) as port:
        configure(port, tls=True)
        service = EmailTransportService()
        with pytest.raises(
            (ssl.SSLCertVerificationError, aiosmtplib.SMTPConnectError)
        ) as refused:
            await service._send_via_smtp(RECIPIENT, "Hello", "plain body", None)
        sent = await service.send_email(RECIPIENT, "Hello", "plain body")

    # 5.1.4 raises the TLS error itself; 5.1.5 wraps it in SMTPConnectError.
    causes = (refused.value, refused.value.__cause__)
    assert any(isinstance(cause, ssl.SSLCertVerificationError) for cause in causes)
    assert sent is False
    assert mailbox.envelopes == []


@pytest.mark.asyncio
async def test_a_refused_login_raises_and_send_email_reports_false(
    configure: Callable[..., None],
    certificate: tuple[Path, ssl.SSLContext],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cert_file, context = certificate
    monkeypatch.setenv("SSL_CERT_FILE", str(cert_file))
    mailbox = _Mailbox()
    async with _smtp_server(
        mailbox,
        tls_context=context,
        require_starttls=True,
        authenticator=_authenticate,
        auth_required=True,
    ) as port:
        configure(port, tls=True, user=USER, login=BAD_LOGIN)
        service = EmailTransportService()
        with pytest.raises(aiosmtplib.SMTPAuthenticationError) as refused:
            await service._send_via_smtp(RECIPIENT, "Hello", "plain body", None)
        sent = await service.send_email(RECIPIENT, "Hello", "plain body")

    assert refused.value.code == 535
    assert sent is False
    assert mailbox.envelopes == []
