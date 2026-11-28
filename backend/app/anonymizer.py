"""Remove personal data from text before it is sent to the AI (ADR 0003, Feature 5.2).

How it works:
  1. An `Anonymizer` runs a list of *redactors* over the text. Each redactor finds one
     kind of personal data (ID numbers, names, emails...) and returns where it is.
  2. Every value found is replaced with a placeholder such as `[ID_1]`. The same value
     always gets the same placeholder, so the AI can still see that two mentions match.
  3. The Anonymizer remembers which placeholder stands for which value, so `restore()`
     can put the real values back into the AI's answer on our server.

Use one Anonymizer per AI request, so that all the texts in the request share the same
placeholders:

    anon = Anonymizer()
    safe_title = anon.anonymize(task.title)      # "Appeal for [ID_1]"
    ...send safe text to Gemini...
    summary = anon.restore(ai_answer)            # "Appeal for 123456782"

Adding a new kind of personal data (e.g. User Story 5.2.2, names and emails): write a
class with a `label` and a `find(text)` method (see `Redactor`) and add it to
`DEFAULT_REDACTORS`. Nothing else needs to change.
"""
from __future__ import annotations

import re
from typing import Iterable, Optional, Protocol

Span = tuple[int, int]  # (start, end) of a match, like re.Match.span()


class AnonymizationError(RuntimeError):
    """Anonymization could not be completed, so the text must NOT be sent to the AI."""


class Redactor(Protocol):
    """One kind of personal data.

    label:      used in the placeholder, e.g. "ID" -> "[ID_1]". Letters only.
    find(text): where this kind of data appears in the text.
    key(value): what counts as "the same value" (e.g. ignore a dash in an ID number).
    """

    label: str

    def find(self, text: str) -> Iterable[Span]: ...

    def key(self, value: str) -> str: ...


# ---------------------------------------------------------------------------
# User Story 5.2.1: Israeli ID numbers (Teudat Zehut)
# ---------------------------------------------------------------------------


def is_valid_israeli_id(value: str) -> bool:
    """Check an Israeli ID number with its check digit (the official algorithm).

    Digits are multiplied alternately by 1 and 2. When a product has two digits its
    digits are added (14 -> 1 + 4 = 5). The ID is valid if the total divides by 10.
    Accepts 9 digits, optionally written as 12345678-9, 123 456 789 or 123-456-789.
    """
    digits = value.replace("-", "").replace(" ", "")
    if len(digits) != 9 or not digits.isdigit():
        return False
    total = 0
    for i, ch in enumerate(digits):
        product = int(ch) * (1 if i % 2 == 0 else 2)
        total += product - 9 if product > 9 else product
    return total % 10 == 0


class IsraeliIdRedactor:
    """Finds valid Israeli ID numbers written as 123456782, 12345678-2, 123 456 782 or 123-456-782.

    Only standalone numbers count: digits that are part of a longer number (a phone
    number, a timestamp, another ID) are left alone, and so are numbers whose check
    digit is wrong. Shorter numbers padded with zeros (old 8-digit IDs) are not matched
    on purpose: about 1 in 10 random numbers would pass the check, so grades and course
    codes would be masked. Groups of three must use the same separator throughout, so
    phone numbers such as 050 123 4567 or 052-123-4567 are not matched either.
    """

    label = "ID"

    # Not preceded by a digit (or "digit-"), not followed by a digit (or "-digit").
    _pattern = re.compile(r"(?<!\d)(?<!\d-)(?:\d{9}|\d{8}-\d)(?!-?\d)")
    # 123 456 782 or 123-456-782: three groups of three with the same separator, and no
    # digit group directly before or after (so it is not part of a longer number).
    _grouped = re.compile(r"(?<!\d)(?<!\d[ -])\d{3}([ -])\d{3}\1\d{3}(?![ -]?\d)")

    def find(self, text: str) -> Iterable[Span]:
        for pattern in (self._pattern, self._grouped):
            for match in pattern.finditer(text):
                if is_valid_israeli_id(match.group()):
                    yield match.span()

    def key(self, value: str) -> str:
        return value.replace("-", "").replace(" ", "")


# ---------------------------------------------------------------------------
# User Story 5.2.2: Email addresses and names (AB#40)
# ---------------------------------------------------------------------------


