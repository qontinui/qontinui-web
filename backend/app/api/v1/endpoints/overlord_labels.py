"""Operator routes for the overlord intervention ledger (Phases 2b and 5).

Plan ``2026-10-01-overlord-session-supervisor-classifies-stops-and-absorbs-
avoidable-escalations``. Two routes, one credential path:

* ``POST /api/v1/admin/coord/overlord/labels`` (Phase 2b) appends an operator
  label row to an intervention's chain in coord.
* ``GET /api/v1/admin/coord/overlord/interventions`` (Phase 5) reads coord's
  ledger for the ``/admin/coord/overlord`` page, which labels through the POST.

The write is gated on :func:`require_coord_tenant_admin_target` — a signed-in
operator USER who is admin in the EFFECTIVE tenant; a device or agent token
resolves no coord operator identity and is refused there. That dependency runs
:func:`require_coord_tenant_admin` and then resolves the tenant web forwards to
coord from the SAME membership list the admin check read, so the tenant admin
was checked in and the tenant coord writes cannot differ (a slug in
``X-Qontinui-Active-Tenant`` is matched by web but kept as home by coord, so
forwarding coord's ``home_tenant_id`` would let a member admin-checked in one
tenant label another).

The read is a member's, like every page of the console:
:func:`require_coord_tenant_member_target` resolves its tenant from the same
membership list, because it reaches coord on the same tenant-blind credential.

The coord calls carry web's service token plus ``X-Qontinui-User-Id``
(``coord_service_account._headers``, the device-pairing arm-B pattern), so a
label is an ``operator_page`` write and coord derives ``label_source`` itself.
This module never sends it.

Coord's chain is append-only and has no by-id read, so the newest row is found
by paging the list door, each entry of which is one chain's newest row with its
columns at the entry's top level (see :func:`_newest_row`). ``supersedes``
must name that newest row; a 409 ``supersedes_not_latest`` (a concurrent
append) is retried once after re-reading it. The page sends the chain's
coord ``session_id`` as a hint, or its ``claude_code_session_id`` when coord
serves the chain no ``session_id`` (the column is nullable), so that read is
one narrow page rather than a walk of the whole ledger; a hint that finds
nothing falls back to the walk.

A label carrying a ``note`` resends the newest row's evidence with the note
added (coord stores no note column). A label without one resends it without the
note of an earlier label, which coord would carry over. When coord refuses that
evidence with a 422 on an ``evidence`` field (too large, or a B row on
escalation-bar item 2 missing ``door_test`` or ``adversary``), the label is
retried once WITHOUT evidence and the answer to a note says ``note_stored:
false`` with coord's reason, the ``/next-move --label`` fallback: the decision
lands, the words are reported as not stored.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any
from uuid import UUID

import httpx
import structlog
from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, StrictBool

from app.api.deps import get_current_active_user_async
from app.api.v1.endpoints.agent_sessions import ACTIVE_TENANT_HEADER
from app.api.v1.endpoints.operations import (
    require_coord_tenant_admin_target,
    require_coord_tenant_member_target,
)
from app.core.config import settings
from app.middleware.upstream_refusal import upstream_http_exception
from app.models.user import User
from app.schemas.overlord_labels import LabelKind, OverlordLabelRequest
from app.services.coord_service_account import (
    CoordServiceAccountDisabledError,
    coord_service_account,
)
from app.services.overlord_ledger import COORD_TIMEOUT, LEDGER_PATH, PAGE
from app.services.overlord_verdicts import BY_OPERATOR

router = APIRouter()
logger = structlog.get_logger(__name__)

_MAX_PAGES = 50  # 10k chains; a bound so a bad `truncated` can never loop forever


async def ledger_credential(
    user: User, tenant_id: UUID, *, unavailable: str
) -> dict[str, str]:
    """Web's service credential, acting for ``user`` in the effective tenant.

    The service token is tenant-blind: coord takes the tenant from the header,
    trusting it on the same terms as ``X-Qontinui-User-Id``. So ``tenant_id`` must
    come from ``require_coord_tenant_admin_target`` (a change) or
    ``require_coord_tenant_member_target`` (a read), which take it from the caller's
    own membership list.
    """
    try:
        headers = await coord_service_account._headers(str(user.id))  # noqa: SLF001
    except CoordServiceAccountDisabledError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "error": "coord_integration_disabled",
                "message": f"COORD_ADMIN_SECRET unset; {unavailable}.",
            },
        ) from exc
    except (
        RuntimeError,
        httpx.RequestError,
        ValueError,
        LookupError,
        TypeError,
    ) as exc:
        # Coord refused the token, did not answer, or answered in another shape.
        logger.warning("overlord_coord_sign_in_failed", error=str(exc))
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail={
                "error": "coord_sign_in_failed",
                "message": f"web could not sign in to coord; {unavailable}.",
            },
        ) from exc
    headers[ACTIVE_TENANT_HEADER] = str(tenant_id)
    return headers


def _coord_detail(resp: httpx.Response) -> Any:
    """Coord's error body as an object when it is one, else its text."""
    try:
        parsed = resp.json()
    except ValueError:
        return resp.text[:500]
    return parsed if isinstance(parsed, dict) else resp.text[:500]


