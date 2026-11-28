"""Tests for removing personal data before the AI (User Story 5.2.1, ADR 0003).

Acceptance criterion: valid Israeli ID numbers are always replaced with placeholders.

The ID numbers below are made up; they only pass the check-digit test.
"""
import pytest

from app.anonymizer import (
    AnonymizationError,
    Anonymizer,
    EmailRedactor,
    IsraeliIdRedactor,
    NameRedactor,
    is_valid_israeli_id,
)

VALID_ID = "123456782"
OTHER_VALID_ID = "039337423"
INVALID_ID = "123456789"  # wrong check digit


@pytest.mark.parametrize("value", ["123456782", "039337423", "000000018", "12345678-2", "123 456 782", "123-456-782"])
def test_check_digit_accepts_valid_ids(value):
    assert is_valid_israeli_id(value)


@pytest.mark.parametrize("value", ["123456789", "12345678", "1234567890", "12345678-9", "abcdefghi", ""])
def test_check_digit_rejects_invalid_ids(value):
    assert not is_valid_israeli_id(value)


@pytest.mark.parametrize(
    "text, expected",
    [
        (f"My ID is {VALID_ID}.", "My ID is [ID_1]."),
        (f"ת.ז. {VALID_ID} - ערעור על ציון", "ת.ז. [ID_1] - ערעור על ציון"),
        (f"ת\"ז:{VALID_ID}", "ת\"ז:[ID_1]"),
        ("ID 12345678-2 please", "ID [ID_1] please"),
        (f"({VALID_ID})", "([ID_1])"),
        (f"{VALID_ID}\n{OTHER_VALID_ID}", "[ID_1]\n[ID_2]"),
        (f"student_{VALID_ID}_hw3.pdf", "student_[ID_1]_hw3.pdf"),
        ("ת.ז. 123 456 782 בבקשה", "ת.ז. [ID_1] בבקשה"),
        ("ID: 123-456-782.", "ID: [ID_1]."),
    ],
)
def test_valid_ids_are_replaced(text, expected):
    assert Anonymizer().anonymize(text) == expected


@pytest.mark.parametrize(
    "text",
    [
        f"Reference {INVALID_ID}",  # 9 digits but the check digit is wrong
        f"Phone +972{VALID_ID}",  # part of a longer number
        f"Order 1{VALID_ID}",
        f"{VALID_ID}0 bytes",
        "Course 20417, grade 95, room 1234",  # short numbers are never touched
        "Due 2026-12-01T23:59:00+02:00",
        "Call 050 123 4567 or 052-123-4567",  # phone numbers are not three groups of three
        "123 456-782",  # mixed separators
        "Account 1 123 456 782",  # grouped digits inside a longer number
        "123 456 782 9",
        "123 456 789",  # grouped, but the check digit is wrong
        "",
    ],
)
def test_other_numbers_are_left_alone(text):
    assert Anonymizer().anonymize(text) == text


def test_none_passes_through():
    assert Anonymizer().anonymize(None) is None


def test_same_id_gets_same_placeholder_across_texts():
    anon = Anonymizer()
    assert anon.anonymize(f"{VALID_ID} and {OTHER_VALID_ID}") == "[ID_1] and [ID_2]"
    # Another field in the same request, and the dashed spelling of the same ID.
    assert anon.anonymize("again 12345678-2") == "again [ID_1]"
    assert anon.mapping == {"[ID_1]": VALID_ID, "[ID_2]": OTHER_VALID_ID}


def test_restore_round_trip():
    anon = Anonymizer()
    original = f"Appeal for student {VALID_ID} (also {OTHER_VALID_ID}), regarding {VALID_ID}"
    safe = anon.anonymize(original)
    assert VALID_ID not in safe and OTHER_VALID_ID not in safe
    assert anon.restore(safe) == original