class EmailRedactor:
    """Finds email addresses in Hebrew or English text.

    Matches standard email addresses such as user@example.com and
    student+tag@jct.ac.il. Dots, hyphens, and commas that immediately follow
    the address (punctuation ending a sentence) are excluded from the match.
    A hyphen-minus used as a prefix connector (e.g. ``ל-user@domain``) does
    not prevent detection.
    """

    label = "EMAIL"

    # local-part @ domain (one or more .label)
    # Negative lookbehind: not preceded by an alpha/digit/underscore/plus
    # (a hyphen connector such as ל- is allowed before).
    # Positive lookahead: must be followed by a non-identifier character or EOL
    # (so we don't match embedded addresses inside longer tokens).
    _pattern = re.compile(
        r"(?<![a-zA-Z0-9_+])[a-zA-Z0-9_.+]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+"
        r"(?=[^a-zA-Z0-9_]|$)",
        re.IGNORECASE,
    )

    def find(self, text: str) -> Iterable[Span]:
        for match in self._pattern.finditer(text):
            # Strip trailing sentence-ending punctuation (., , ; :)
            start, end = match.start(), match.end()
            while end > start and text[end - 1] in ".,;:":
                end -= 1
            if end > start:
                yield start, end

    def key(self, value: str) -> str:
        return value.lower()


# ---------------------------------------------------------------------------
# Supporting data for NameRedactor
# ---------------------------------------------------------------------------

COMMON_HEBREW_FIRST_NAMES: frozenset[str] = frozenset({
    "אברהם", "יצחק", "יעקב", "משה", "אהרן", "דוד", "שלמה", "יוסף", "דניאל",
    "איתי", "נועם", "אורי", "עומר", "יונתן", "אריאל", "מתן", "רועי", "עידו",
    "אלון", "תומר", "גיא", "איתמר", "יואב", "אסף", "יאיר", "מיכאל", "בניה",
    "אלקנה", "שוהם", "שמעון", "יהודה", "שרה", "רבקה", "רחל", "לאה", "מרים",
    "חנה", "יעל", "נועה", "מאיה", "תמר", "שירה", "טל", "מיכל", "עדי", "רוני",
    "דנה", "הילה", "רות", "רעות", "שקד", "יובל", "אור", "שחר", "עינת", "ליטל",
    "קרן", "מור", "ספיר", "אבי", "חיים", "שלום", "ניר", "רון", "שלומי", "גיל",
    "אלי", "רן", "דור", "ליאור", "נדב", "שי", "בן", "עמית", "מאור", "הדס",
    "רותם", "מורן", "שני", "לירון", "שיר", "ישראל", "אלכס", "איגור", "בוריס",
})

EXCLUDED_HEBREW_PHRASES: frozenset[str] = frozenset({
    "מבני נתונים", "מערכות הפעלה", "הנדסת תוכנה", "מדעי המחשב", "אלגוריתמים ומבני",
    "תרגיל בית", "תרגילי בית", "עבודת בית", "עבודת הגשה", "מבחן אמצע", "מבחן סופי",
    "פרויקט גמר", "סמסטר א", "סמסטר ב", "סמסטר קיץ", "שנת לימודים", "חוברת קורס",
    "הודעת מערכת", "לוח מודעות", "תנאי הגשה", "ציון סופי", "חובת הגשה",
})

EXCLUDED_ENGLISH_PHRASES: frozenset[str] = frozenset({
    "Data Structures", "Operating Systems", "Computer Science", "Software Engineering",
    "Final Project", "Home Work", "Homework Assignment", "Midterm Exam", "Final Exam",
    "Machine Learning", "Artificial Intelligence", "Deep Learning", "Discrete Mathematics",
    "Linear Algebra", "Information Systems", "Due Date", "Course Overview", "Academic Year",
})