def _coord_code(detail: Any) -> str | None:
    """Coord's machine code from its error body (``error`` or ``code``), if any."""
    if isinstance(detail, dict):
        for key in ("error", "code"):
            value = detail.get(key)
            if isinstance(value, str) and value:
                return value
    return None


def _service_credential_refused(
    resp: httpx.Response, coord_detail: Any, answered: str, *, event: str
) -> HTTPException:
    """Coord's 401/403 refuses WEB's service credential: a 502, never a 401/403.

    The caller already passed web's own gate; passed through, coord's refusal would
    read in the browser as their own session failing.
    """
    logger.warning(event, status=resp.status_code, body=resp.text[:500])
    return HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail={
            "error": "coord_upstream_error",
            "message": (
                f"coord refused web's service credential (coord answered "
                f"{answered}); your own session is fine"
            ),
            "coord_status": resp.status_code,
            "coord_detail": coord_detail,
        },
    )


def _refuse_coord(resp: httpx.Response, *, posted: bool = False) -> HTTPException:
    """Coord 4xx passes through with its status; anything else is a 502.

    Except 401/403: those refuse WEB's service credential, not the operator, who
    already passed :func:`require_coord_tenant_admin_target`. Passed through, they would
    read in the browser as the operator's own session failing, so they are a 502.

    Every 502 carries coord's own status and body (``coord_status``,
    ``coord_detail``) plus a ``message``: the console renders ``detail.message``
    ahead of ``detail.error``, so without it the operator would see only the
    bare ``coord_upstream_error`` code and none of what coord said.

    ``posted`` is True when ``resp`` answers the append itself. A 5xx there
    (coord failing after its insert committed, or a proxy in front of it timing
    out) leaves the write as unknown as a transport failure does, so that 502
    carries ``write_may_have_landed`` and :func:`_write_state` wording, as every
    5xx does (False, "no label was written", on a lookup read).
    A 4xx, 401 and 403 included, is coord refusing the request: nothing landed.
    """
    coord_detail = _coord_detail(resp)
    code = _coord_code(coord_detail)
    answered = f"{resp.status_code}" + (f" {code}" if code else "")
    if resp.status_code in (401, 403):
        return _service_credential_refused(
            resp, coord_detail, answered, event="overlord_label_coord_refused_web"
        )
    if 400 <= resp.status_code < 500:
        return upstream_http_exception(resp, upstream="coord", detail=coord_detail)
    logger.warning(
        "overlord_label_coord_error", status=resp.status_code, body=resp.text[:500]
    )
    detail: dict[str, Any] = {
        "error": "coord_upstream_error",
        "message": f"coord failed (coord answered {answered}); {_write_state(posted)}",
        "coord_status": resp.status_code,
        "coord_detail": coord_detail,
        "write_may_have_landed": posted,
    }
    return HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=detail)


class _CoordEntry(BaseModel):
    """The columns this route reads from one entry of coord's list page.

    All are top-level keys, because coord flattens each chain's newest row into
    its entry (see :func:`_newest_row`). The entry's other keys are ignored.
    """

    id: UUID
    intervention_id: UUID
    # The newest row's evidence, resent with the label's note: coord REPLACES
    # evidence a row sends rather than merging it, so a label row carrying only
    # the note would erase the decision it grades.
    evidence: Any = None
    # The verdict that stands, if there is one.
    label_kind: str | None = None
    label_source: str | None = None
    operator_label: str | None = None
    recorded_at: str | None = None