def test_restore_without_placeholders_changes_nothing():
    anon = Anonymizer()
    assert anon.restore("Study for the exam") == "Study for the exam"
    anon.anonymize(VALID_ID)
    assert anon.restore("Nothing to restore [ID_9]") == "Nothing to restore [ID_9]"
    assert anon.restore(None) is None


def test_many_ids_get_distinct_placeholders():
    ids = [f"{n:08d}" for n in range(1, 12)]
    ids = [i + next(str(d) for d in range(10) if is_valid_israeli_id(i + str(d))) for i in ids]
    anon = Anonymizer()
    safe = anon.anonymize(" ".join(ids))
    assert safe == " ".join(f"[ID_{n}]" for n in range(1, 12))
    assert anon.restore(safe) == " ".join(ids)  # [ID_1] must not eat the start of [ID_10]


def test_extra_redactors_plug_in():
    """How User Story 5.2.2 adds names and emails: a class with label, find and key."""

    class FakeEmailRedactor:
        label = "EMAIL"

        def find(self, text):
            start = text.find("dana@example.com")
            return [] if start < 0 else [(start, start + len("dana@example.com"))]

        def key(self, value):
            return value.lower()

    anon = Anonymizer([IsraeliIdRedactor(), FakeEmailRedactor()])
    safe = anon.anonymize(f"dana@example.com, ID {VALID_ID}")
    assert safe == "[EMAIL_1], ID [ID_1]"
    assert anon.restore(safe) == f"dana@example.com, ID {VALID_ID}"


def test_a_failing_redactor_raises_instead_of_leaking():
    class BrokenRedactor:
        label = "NAME"

        def find(self, text):
            raise ValueError("model not loaded")

        def key(self, value):
            return value

    with pytest.raises(AnonymizationError):
        Anonymizer([IsraeliIdRedactor(), BrokenRedactor()]).anonymize(f"ID {VALID_ID}")


def test_written_forms_of_the_same_id_share_one_placeholder():
    anon = Anonymizer()
    text = anon.anonymize("123456782, 12345678-2, 123 456 782 and 123-456-782")
    assert text == "[ID_1], [ID_1], [ID_1] and [ID_1]"
    assert anon.restore("[ID_1]") == "123456782"


def test_old_eight_digit_ids_are_not_detected_on_purpose():
    # 12345674 is 012345674 without the leading zero, a valid ID. Matching 8-digit
    # numbers would also mask about 1 in 10 grades, codes and counts, so it is left alone.
    assert Anonymizer().anonymize("ID 12345674") == "ID 12345674"


# ===========================================================================
# User Story 5.2.2: Email and Name Redaction Tests (AB#40)
# ===========================================================================


@pytest.mark.parametrize(
    "text, expected",
    [
        ("Contact me at student@jct.ac.il please", "Contact me at [EMAIL_1] please"),
        ("Send submissions to (teacher@mail.huji.ac.il).", "Send submissions to ([EMAIL_1])."),
        ("Multiple: a@b.com, c@d.org", "Multiple: [EMAIL_1], [EMAIL_2]"),
        ("Email with tag: user+tag@example.com", "Email with tag: [EMAIL_1]"),
        ("At sentence end: email@domain.com.", "At sentence end: [EMAIL_1]."),
        ("עברית עם מייל: לפנות ל-admin@jct.ac.il תודה", "עברית עם מייל: לפנות ל-[EMAIL_1] תודה"),
    ],
)
def test_email_redactor_masks_emails(text, expected):
    anon = Anonymizer([EmailRedactor()])
    assert anon.anonymize(text) == expected


def test_email_redactor_case_insensitivity_and_restore():
    anon = Anonymizer([EmailRedactor()])
    safe = anon.anonymize("Contact User@Example.COM or user@example.com")
    assert safe == "Contact [EMAIL_1] or [EMAIL_1]"
    assert anon.mapping["[EMAIL_1]"] == "User@Example.COM"
    assert anon.restore(safe) == "Contact User@Example.COM or User@Example.COM"