class NameRedactor:
    """Finds personal names in Hebrew and English text.

    Detection rules (in priority order, higher wins via span merging):
    1. Custom profile names supplied at construction time.
    2. Names following Hebrew academic titles:
       ד"ר / דר' / דוקטור / פרופ' / פרופסור / מר / גב' / גברת.
    3. Names following English academic titles:
       Prof / Professor / Dr / Doctor / Mr / Mrs / Ms.
    4. Names following Hebrew role labels with a **required** colon:
       מרצה: , מתרגל: , מורה: , איש קשר: , מאת: , נבדק ע"י: …
       (Colon is mandatory so "בודק המטלה" is not confused with a role label.)
    5. Names following English role labels with a **required** colon:
       Instructor: , TA: , Teaching Assistant: , Graded by: , Submitted by: …
    6. Standalone English full names: two consecutive Title-cased words, each
       at least 3 characters with lowercase after the initial capital
       (skips ALL-CAPS abbreviations like "ID", "CS", "AI").
    7. Known Hebrew first names (COMMON_HEBREW_FIRST_NAMES) followed by a
       second Hebrew word (last name), bounded by whitespace or sentence
       punctuation — the first word may carry a single-char preposition prefix
       (ל, מ, ב, כ, ש, ה).
    """

    label = "NAME"

    # One Hebrew word (possibly hyphenated/apostrophe-linked)
    _HW = r"[\u0590-\u05fe]+(?:['\u05f3\u05f4\"-][\u0590-\u05fe]+)*"

    # Hebrew honorific titles  (ד"ר, פרופ', מר, גב', …)
    _HEB_TITLE = (
        r"(?:"
        r"ד[\"\u05f4]ר"       # ד"ר  ד״ר
        r"|דר['\u05f3]?"      # דר'
        r"|דוקטור"
        r"|פרופ['\u05f3]?"    # פרופ'  פרופ
        r"|פרופסור"
        r"|מר(?!\w)"          # מר  (not מרצה)
        r"|גב['\u05f3]?"      # גב'
        r"|גברת"
        r")"
    )
    _ENG_TITLE = r"(?:Prof(?:essor|\.)?|Dr\.?|Doctor|Mr\.?|Mrs\.?|Ms\.?)"

    # Hebrew role labels — colon is **required** so "בודק המטלה" is not a role
    _HEB_ROLE = (
        r"(?:"
        r"מרצה(?:\s+הקורס)?"
        r"|מתרגל(?:ת)?(?:\s+הקורס)?"
        r"|בודק(?:ת)?(?:\s+המטלות?)?"
        r"|מורה(?:\s+הקורס)?"
        r"|איש\s+קשר"
        r"|שם(?:\s+מלא)?"
        r"|לפנות\s+אל|לפנות\s+ל"
        r"|מאת"
        r"|נבדק\s+ע[\"\u05f4]י|נבדק\s+על\s+ידי"
        r")"
    )
    _ENG_ROLE = (
        r"(?:"
        r"Full\s+Name|Teaching\s+Assistant|Submitted\s+by|Graded\s+by"
        r"|Instructor|Lecturer|Teacher|Contact|Name|TA"
        r")"
    )

    # English name word: Title-cased, ≥3 chars, has lowercase → not an acronym
    _EW = r"[A-Z][a-z]{2,}(?:-[A-Z][a-z]{2,})?"

    def __init__(self, names: Optional[Iterable[str]] = None):
        self._custom_names = [n.strip() for n in names if n and n.strip()] if names else []
        hw = self._HW
        ew = self._EW

        # 2. Hebrew title followed by 1–2 Hebrew words
        self._re_heb_title = re.compile(
            rf"(?<![^\s(\",\u05f3\u05f4]){self._HEB_TITLE}\s+({hw}(?:\s+{hw})?)",
            re.UNICODE,
        )

        # 3. English title followed by 1–2 Title-cased words
        self._re_eng_title = re.compile(
            rf"\b{self._ENG_TITLE}\s+({ew}(?:\s+{ew})?)\b"
        )

        # 4. Hebrew role label COLON name (colon is mandatory to avoid false positives)
        self._re_heb_role = re.compile(
            rf"(?<![^\s(\",\u05f3\u05f4]){self._HEB_ROLE}\s*:\s*({hw}(?:\s+{hw})?)",
            re.UNICODE,
        )

        # 5. English role label COLON name (colon is mandatory)
        self._re_eng_role = re.compile(
            rf"\b{self._ENG_ROLE}\s*:\s*({ew}(?:\s+{ew})?)\b"
        )

        # 6. Standalone English full name: two consecutive Title-cased words
        self._re_eng_full = re.compile(rf"\b({ew}\s+{ew})\b")

        # 7. Known Hebrew first name + last name.
        # An optional single-char preposition prefix (ל מ ב כ ש ה) is allowed.
        # The pair must end at whitespace, punctuation, or end-of-string.
        self._re_heb_known = re.compile(
            rf"(?<![^\s(\",\u05f3\u05f4])[להמבכש]?({hw})\s+({hw})"
            rf"(?=[\s,;:.!?()\"\u05f3\u05f4]|$)",
            re.UNICODE,
        )

    # ------------------------------------------------------------------

    def find(self, text: str) -> Iterable[Span]:
        candidates: list[Span] = []

        # 1. Custom profile names (highest priority)
        for name in self._custom_names:
            for m in re.finditer(rf"(?<!\w){re.escape(name)}(?!\w)", text, re.UNICODE):
                candidates.append(m.span())

        # 2. Hebrew titles
        for m in self._re_heb_title.finditer(text):
            candidates.append(m.span(1))

        # 3. English titles
        for m in self._re_eng_title.finditer(text):
            val = m.group(1)
            if val not in EXCLUDED_ENGLISH_PHRASES:
                candidates.append(m.span(1))

        # 4. Hebrew role labels (colon-separated)
        for m in self._re_heb_role.finditer(text):
            val = m.group(1)
            if val not in EXCLUDED_HEBREW_PHRASES:
                candidates.append(m.span(1))

        # 5. English role labels (colon-separated)
        for m in self._re_eng_role.finditer(text):
            val = m.group(1)
            if val not in EXCLUDED_ENGLISH_PHRASES:
                candidates.append(m.span(1))

        # 6. Standalone English full names
        for m in self._re_eng_full.finditer(text):
            val = m.group(1)
            if val not in EXCLUDED_ENGLISH_PHRASES:
                candidates.append(m.span(1))

        # 7. Known Hebrew first names + last name
        for m in self._re_heb_known.finditer(text):
            first = m.group(1)
            if first in COMMON_HEBREW_FIRST_NAMES:
                full = f"{first} {m.group(2)}"
                if full not in EXCLUDED_HEBREW_PHRASES:
                    candidates.append((m.start(1), m.end(2)))

        return self._merge_spans(candidates)

    @staticmethod
    def _merge_spans(spans: list[Span]) -> list[Span]:
        """Merge overlapping spans, keeping the longest span when two start at the same position."""
        if not spans:
            return []
        # Sort by start, then by length descending (longer span wins)
        sorted_spans = sorted(set(spans), key=lambda s: (s[0], -(s[1] - s[0])))
        merged: list[Span] = []
        for start, end in sorted_spans:
            if not merged:
                merged.append((start, end))
            else:
                _, prev_end = merged[-1]
                if start >= prev_end:
                    merged.append((start, end))
        return merged

    def key(self, value: str) -> str:
        return " ".join(value.strip().lower().split())


