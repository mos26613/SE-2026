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
# User Story 5.2.2: Email addresses and personal names
# ---------------------------------------------------------------------------


class EmailRedactor:
    """Finds email addresses such as ``dana.levi@mail.tau.ac.il``.

    Requires a domain with at least a two-letter TLD so ``@mention`` handles
    are left alone, and stops before trailing sentence punctuation.
    """

    label = "EMAIL"

    _pattern = re.compile(
        r"(?<![A-Za-z0-9._%+-])"
        r"[A-Za-z0-9_%+-]+(?:\.[A-Za-z0-9_%+-]+)*"
        r"@"
        r"[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}"
        r"\b"
    )

    def find(self, text: str) -> Iterable[Span]:
        for match in self._pattern.finditer(text):
            yield match.span()

    def key(self, value: str) -> str:
        return value.strip().lower()


# Curated common first names (Hebrew and English/transliterated) used to detect
# unlabeled "First Last" names without masking capitalized course titles such as
# "Linear Algebra" or "Software Engineering".
_EN_FIRST_NAMES: frozenset[str] = frozenset(
    {
        "adam", "adi", "agam", "alex", "alexander", "alice", "alon", "amit", "amir",
        "anna", "ari", "ariel", "avigail", "avi", "aviad", "aviv", "ayala", "ayelet",
        "bar", "barak", "ben", "benjamin", "carmel", "chen", "dan", "dana", "daniel",
        "danielle", "david", "dor", "doron", "eden", "efrat", "ehud", "eitan", "eli",
        "elad", "ella", "emily", "emma", "eran", "erez", "esther", "etai", "eyal",
        "gal", "galit", "gideon", "gil", "gilad", "guy", "hadar", "hagar", "hana",
        "hannah", "hila", "idan", "ido", "ilan", "ilana", "inbal", "itai", "itamar",
        "itzhak", "jacob", "john", "jonathan", "karen", "keren", "kfir", "liat",
        "lior", "liran", "lihi", "maayan", "maya", "michael", "michal", "miriam",
        "mor", "moran", "moshe", "nadav", "naomi", "neta", "nir", "nitzan", "noa",
        "noam", "ofer", "ofir", "omer", "omri", "or", "oren", "ori", "orly", "osher",
        "peleg", "rachel", "ran", "raz", "rebecca", "roei", "roi", "ron", "roni",
        "rotem", "ruth", "saar", "sagi", "sapir", "sarah", "shai", "shaked", "shani",
        "shira", "shlomi", "shlomo", "sivan", "stav", "tal", "tamar", "tamir",
        "tehil", "tehila", "tom", "tomer", "uri", "yael", "yair", "yaniv", "yarden",
        "yaron", "yehuda", "yoav", "yonatan", "yoni", "yossi", "yuval", "zohar",
    }
)

_HE_FIRST_NAMES: frozenset[str] = frozenset(
    {
        "אבי", "אביגיל", "אביב", "אביעד", "אדם", "אהוד", "אופיר", "אור", "אורי",
        "אורית", "אורלי", "אייל", "אילן", "אילנה", "איתי", "איתמר", "אלון", "אלי",
        "אלה", "אלעד", "אמיר", "אפרת", "אריאל", "ארז", "אסתר", "בנימין", "בר",
        "ברק", "גיא", "גיל", "גל", "גלית", "דוד", "דור", "דורון", "דן", "דנה",
        "דניאל", "דניאלה", "הדר", "הגר", "הילה", "זוהר", "חן", "חנה", "טל", "יאיר",
        "יהודה", "יואב", "יונתן", "יוני", "יוסי", "יובל", "יעל", "יניב", "יצחק",
        "ירדן", "ירון", "כפיר", "כרמל", "ליהי", "ליאור", "ליאת", "לירן", "מאיה",
        "מור", "מורן", "מיכאל", "מיכל", "מעיין", "מרים", "משה", "נדב", "נועה",
        "נועם", "נטע", "ניצן", "ניר", "נעמי", "ספיר", "סיון", "סתיו", "עדן",
        "עדי", "עומר", "עומרי", "עופר", "עידו", "עידן", "עמית", "ענבל", "ערן",
        "פלג", "רות", "רותם", "רז", "רחל", "רועי", "רון", "רוני", "שגיא", "שי",
        "שירה", "שלומי", "שלמה", "שני", "שקד", "שרה", "תהילה", "תום", "תומר",
        "תמר", "תמיר",
    }
)

# Common Hebrew words that may follow a first name in prose without being a surname.
_HE_STOPWORDS: frozenset[str] = frozenset(
    {
        "של", "על", "את", "עם", "אל", "מן", "לא", "כן", "או", "גם", "רק", "כי",
        "אם", "מה", "מי", "איך", "למה", "כמה", "כל", "הוא", "היא", "הם", "הן",
        "אני", "אתה", "אתם", "אנחנו", "זה", "זאת", "אלה", "אלו", "יש", "אין",
        "היה", "היתה", "היו", "יהיה", "אפשר", "צריך", "רוצה", "הגיש", "הגישה",
        "שלח", "שלחה", "כתב", "כתבה", "ביקש", "ביקשה", "קיבל", "קיבלה", "בקורס",
        "במבחן", "במטלה", "בבקשה", "תודה", "שלום", "בברכה", "לכבוד",
    }
)

