# Prompt: task-filter

Used by ai_filter.py, sorts the items the extension scrapes from Moodle (US 3.3.1).

## v1 (Dec 6, 2026)

The prompt as it was in the code before prompts were versioned (US 5.1.4, AB#38), moved here unchanged.

## v2 (Dec 15, 2026)

Items are no longer marked not relevant as "duplicates of another item in the list". The backend
already keeps one item per moodle_id, so two items in the list are always two different Moodle
activities. Lecturers often give several submissions the same name, and v1 hid all but one of them
(seen in a physics course whose three submission boxes share one title). Everything else is the same as v1.
