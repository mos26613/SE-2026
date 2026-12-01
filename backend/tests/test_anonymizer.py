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


# ---------------------------------------------------------------------------
# User Story 5.2.2: Email addresses and personal names
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "text, expected",
    [
        ("Contact dana@example.com.", "Contact [EMAIL_1]."),
        ("Email: dana.levi+hw1@mail.tau.ac.il, please", "Email: [EMAIL_1], please"),
        ("(student_1@post.bgu.ac.il)", "([EMAIL_1])"),
        ("mailto:avi-cohen@cs.huji.ac.il", "mailto:[EMAIL_1]"),
        ("Send to a@b.co and c@d.org", "Send to [EMAIL_1] and [EMAIL_2]"),
    ],
)
def test_emails_are_replaced(text, expected):
    assert Anonymizer().anonymize(text) == expected


@pytest.mark.parametrize(
    "text",
    [
        "Ping @dana in chat",
        "Use user@localhost for local dev",
        "Missing TLD foo@bar",
        "Price is $100 @ 5pm",
    ],
)
def test_non_emails_are_left_alone(text):
    assert Anonymizer([EmailRedactor()]).anonymize(text) == text


def test_same_email_case_variants_share_one_placeholder():
    anon = Anonymizer()
    assert anon.anonymize("Dana.Levi@TAU.ac.il and dana.levi@tau.ac.il") == "[EMAIL_1] and [EMAIL_1]"
    assert anon.restore("[EMAIL_1]") == "Dana.Levi@TAU.ac.il"


@pytest.mark.parametrize(
    "text, expected",
    [
        ("Dr. David Cohen reviewed it.", "Dr. [NAME_1] reviewed it."),
        ("Prof. Sarah Levi", "Prof. [NAME_1]"),
        ("Student: Xylia Montgomery", "Student: [NAME_1]"),
        ("Grader: Yossi Ben-Ari", "Grader: [NAME_1]"),
        ("Dear Dana,\nPlease check.", "Dear [NAME_1],\nPlease check."),
        ("Regards,\nNoa Shapira", "Regards,\n[NAME_1]"),
        ("Appeal by Dana Cohen regarding HW3", "Appeal by [NAME_1] regarding HW3"),
        ("Submitted by Yossi Ben Ari", "Submitted by [NAME_1]"),
        ('ד"ר דוד כהן בדק את המבחן', 'ד"ר [NAME_1] בדק את המבחן'),
        ("פרופ' שרה לוי", "פרופ' [NAME_1]"),
        ("שם: דנה כהן", "שם: [NAME_1]"),
        ("בודקת: נועה שפירא", "בודקת: [NAME_1]"),
        ("שלום יעל,", "שלום [NAME_1],"),
        ("בברכה,\nיוסי בן ארי", "בברכה,\n[NAME_1]"),
        ("דנה כהן הגישה ערעור על הציון", "[NAME_1] הגישה ערעור על הציון"),
    ],
)
def test_names_are_replaced(text, expected):
    assert Anonymizer().anonymize(text) == expected


@pytest.mark.parametrize(
    "text",
    [
        "Course 20417 - Software Engineering",
        "Exam in Linear Algebra on Sunday",
        "Submit Homework 3 before Friday",
        "הגשת מטלה 3 בקורס מבני נתונים",
        "ערעור על ציון במבחן מועד א",
        "דנה שלחה את המטלה בזמן",
    ],
)
def test_non_names_are_left_alone(text):
    assert Anonymizer([NameRedactor()]).anonymize(text) == text


def test_same_name_variants_share_one_placeholder():
    anon = Anonymizer()
    assert anon.anonymize("Dana Cohen and Dana  Cohen") == "[NAME_1] and [NAME_1]"
    assert anon.restore("[NAME_1]") == "Dana Cohen"


def test_combined_pii_anonymize_and_restore_round_trip():
    anon = Anonymizer()
    original = (
        f"Student: Dana Levi (ID {VALID_ID}), email dana.levi@mail.tau.ac.il.\n"
        f'הבודק ד"ר דוד כהן (david.cohen@tau.ac.il) כתב הערה.'
    )
    safe = anon.anonymize(original)
    assert VALID_ID not in safe
    assert "Dana Levi" not in safe
    assert "dana.levi@mail.tau.ac.il" not in safe
    assert "דוד כהן" not in safe
    assert "david.cohen@tau.ac.il" not in safe
    assert "[ID_1]" in safe
    assert "[EMAIL_1]" in safe and "[EMAIL_2]" in safe
    assert "[NAME_1]" in safe and "[NAME_2]" in safe
    assert anon.restore(safe) == original