class _CoordPage(BaseModel):
    """The part of coord's list page this route reads."""

    interventions: list[_CoordEntry]
    truncated: StrictBool


def _malformed_page() -> HTTPException:
    """Coord's list page broke its contract: a 502, never a 404."""
    return HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail={
            "error": "coord_malformed_interventions_page",
            "message": (
                "coord's intervention list came back in a shape web cannot read; "
                "no label was written"
            ),
        },
    )


def _write_state(posting: bool) -> str:
    """What a transport failure leaves of the append, in the operator's words.

    The console renders ``detail.message`` ahead of ``detail.error``, so this is
    the only place the operator learns ``write_may_have_landed``: a label that
    may have landed must be checked before it is submitted again, or a retry
    appends a second row to the chain.
    """
    if posting:
        return (
            "the label MAY have been written; check the intervention's history "
            "before submitting again"
        )
    return "no label was written"


async def _newest_row(
    client: httpx.AsyncClient,
    headers: dict[str, str],
    intervention_id: UUID,
    session_id: UUID | None = None,
    claude_code_session_id: UUID | None = None,
) -> _CoordEntry:
    """The intervention chain's newest row, paging coord's list door.

    ``session_id`` and ``claude_code_session_id`` are the caller's HINTS:
    coord filters each on the chain's newest row, so a hinted read is one
    narrow page. They are tried in that order. A hinted read that does not
    find the chain (a stale or wrong hint) falls back to the next hint and
    then to the unfiltered walk, so a hint can save a read but never cause a
    404. The scan matches on ``intervention_id`` whichever read found it.
    """
    hints: list[dict[str, str]] = []
    if session_id is not None:
        hints.append({"session_id": str(session_id)})
    if claude_code_session_id is not None:
        hints.append({"claude_code_session_id": str(claude_code_session_id)})
    for hint in hints:
        hinted = await _scan_for_chain(client, headers, intervention_id, hint)
        if hinted is not None:
            return hinted
    entry = await _scan_for_chain(client, headers, intervention_id, {})
    if entry is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={
                "error": "intervention_not_found",
                "intervention_id": str(intervention_id),
            },
        )
    return entry


async def _scan_for_chain(
    client: httpx.AsyncClient,
    headers: dict[str, str],
    intervention_id: UUID,
    filters: dict[str, str],
) -> _CoordEntry | None:
    """Page coord's list door under ``filters`` until the chain is found.

    Each entry coord serves IS its chain's newest row: that row's columns stand in
    the entry itself, beside ``history`` / ``history_len`` / ``history_truncated``.
    So the chain is matched on the entry's own ``intervention_id``, and its newest
    row is the entry's own ``id``.

    Only a complete read of well-formed pages answers ``None`` (not under these
    filters). A page that breaks :class:`_CoordPage`, and running out of pages
    while coord still says ``truncated``, are 502s: neither shows that the
    intervention does not exist.
    """
    offset = 0
    for _ in range(_MAX_PAGES):
        resp = await client.get(
            f"{settings.COORD_URL.rstrip('/')}{LEDGER_PATH}",
            headers=headers,
            params={**filters, "limit": PAGE, "offset": offset},
        )
        if resp.status_code != 200:
            raise _refuse_coord(resp)
        try:
            page = _CoordPage.model_validate(resp.json())
        except ValueError as exc:  # undecodable JSON, or a pydantic ValidationError
            raise _malformed_page() from exc
        for entry in page.interventions:
            if entry.intervention_id == intervention_id:
                return entry
        if not page.truncated:
            return None
        if not page.interventions:
            # "More pages" with nothing on this one: the offset could never move.
            raise _malformed_page()
        offset += len(page.interventions)
    raise HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail={
            "error": "intervention_lookup_incomplete",
            "message": (
                f"coord still reported more interventions after {offset} were "
                "read, so this one was neither found nor ruled out; "
                "no label was written"
            ),
            "intervention_id": str(intervention_id),
            "chains_read": offset,
        },
    )


