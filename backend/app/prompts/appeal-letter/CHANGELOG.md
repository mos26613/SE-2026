# Prompt: appeal-letter

Used by appeal_letter.py, the formal appeal letter (US 5.4.2).

## v1 (Dec 6, 2026)

The prompt as it was in the code before prompts were versioned (US 5.1.4, AB#38), moved here unchanged. Placeholders: `{{hidden_text}}`, `{{blank_lecturer}}` and `{{max_arguments}}` (from appeal_letter.py).

## v2 (Dec 8, 2026)

US 5.4.3 (AB#49), the letter in under 5 seconds. The model writes plain text with the markers
`OPENING:`, `ARGUMENT:` (one per argument) and `REQUEST:` instead of JSON, so the letter can be
streamed to the student as it is written (`POST /api/appeals/letter/stream`). The content rules are
the same as v1. `appeal_letter.parse_sections()` reads the markers and checks the same things as before
(an opening, 1 to 6 arguments, a request).

## v3 (Dec 9, 2026)

US 5.4.4 (AB#177), writing the letter again in another tone. A `Length:` section with the
`{{tone}}` placeholder: `formal` (the default, the letter as in v2) or `brief` (one-sentence opening
and request, the strongest arguments only, each in one or two sentences). `{{max_arguments}}` is 6
for formal and 3 for brief, and `appeal_letter.parse_sections()` keeps at most that many. The format
and the other rules are the same as v2.