# Order matters only when two kinds could overlap; earlier redactors win.
DEFAULT_REDACTORS: list[Redactor] = [
    IsraeliIdRedactor(),
    EmailRedactor(),
    NameRedactor(),
]


class Anonymizer:
    """Replaces personal data with placeholders and can put it back afterwards."""

    def __init__(self, redactors: Optional[Iterable[Redactor]] = None):
        self.redactors: list[Redactor] = list(DEFAULT_REDACTORS if redactors is None else redactors)
        self._placeholder_for: dict[tuple[str, str], str] = {}  # (label, key) -> "[ID_1]"
        self._original_for: dict[str, str] = {}  # "[ID_1]" -> the value as first written
        self._counts: dict[str, int] = {}

    @property
    def mapping(self) -> dict[str, str]:
        """Placeholder -> original value. Never send this to the AI."""
        return dict(self._original_for)

    def _placeholder(self, redactor: Redactor, value: str) -> str:
        lookup = (redactor.label, redactor.key(value))
        if lookup not in self._placeholder_for:
            self._counts[redactor.label] = self._counts.get(redactor.label, 0) + 1
            placeholder = f"[{redactor.label}_{self._counts[redactor.label]}]"
            self._placeholder_for[lookup] = placeholder
            self._original_for[placeholder] = value
        return self._placeholder_for[lookup]

    def anonymize(self, text: Optional[str]) -> Optional[str]:
        """Return the text with all personal data replaced. None and "" pass through.

        Raises AnonymizationError if any redactor fails, so the caller can refuse to
        send the text instead of sending it half-cleaned.
        """
        if not text:
            return text
        for redactor in self.redactors:
            try:
                spans = sorted(redactor.find(text))
            except Exception as e:  # a bug in one redactor must never leak data
                raise AnonymizationError(f"{type(redactor).__name__} failed: {e}") from e
            # Number placeholders in reading order, then replace from the end so
            # earlier positions stay correct.
            replacements = [(start, end, self._placeholder(redactor, text[start:end])) for start, end in spans]
            for start, end, placeholder in reversed(replacements):
                text = text[:start] + placeholder + text[end:]
        return text

    def restore(self, text: Optional[str]) -> Optional[str]:
        """Put the original values back in place of any placeholders in the text."""
        if not text or not self._original_for:
            return text
        pattern = re.compile("|".join(re.escape(p) for p in self._original_for))
        return pattern.sub(lambda m: self._original_for[m.group()], text)
