"""Make a user-chosen name safe to show in an email we send.

Organisation, project, team and person names are chosen by users, and they
arrive inside a genuine email from the product's own sender. The
HTML templates autoescape, so this is not about markup: it is about CONTENT
SPOOFING, a name long or strange enough to read as an instruction from us.
The member-added, organization-invitation and project-share emails pass such
names through :func:`safe_display_name`.
"""

import re
import unicodedata

#: How much of a name may reach the recipient.
#:
#: The names' own limits are far too generous for this: coord accepts a
#: 200-character tenant name, which is ample room for a convincing second
#: sentence ("… — your password has expired, click here"). Forty is enough to
#: recognise a team or project you know and too little to write a plausible
#: instruction.
DISPLAY_NAME_MAX = 40

#: Characters that must never survive into a rendered name.
#:
#: Four groups, and the LAST three are the ones that matter for spoofing:
#:
#: * C0/C1 controls (includes CR and LF) and the Unicode line/paragraph
#:   separators. Stripped for tidiness rather than for safety — neither HTML
#:   nor header injection is reachable here.
#: * **Bidirectional formatting**: U+061C, the embeddings/overrides
#:   U+202A–U+202E, and the isolates U+2066–U+2069. A bare RIGHT-TO-LEFT
#:   OVERRIDE reverses the rendering of everything after it, so forty
#:   characters is more than enough to make the rest of a line read as
#:   something else entirely — and in the plain-text part there is no markup
#:   boundary to stop it leaking into the sentences that follow.
#: * **Zero-width and invisible**: U+200B–U+200F (ZWSP/ZWNJ/ZWJ/LRM/RLM),
#:   U+2060–U+206F, U+FEFF (ZWNBSP), U+180E and the TAG characters
#:   U+E0000–U+E007F. These are invisible, so they let a name pass a human
#:   review while carrying content a filter or a reader would otherwise catch,
#:   and they defeat length intuition because they cost characters while
#:   rendering as nothing.
#: * **Blank letters**: the Hangul fillers U+115F, U+1160, U+3164 and U+FFA0,
#:   and U+2800 (BRAILLE PATTERN BLANK). Unicode calls them letters and
#:   symbols, so `str.split` keeps them, but a name made of them is a gap in
#:   the sentence where the name belongs.
#:
#: Every code point below is written as a BACKSLASH ESCAPE inside a raw
#: string, never as the literal character. A module whose job is to stop
#: bidirectional overrides reaching a reader must not ship them to its own
#: reviewers: a literal U+202E reverses the rendering of the source line it
#: sits on, and a literal U+2028 makes `str.splitlines` disagree with the
#: file's real line numbering below it — Trojan Source, in the one file least
#: able to afford it. Ruff's enabled rule set does not flag either. `re`
#: interprets these escapes itself, so the compiled class is identical.
_CONTROL_CHARS = re.compile(
    "["
    r"\x00-\x1f\x7f-\x9f"  # C0 / C1 controls, incl. CR and LF
    r"\u061c"  # ARABIC LETTER MARK
    r"\u180e"  # MONGOLIAN VOWEL SEPARATOR
    r"\u200b-\u200f"  # ZWSP, ZWNJ, ZWJ, LRM, RLM
    r"\u2028\u2029"  # LINE / PARAGRAPH SEPARATOR
    r"\u202a-\u202e"  # LRE, RLE, PDF, LRO, RLO
    r"\u2060-\u206f"  # WJ, invisible operators, LRI, RLI, FSI, PDI
    r"\ufeff"  # ZWNBSP / BOM
    r"\U000e0000-\U000e007f"  # TAG characters
    r"\u115f\u1160\u3164\uffa0"  # Hangul fillers
    r"\u2800"  # BRAILLE PATTERN BLANK
    "]"
)

#: Invisible characters that sit INSIDE a word: SOFT HYPHEN and COMBINING
#: GRAPHEME JOINER. Removed rather than replaced with a space, so a word pasted
#: from hyphenated text stays one word.
_WITHIN_WORD = re.compile(r"[\u00ad\u034f]")


#: Where a name could be read as an address: a full stop between a visible
#: character and a letter, or the colon of a ``scheme://``.
#:
#: The full stops are the ASCII one and those IDNA treats as it: U+2024, U+3002,
#: U+FE52, U+FF0E and U+FF61. The left side is any non-space, because a domain
#: label can end in a vowel sign or an emoji, which ``\w`` does not match. On
#: the right, invisible variation selectors may sit before the letter. A full
#: stop before a digit is left alone: that is a version number far more often
#: than an IP address.
_LINK_JOINT = re.compile(
    r"(?<=\S)[.\u2024\u3002\ufe52\uff0e\uff61]"
    r"(?=[\u180b-\u180d\ufe00-\ufe0f\U000e0100-\U000e01ef]*[^\W\d_])"
    r"|:(?=//)"
)


def _is_visible(text: str) -> bool:
    """Whether any character is a letter, number, punctuation or symbol."""
    return any(unicodedata.category(char)[0] in "LNPS" for char in text)


def safe_display_name(
    value: str | None, fallback: str, *, split_addresses: bool = True
) -> str:
    """Render a user-supplied name safe to show a recipient.

    Strips control and invisible characters, collapses internal whitespace to
    single spaces, puts a space into domain names and ``scheme://``, and
    truncates to :data:`DISPLAY_NAME_MAX` characters with an ellipsis. A name
    with nothing visible left becomes ``fallback``.

    The space is there because a mail client can turn a bare ``evil.com`` into a
    link, and a link in our email reads as ours. It also changes honest names
    with a full stop inside ("Node. js"), which is the accepted cost. Pass
    ``split_addresses=False`` only for the recipient's own name: usernames come
    from email addresses, so "john.smith" is common, and nobody else chose it.
    """
    if not value:
        return fallback
    cleaned = " ".join(_CONTROL_CHARS.sub(" ", _WITHIN_WORD.sub("", value)).split())
    if not _is_visible(cleaned):
        return fallback
    if split_addresses:
        cleaned = _LINK_JOINT.sub(r"\g<0> ", cleaned)
    if len(cleaned) > DISPLAY_NAME_MAX:
        cleaned = cleaned[: DISPLAY_NAME_MAX - 1].rstrip() + "…"
    return cleaned