# Common English words that can appear capitalized in headings/sentences and
# should not be treated as a surname after a first name.
_EN_NON_SURNAMES: frozenset[str] = frozenset(
    {
        "and", "or", "the", "for", "from", "with", "about", "regarding", "in", "on",
        "at", "to", "by", "of", "is", "was", "are", "were", "has", "have", "had",
        "homework", "assignment", "exam", "quiz", "course", "grade", "appeal",
        "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
        "january", "february", "march", "april", "june", "july", "august",
        "september", "october", "november", "december",
    }
)


class NameRedactor:
    """Finds personal names in English and Hebrew text.

    Matches names in two ways so both common and uncommon names are caught while
    leaving course titles and normal prose alone:
      1. After a title, role label, salutation, or sign-off (e.g. ``Dr. David Cohen``,
         ``Student: Dana Levi``, ``ד"ר דוד כהן``, ``שם: דנה לוי``, ``בברכה, נועה``).
      2. Unlabeled ``First Last`` pairs when the first token is a recognized first name
         and the following token looks like a surname rather than a stopword.
    """

    label = "NAME"

    _EN_PART = r"[A-Z][a-z]{1,24}(?:[-'][A-Za-z][a-z]{1,24})?"
    _HE_PART = r"[א-ת]{2,20}(?:[-'][א-ת]{2,20})?"

    # Contextual prefix (group 0 includes prefix; group 'name' is only the name itself).
    _en_context = re.compile(
        rf"(?<!\w)(?:"
        rf"(?:Dr|Prof|Mr|Mrs|Ms|Miss)\.?\s+|"
        rf"(?:Student(?:\s+Name)?|Name|Grader|Lecturer|Instructor|Professor|TA|Author|Submitted\s+by|From|To)\s*:\s*|"
        rf"(?:Dear|Hi|Hello)\s+(?:(?:Dr|Prof|Mr|Mrs|Ms)\.?\s+)?|"
        rf"(?:Regards|Sincerely|Best(?:\s+regards)?|Thanks)\s*,\s*"
        rf")(?P<name>{_EN_PART}(?:\s+(?:(?:Ben|Bar|Abu|Al|El|De|Van|Von)\s+)?{_EN_PART})?)\b"
    )

    _he_context = re.compile(
        rf"(?<![א-ת])(?:"
        rf'(?:ד"ר|דר\'|פרופ[\'׳]|מר|גב\'|גברת|עו"ד)\s+|'
        rf"(?:שם(?:\s+מלא|\s+הסטודנט(?:ית)?)?|סטודנט(?:ית)?|בודק(?:ת)?|מרצה|מתרגל(?:ת)?|מגיש(?:ה)?|שולח|מאת|עבור)\s*:\s*|"
        rf'(?:לכבוד|שלום|היי)\s+(?:(?:ד"ר|דר\'|פרופ[\'׳]|מר|גב\')\s+)?|'
        rf"בברכה\s*,?\s*\n\s*|בברכה\s*,\s*"
        rf")(?P<name>{_HE_PART}(?:\s+(?:(?:בן|בר|אבו)\s+)?{_HE_PART})?)(?![א-ת])"
    )

    _en_full_name = re.compile(rf"\b(?P<first>{_EN_PART})\s+(?P<last>(?:(?:Ben|Bar|Abu|Al|El|De|Van|Von)\s+)?{_EN_PART})\b")
    _he_full_name = re.compile(rf"(?<![א-ת])(?P<first>{_HE_PART})\s+(?P<last>(?:(?:בן|בר|אבו)\s+)?{_HE_PART})(?![א-ת])")

    def find(self, text: str) -> Iterable[Span]:
        spans: list[Span] = []

        for pattern in (self._en_context, self._he_context):
            for match in pattern.finditer(text):
                name_span = match.span("name")
                candidate = text[name_span[0]:name_span[1]]
                if not any(tok.lower() in _EN_NON_SURNAMES or tok in _HE_STOPWORDS for tok in candidate.split()):
                    spans.append(name_span)

        for match in self._en_full_name.finditer(text):
            first = match.group("first").lower()
            last_tokens = match.group("last").split()
            if first in _EN_FIRST_NAMES and all(t.lower() not in _EN_NON_SURNAMES for t in last_tokens):
                spans.append(match.span())

        for match in self._he_full_name.finditer(text):
            first = match.group("first")
            last_tokens = match.group("last").split()
            if first in _HE_FIRST_NAMES and all(t not in _HE_STOPWORDS for t in last_tokens):
                spans.append(match.span())

        return _merge_overlapping_spans(spans)

    def key(self, value: str) -> str:
        return " ".join(value.split()).lower()


def _merge_overlapping_spans(spans: list[Span]) -> list[Span]:
    """Sort spans by start and drop or merge overlaps so replacements never collide."""
    if not spans:
        return []
    ordered = sorted(spans, key=lambda s: (s[0], -(s[1] - s[0])))
    merged: list[Span] = [ordered[0]]
    for start, end in ordered[1:]:
        prev_start, prev_end = merged[-1]
        if start < prev_end:
            if end > prev_end:
                merged[-1] = (prev_start, end)
        else:
            merged.append((start, end))
    return merged


# Order matters only when two kinds could overlap; earlier redactors win.
# Emails run before names so "dana.levi@..." is replaced as [EMAIL_1] first.
DEFAULT_REDACTORS: list[Redactor] = [IsraeliIdRedactor(), EmailRedactor(), NameRedactor()]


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
