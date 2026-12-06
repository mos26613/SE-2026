"""Free-text task search (User Story 4.3.1, AB#27): GET /api/tasks/search?q=...

The student types any text: a word of the title, part of a word, a course name, in Hebrew or in
English. A task is found when EVERY word of the search appears in its title, its description or its
course name, also in the middle of a word ("בחינה" finds "הבחינה", "alg" finds "Algorithms").
The best matches come first: tasks with every word in the title, then the sooner deadline.

The text never reaches SQL as text. search_terms() keeps only letters and digits, so quotes,
%, _, backslashes and the operators of a full-text query (& | ! : * ( )) are all dropped here.
The database function (supabase/migrations/20261206120000_task_search.sql) receives a list of
clean words as a parameter, and cleans them again for anyone who calls it directly.

The same rules run in two places:
- MemoryStore (dev mode and tests) uses matches() and title_rank() below;
- SupabaseStore calls search_tasks() in Postgres, which also ranks with full-text search (ts_rank).
"""
from __future__ import annotations

import re
import unicodedata
from typing import Iterable

# The longest search text accepted (a longer one is answered with 422).
MAX_QUERY_CHARS = 100
# Words used from one search; more are ignored.
MAX_TERMS = 8
# Results returned for one search.
MAX_RESULTS = 50

# A run of letters or digits, in any language. "_" is a word character for re, but not for us.
_WORD = re.compile(r"[^\W_]+")


def _without_marks(text: str) -> str:
    # Niqqud and cantillation marks are combining characters (category Mn): "בְּחִינָה" -> "בחינה".
    return "".join(ch for ch in text if unicodedata.category(ch) != "Mn")


def search_terms(query: str | None) -> list[str]:
    """The words to search for: lower case, letters and digits only, no niqqud, no repeats, at most 8.

    An empty list means there is nothing to search for (an empty text, or only punctuation).
    """
    # NFKC turns full-width and presentation forms into the usual letters (for example the Hebrew
    # presentation form "בּ" into "ב" plus a mark, which _without_marks then removes).
    text = _without_marks(unicodedata.normalize("NFKC", query or "")).lower()
    terms: list[str] = []
    for word in _WORD.findall(text):
        if word not in terms:
            terms.append(word)
        if len(terms) == MAX_TERMS:
            break
    return terms


def _searchable(*parts: str | None) -> str:
    # Like ILIKE in the database: case-insensitive, the stored text as it is.
    return " ".join(p or "" for p in parts).lower()


def matches(terms: Iterable[str], title: str | None, description: str | None, course_name: str | None) -> bool:
    """True when every word is somewhere in the title, the description or the course name."""
    text = _searchable(title, description, course_name)
    return all(term in text for term in terms)


def title_rank(terms: Iterable[str], title: str | None) -> int:
    """1 when every word is in the title, else 0. Sorts the best matches first."""
    text = _searchable(title)
    return 1 if all(term in text for term in terms) else 0
