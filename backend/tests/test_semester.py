"""User Story 4.3.4 (AB#30): the student's semester dates (tasks AB#87, AB#90)."""
from datetime import date

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app import main, semester
from app.auth import CurrentUser, get_current_user
from app.config import Settings, get_settings
from app.routers import semester as semester_router
from app.semester import MemorySemesterStore, SemesterDates

ALICE = "11111111-1111-1111-1111-111111111111"
BOB = "22222222-2222-2222-2222-222222222222"
WINTER = {"start_date": "2026-10-25", "end_date": "2027-01-29"}


# --- The rules (task 90) ----------------------------------------------------------------------

def test_a_normal_semester_is_accepted():
    dates = SemesterDates(**WINTER)
    assert dates.start_date == date(2026, 10, 25)
    assert dates.end_date == date(2027, 1, 29)


def test_a_one_day_semester_is_accepted():
    assert SemesterDates(start_date="2026-12-08", end_date="2026-12-08").end_date == date(2026, 12, 8)


def test_the_end_cannot_be_before_the_start():
    with pytest.raises(ValidationError, match=semester.END_BEFORE_START):
        SemesterDates(start_date="2027-01-29", end_date="2026-10-25")


def test_a_semester_of_a_year_is_accepted_but_not_longer():
    SemesterDates(start_date="2026-01-01", end_date="2027-01-02")  # 366 days
    with pytest.raises(ValidationError, match="at most 366 days"):
        SemesterDates(start_date="2026-10-25", end_date="2027-10-27")


def test_a_wrong_year_is_caught():
    with pytest.raises(ValidationError, match="between 2000 and 2100"):
        SemesterDates(start_date="0026-10-25", end_date="2027-01-29")


@pytest.mark.parametrize("bad", ["", "25/10/2026", "2026-02-30", "tomorrow", None])
def test_a_date_that_is_not_a_date_is_refused(bad):
    with pytest.raises(ValidationError):
        SemesterDates(start_date=bad, end_date="2027-01-29")


def test_a_missing_date_is_refused():
    with pytest.raises(ValidationError):
        SemesterDates(start_date="2026-10-25")


# --- The API ----------------------------------------------------------------------------------

@pytest.fixture
def api():
    state = {"user": ALICE, "store": MemorySemesterStore()}
    main.app.dependency_overrides[get_settings] = lambda: Settings(_env_file=None, supabase_url="")
    main.app.dependency_overrides[get_current_user] = lambda: CurrentUser(id=state["user"], access_token="t")
    main.app.dependency_overrides[semester_router.get_semester_store] = lambda: state["store"]
    state["client"] = TestClient(main.app)
    yield state
    main.app.dependency_overrides.clear()


def test_nothing_is_saved_at_first(api):
    response = api["client"].get("/api/semester")
    assert response.status_code == 200
    assert response.json() is None


def test_saved_dates_come_back(api):
    assert api["client"].put("/api/semester", json=WINTER).json() == WINTER
    assert api["client"].get("/api/semester").json() == WINTER


def test_saving_again_replaces_the_dates(api):
    api["client"].put("/api/semester", json=WINTER)
    spring = {"start_date": "2027-03-14", "end_date": "2027-06-25"}
    api["client"].put("/api/semester", json=spring)
    assert api["client"].get("/api/semester").json() == spring


def test_invalid_dates_are_refused_with_the_reason_and_nothing_is_saved(api):
    response = api["client"].put("/api/semester", json={"start_date": "2027-01-29", "end_date": "2026-10-25"})
    assert response.status_code == 422
    assert semester.END_BEFORE_START in response.text
    assert api["client"].get("/api/semester").json() is None


def test_the_dates_can_be_cleared(api):
    api["client"].put("/api/semester", json=WINTER)
    assert api["client"].delete("/api/semester").status_code == 204
    assert api["client"].get("/api/semester").json() is None


def test_each_student_has_their_own_dates(api):
    api["client"].put("/api/semester", json=WINTER)
    api["user"] = BOB
    assert api["client"].get("/api/semester").json() is None


def test_a_database_failure_is_a_502_not_a_crash(api):
    class Broken(MemorySemesterStore):
        def get(self, user_id):
            raise RuntimeError("database down")

        def save(self, user_id, dates):
            raise RuntimeError("database down")

    api["store"] = Broken()
    assert api["client"].get("/api/semester").status_code == 502
    assert api["client"].put("/api/semester", json=WINTER).json() == {"detail": semester_router.DATABASE_FAILED_MESSAGE}


def test_a_login_is_needed(api):
    main.app.dependency_overrides.pop(get_current_user)
    main.app.dependency_overrides[get_settings] = lambda: Settings(
        _env_file=None, supabase_url="https://example.supabase.co", supabase_key="anon"
    )
    assert api["client"].get("/api/semester").status_code == 401
    assert api["client"].put("/api/semester", json=WINTER).status_code == 401