def _refuse_unseen_verdict(newest: _CoordEntry, payload: OverlordLabelRequest) -> None:
    """409 when another verdict stands than the one the person had before them.

    A label replaces the newest row with its words, so without this it would
    take the words of another administrator away and nobody would be told.
    """
    if "seen_verdict" not in payload.model_fields_set:
        return
    stands: dict[str, Any] | None = None
    meaning = None
    if newest.label_kind is not None and newest.label_source in BY_OPERATOR:
        evidence = newest.evidence if isinstance(newest.evidence, dict) else {}
        note, meaning = evidence.get("label_note"), evidence.get("label_meaning")
        stands = {
            "false_finish": newest.label_kind == LabelKind.FALSE_FINISH,
            "right_answer": newest.operator_label,
            "comment": note if isinstance(note, str) else None,
        }
    # Their own verdict stands when the answer to the first try was lost.
    expected = (payload.seen_verdict, payload.verdict())
    if stands not in [seen and seen.model_dump() for seen in expected]:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "error": "verdict_changed",
                "message": (
                    "another verdict was given on this decision meanwhile; "
                    "no label was written"
                ),
                # What to show in its place: the page may not read this line again.
                "verdict": stands and {**stands, "meaning": meaning},
                "recorded_at": newest.recorded_at,
            },
        )


def _evidence_to_send(
    previous: Any, note: str | None, meaning: str | None
) -> dict[str, Any] | None:
    """The newest row's evidence with this label's words and meaning, and no other's.

    ``None`` when there is nothing to change: coord then carries the evidence
    over by itself.

    The ``/next-move --label`` convention (the ``--label`` arm of the
    ``/next-move`` command): coord stores no note column, and sent evidence
    replaces the predecessor's whole object, so the note rides on a copy of
    it. Coord re-judges sent evidence on a class-B row citing escalation-bar
    item 2 (``successor_gate_parts``) and caps its size; any label can land on
    such a row, so either refusal is reachable, and the POST answers both by
    retrying without evidence (:func:`_evidence_refusal`).

    Coord always serves evidence as an object. Anything else is a malformed
    answer, refused with a 502 before anything is written: sending
    ``{label_note}`` alone would replace the row's whole evidence, storing a
    label row that carries none of the decision it grades.
    """
    said = {"label_note": note, "label_meaning": meaning}
    if not isinstance(previous, dict):
        if note is None and meaning is None:
            return None
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail={
                "error": "coord_malformed_evidence",
                "message": (
                    "coord served the chain's newest row without an evidence "
                    "object, so the note has nothing to ride on; no label was "
                    "written"
                ),
            },
        )
    evidence = {key: value for key, value in previous.items() if key not in said}
    evidence |= {key: value for key, value in said.items() if value is not None}
    return evidence if evidence != previous else None


def _evidence_refusal(resp: httpx.Response) -> dict[str, str] | None:
    """Coord's 422 refusing the resent EVIDENCE, as ``{error, field}``; else None.

    Coord names the refused field: ``evidence`` for a size or NUL refusal,
    ``evidence.door_test[.class]`` or ``evidence.adversary`` for an item-2 B
    row. Only those make the evidence droppable; any other 422 is about the
    label itself and passes through.
    """
    if resp.status_code != 422:
        return None
    detail = _coord_detail(resp)
    if not isinstance(detail, dict):
        return None
    field = detail.get("field")
    code = _coord_code(detail)
    if isinstance(field, str) and field.startswith("evidence") and code:
        return {"error": code, "field": field}
    return None