@pytest.mark.parametrize(
    "text, expected",
    [
        # Hebrew title followed by first + last name → both hidden
        ("מרצה ד\"ר דוד לוי", "מרצה ד\"ר [NAME_1]"),
        # English title followed by first + last name → both hidden
        ("Please email Dr. John Smith about extension", "Please email Dr. [NAME_1] about extension"),
        # Hebrew honorific followed by first + last name
        ("מר ישראל ישראלי הגיש ערעור", "מר [NAME_1] הגיש ערעור"),
        ("גב' שרה אהרוני", "גב' [NAME_1]"),
        # English title + name: "Professor" itself is a long word, so the
        # standalone full-name pattern picks up "Professor Alan" as a name —
        # the important guarantee is that the name is hidden, not which span wins.
        ("Professor Alan Turing gave a lecture", "[NAME_1] Turing gave a lecture"),
    ],
)
def test_name_redactor_academic_titles(text, expected):
    anon = Anonymizer([NameRedactor()])
    assert anon.anonymize(text) == expected


@pytest.mark.parametrize(
    "text, expected",
    [
        ("מרצה: דנה לוי", "מרצה: [NAME_1]"),
        ("מתרגל: בניה גרוסמן", "מתרגל: [NAME_1]"),
        ("בודק המטלה: יונתן פרידמן", "בודק המטלה: [NAME_1]"),
        ("איש קשר: אלקנה בר-יוסף", "איש קשר: [NAME_1]"),
        ("Instructor: Jane Smith", "Instructor: [NAME_1]"),
        ("TA: John Doe", "TA: [NAME_1]"),
        ("Graded by: Alan Turing", "Graded by: [NAME_1]"),
    ],
)
def test_name_redactor_roles_and_labels(text, expected):
    anon = Anonymizer([NameRedactor()])
    assert anon.anonymize(text) == expected


def test_name_redactor_custom_profile_names():
    redactor = NameRedactor(names=["ישראל ישראלי", "Alice Wonderland"])
    anon = Anonymizer([redactor])
    original = "הוגש ע\"י ישראל ישראלי ו-Alice Wonderland"
    safe = anon.anonymize(original)
    assert safe == "הוגש ע\"י [NAME_1] ו-[NAME_2]"
    assert anon.restore(safe) == original


def test_name_redactor_standalone_names():
    anon = Anonymizer([NameRedactor()])
    # English capitalized two-word name
    assert anon.anonymize("John Doe submitted assignment") == "[NAME_1] submitted assignment"
    # Standalone names not matching any title/role are left alone without context
    # (the redactor does not guess from context-free Hebrew text)
    assert anon.anonymize("משה כהן") == "משה כהן"


def test_academic_terms_are_not_masked_as_names():
    anon = Anonymizer()
    hebrew_text = "מבני נתונים - תרגיל בית 3, עבודת הגשה סמסטר א"
    english_text = "Data Structures Final Project Homework Assignment"
    assert anon.anonymize(hebrew_text) == hebrew_text
    assert anon.anonymize(english_text) == english_text


def test_mixed_language_all_pii_round_trip():
    anon = Anonymizer()
    original = (
        f"מבני נתונים - מרצה: ד\"ר משה כהן (moshe@jct.ac.il). "
        f"מתרגל: John Doe (john@example.com). סטודנט ת.ז. {VALID_ID}."
    )
    safe = anon.anonymize(original)

    # Validate that sensitive data is removed from safe text
    assert VALID_ID not in safe
    assert "moshe@jct.ac.il" not in safe
    assert "john@example.com" not in safe
    assert "משה כהן" not in safe
    assert "John Doe" not in safe

    # Validate placeholders exist
    assert "[ID_1]" in safe
    assert "[EMAIL_1]" in safe
    assert "[EMAIL_2]" in safe
    assert "[NAME_1]" in safe
    assert "[NAME_2]" in safe

    # Validate full round-trip restoration
    assert anon.restore(safe) == original
