"""Pins on how ``plan_library`` tells a coord ANSWER from a transport failure."""

from app.services.plan_library.coord_answers import _detail_text, _parse_error_body


def test_detail_text_of_a_dict_detail_is_not_a_typed_answer() -> None:
    """Today's behaviour, pinned so that changing it is deliberate.

    ``_proxy_coord_get`` raises coord's body as a STRING, which parses. A dict
    detail (what ``structured_errors`` produces) becomes a Python repr, which
    does not, so a typed coord answer would be classified as a transport failure
    and trip the page's circuit. Turning structured errors on for this caller
    must change ``_detail_text`` too, and flip this test.
    """
    body = {"error": "db_error", "message": "coord's read failed"}

    assert _parse_error_body('{"error": "db_error"}') == {"error": "db_error"}
    assert _parse_error_body(_detail_text(body)) is None