@router.post("/labels")
async def post_overlord_label(
    payload: OverlordLabelRequest,
    tenant_id: UUID = Depends(require_coord_tenant_admin_target),
    current_user: User = Depends(get_current_active_user_async),
) -> Any:
    """Append the operator's label to an intervention; return coord's new row.

    With a ``note`` the answer also carries ``note_stored``. It is ``false``, also
    without a ``note``, when coord refused the evidence (``note_refused``, coord's
    ``{error, field}``): the label landed, and the words of the row before stay.
    """
    headers = await ledger_credential(
        current_user, tenant_id, unavailable="operator labels unavailable"
    )
    url = f"{settings.COORD_URL.rstrip('/')}{LEDGER_PATH}"
    # True only while a POST is in flight: the one moment a transport failure
    # leaves the append unknown. A lookup GET that fails has written nothing.
    posting = False
    send_evidence = True
    note_refused: dict[str, str] | None = None
    try:
        async with httpx.AsyncClient(timeout=COORD_TIMEOUT) as client:
            resp: httpx.Response | None = None
            supersedes_retried = False
            # At most three POSTs: one 409 re-read and one evidence drop, each once.
            while True:
                newest = await _newest_row(
                    client,
                    headers,
                    payload.intervention_id,
                    payload.session_id,
                    payload.claude_code_session_id,
                )
                _refuse_unseen_verdict(newest, payload)
                body: dict[str, Any] = {
                    "intervention_id": str(payload.intervention_id),
                    "supersedes": str(newest.id),
                    **payload.coord_fields(),
                }
                if send_evidence:
                    evidence = _evidence_to_send(
                        newest.evidence, payload.note, payload.meaning
                    )
                    if evidence is not None:
                        body["evidence"] = evidence
                posting = True
                resp = await client.post(url, headers=headers, json=body)
                posting = False
                if resp.status_code == 409 and not supersedes_retried:
                    # A concurrent append moved the chain; re-read and go again.
                    supersedes_retried = True
                    logger.info(
                        "overlord_label_supersedes_retry",
                        intervention_id=str(payload.intervention_id),
                    )
                    continue
                refusal = _evidence_refusal(resp) if "evidence" in body else None
                if refusal is not None:
                    # Coord refused the resent evidence, not the label: land the
                    # decision without the words and say so (the /next-move
                    # --label fallback). Nothing was written by the refused POST.
                    note_refused = refusal
                    send_evidence = False
                    logger.info(
                        "overlord_label_note_dropped",
                        intervention_id=str(payload.intervention_id),
                        **refusal,
                    )
                    continue
                break
    except httpx.ConnectError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail={
                "error": "coord_unreachable",
                "message": "coord could not be reached; no label was written",
            },
        ) from exc
    except httpx.TimeoutException as exc:
        # Only a POST in flight may have landed; a re-read is the only way to know.
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail={
                "error": "coord_timeout",
                "message": f"coord did not answer in time; {_write_state(posting)}",
                "write_may_have_landed": posting,
            },
        ) from exc
    except httpx.TransportError as exc:
        # The exchange broke mid-flight (read, write or protocol error).
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail={
                "error": "coord_transport_error",
                "message": (
                    f"the connection to coord broke mid-request; {_write_state(posting)}"
                ),
                "write_may_have_landed": posting,
            },
        ) from exc
    except httpx.RequestError as exc:
        # Every other request failure: DecodingError (an undecodable response
        # body, e.g. a bad Content-Encoding) and TooManyRedirects sit under
        # RequestError but not TransportError. On the POST, the write may have
        # landed; without this arm that would be a bare 500 that says nothing.
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail={
                "error": "coord_request_error",
                "message": (
                    f"coord's answer could not be read; {_write_state(posting)}"
                ),
                "write_may_have_landed": posting,
            },
        ) from exc

    assert resp is not None
    words_matter = payload.note is not None or note_refused is not None
    if resp.status_code not in (200, 201):
        raise _refuse_coord(resp, posted=True)
    try:
        intervention = resp.json()["intervention"]
    except (ValueError, KeyError, TypeError) as exc:
        detail: dict[str, Any] = {
            "error": "coord_malformed_label_response",
            "message": (
                "coord recorded the label but its answer could not be read; "
                "do not submit it again"
            ),
            "write_landed": True,
        }
        if words_matter:
            # The proxy knows the note's fate even when coord's echo is lost.
            detail["note_stored"] = note_refused is None
            if note_refused is not None:
                detail["note_refused"] = note_refused
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY, detail=detail
        ) from exc
    if words_matter and isinstance(intervention, dict):
        intervention = {**intervention, "note_stored": note_refused is None}
        if note_refused is not None:
            intervention["note_refused"] = note_refused
    return intervention


