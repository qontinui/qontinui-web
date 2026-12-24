"""``safe_display_name`` — a user-chosen name, made safe to put in our emails."""

import pytest

from app.services.email.display_names import DISPLAY_NAME_MAX, safe_display_name


@pytest.mark.parametrize(
    ("name", "shown"),
    [
        ("https://evil.example/login", "https: //evil. example/login"),
        ("Visit evil.com now", "Visit evil. com now"),
        ("www.evil.com", "www. evil. com"),
        ("help@evil.com", "help@evil. com"),
        # The other full stops IDNA reads as ".".
        ("evil\u3002com", "evil\u3002 com"),
        ("evil\uff0ecom", "evil\uff0e com"),
        ("evil\uff61com", "evil\uff61 com"),
        ("evil\u2024com", "evil\u2024 com"),
        ("evil\ufe52com", "evil\ufe52 com"),
        # Labels ending in a vowel sign, an emoji or an accent mark.
        ("हिन्दी.com", "हिन्दी. com"),
        ("บี.com", "บี. com"),
        ("\U0001f4a9.com", "\U0001f4a9. com"),
        ("evil\u0301.com", "evil\u0301. com"),
        # A variation selector on either side of the dot.
        ("evil\ufe0f.com", "evil\ufe0f. com"),
        ("evil.\ufe0fcom", "evil. \ufe0fcom"),
        # The accepted cost: an honest name with a dot inside is split too.
        ("john.smith", "john. smith"),
        # An invisible character cannot hide the dot from the rule.
        ("evil.\u00adcom", "evil. com"),
    ],
)
def test_a_name_shaped_like_an_address_cannot_become_a_link(name: str, shown: str):
    assert safe_display_name(name, "a project") == shown


@pytest.mark.parametrize(
    "name",
    ["Checkout Flow", "Release 1.2.3", "Acme Inc.", "Müller & Söhne", "結帳流程"],
)
def test_an_ordinary_name_is_unchanged(name: str):
    assert safe_display_name(name, "a project") == name


@pytest.mark.parametrize(
    "name",
    [
        "\u3164",  # HANGUL FILLER
        "\uffa0\u115f\u1160",  # the other Hangul fillers
        "\u2800\u2800",  # BRAILLE PATTERN BLANK
        "\u00ad",  # SOFT HYPHEN
        "\u034f",  # COMBINING GRAPHEME JOINER
        "\ufe0f",  # a variation selector with nothing to select
        "\U000e0041",  # a TAG character
    ],
)
def test_a_name_that_renders_as_nothing_uses_the_fallback(name: str):
    assert safe_display_name(name, "a project") == "a project"


def test_the_recipients_own_dotted_name_is_kept():
    shown = safe_display_name("john.smith", "there", split_addresses=False)

    assert shown == "john.smith"


def test_a_soft_hyphen_does_not_split_a_word():
    assert safe_display_name("Donau\u00addampf", "a project") == "Donaudampf"


def test_separating_an_address_does_not_exceed_the_length_limit():
    shown = safe_display_name("a.b" * 40, "a project")

    assert len(shown) <= DISPLAY_NAME_MAX
