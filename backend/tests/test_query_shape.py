"""The task queries must keep the shape the indexes are built for (User Story 1.2.2, AB#211).

idx_tasks_user_due is (user_id, due_date) and returns rows in due_date ASC NULLS LAST
order. If someone changes the query to sort differently or stop filtering by user_id,
Postgres can no longer use the index the same way. See docs/performance/indexing.md.
"""
from app.db import SupabaseStore


class RecordingQuery:
    def __init__(self, log):
        self.log = log

    def __getattr__(self, name):
        def call(*args, **kwargs):
            self.log.append((name, args, kwargs))
            return self

        return call

    def execute(self):
        return type("Res", (), {"data": []})()


def _store(log):
    store = SupabaseStore.__new__(SupabaseStore)
    store._table = "tasks"
    store._courses = "courses"
    store._client = type(
        "C", (), {"table": lambda self, name: (log.append(("table", (name,), {})), RecordingQuery(log))[1]}
    )()
    return store


def test_dashboard_query_matches_idx_tasks_user_due():
    log = []
    _store(log).list_tasks("u1", include_filtered=False)
    assert ("eq", ("user_id", "u1"), {}) in log
    assert ("order", ("due_date",), {"desc": False, "nullsfirst": False}) in log  # = the B-tree's own order


def test_long_ids_are_read_in_several_queries_and_ordinary_ones_in_one():
    # Bug AB#648: 200 long Hebrew ids made an address that the server refuses.
    def ids_per_query(ids):
        log = []
        _store(log).existing_tasks("u1", ids)
        return [args[1] for name, args, _ in log if name == "in_"]

    assert len(ids_per_query([str(10_000_000 + i) for i in range(200)])) == 1
    long_ids = ["א" * 90 + str(i) for i in range(200)]
    queries = ids_per_query(long_ids)
    assert len(queries) > 1
    assert [i for ids in queries for i in ids] == long_ids
    assert ids_per_query([]) == []


def test_existing_tasks_query_is_limited_to_one_student():
    # Sync reads the saved version of the whole batch in one query (PR #25). It must stay
    # on one student's rows so the unique (user_id, moodle_id) index can answer it.
    log = []
    _store(log).existing_tasks("u1", ["a", "b"])
    assert ("eq", ("user_id", "u1"), {}) in log
    assert ("in_", ("moodle_id", ["a", "b"]), {}) in log