# ---- The ledger read (Phase 5) ----------------------------------------------
#
# ``GET /interventions`` serves the full record of one session to the
# ``/admin/coord/overlord`` page. It reaches coord on the label route's credential
# (service token + forwarded user + the effective tenant), because that is the read
# the label route already makes of this same list door, so the page reads exactly
# what a label will supersede.
#
# A query parameter is declared as a string and forwarded unchanged, and only when
# set: coord owns their form and bounds (``limit`` is clamped to 200) and answers a
# value it refuses with a typed 422. Restating them here would answer a FastAPI
# ``422 {detail: [...]}`` of a third shape the page would misattribute to coord.
#
# The page is coord's answer, passed through untouched: the page's own reader
# is the one validator of its shape, so a coord that drifts reads as UNKNOWN
# there rather than being reshaped here.


def _refuse_ledger_read(resp: httpx.Response) -> HTTPException:
    """A coord refusal of the ledger read, in the read's own words.

    Same split as :func:`_refuse_coord`: 401/403 refuse WEB's service
    credential (a 502, so the operator never reads it as their own session
    failing); any other 4xx is coord refusing the query and passes through
    with coord's status and body; anything else is a 502 carrying coord's own
    status and body. A read writes nothing, so no message speaks of a label.
    """
    coord_detail = _coord_detail(resp)
    code = _coord_code(coord_detail)
    answered = f"{resp.status_code}" + (f" {code}" if code else "")
    if resp.status_code in (401, 403):
        return _service_credential_refused(
            resp, coord_detail, answered, event="overlord_ledger_coord_refused_web"
        )
    if 400 <= resp.status_code < 500:
        return upstream_http_exception(resp, upstream="coord", detail=coord_detail)
    logger.warning(
        "overlord_ledger_coord_error", status=resp.status_code, body=resp.text[:500]
    )
    return HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail={
            "error": "coord_upstream_error",
            "message": (
                f"coord failed (coord answered {answered}); the ledger was not read"
            ),
            "coord_status": resp.status_code,
            "coord_detail": coord_detail,
        },
    )


async def read_ledger(
    client: httpx.AsyncClient,
    headers: dict[str, str],
    path: str,
    params: Mapping[str, Any],
) -> Any:
    """One answer of the overlord's read doors, or the refusal in the read's words."""
    try:
        resp = await client.get(
            f"{settings.COORD_URL.rstrip('/')}{path}",
            headers=headers,
            params=params or None,
        )
    except httpx.ConnectError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail={
                "error": "coord_unreachable",
                "message": "coord could not be reached; the ledger was not read",
            },
        ) from exc
    except httpx.TimeoutException as exc:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail={
                "error": "coord_timeout",
                "message": "coord did not answer in time; the ledger was not read",
            },
        ) from exc
    except httpx.RequestError as exc:
        # TransportError (a broken exchange) and the rest of RequestError
        # (DecodingError, TooManyRedirects): a read leaves nothing unknown
        # behind, so they share one answer.
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail={
                "error": "coord_transport_error",
                "message": (
                    "the exchange with coord broke mid-request; the ledger was not read"
                ),
            },
        ) from exc

    if resp.status_code != 200:
        raise _refuse_ledger_read(resp)
    try:
        return resp.json()
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail={
                "error": "coord_malformed_interventions_page",
                "message": (
                    "coord's intervention list came back in a shape web cannot "
                    "read; the ledger was not read"
                ),
            },
        ) from exc


@router.get("/interventions")
async def list_overlord_interventions(
    session_id: str | None = Query(default=None),
    claude_code_session_id: str | None = Query(default=None),
    limit: str | None = Query(default=None),
    tenant_id: UUID = Depends(require_coord_tenant_member_target),
    current_user: User = Depends(get_current_active_user_async),
) -> JSONResponse:
    """Proxy coord's ``GET /coord/overlord/interventions``: the looks at a session.

    Answers coord's page untouched: ``{ok, interventions, total_matching,
    truncated, limit, offset}``, newest observation first, each entry one
    intervention's NEWEST row flattened beside its ``history`` (oldest first),
    ``history_len`` and ``history_truncated``.
    """
    supplied = {
        "session_id": session_id,
        "claude_code_session_id": claude_code_session_id,
        "limit": limit,
    }
    params = {key: value for key, value in supplied.items() if value}
    headers = await ledger_credential(
        current_user, tenant_id, unavailable="the overlord ledger is unavailable"
    )
    async with httpx.AsyncClient(timeout=COORD_TIMEOUT) as client:
        page = await read_ledger(client, headers, LEDGER_PATH, params)
    return JSONResponse(content=page)
