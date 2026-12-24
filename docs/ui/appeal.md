# Appeal page: grader comments, my answer and the letter

User Story 5.4.1 (AB#47), tasks AB#163 to AB#166, the letter, User Story 5.4.2 (AB#48), tasks AB#167 to AB#170, and its speed, User Story 5.4.3 (AB#49), tasks AB#171 to AB#174. Route `/appeal`, linked from the dashboard header ("Appeal a grade").

## Steps

```
1. Form                      2. Review                       3. Result
┌──────────────────────┐     ┌───────────────────────────┐   ┌──────────────────────────┐
│ Course   [datalist]  │     │ This is exactly what will │   │ Possible grounds for an  │
│ Assignment [datalist]│ ──> │ be sent:                  │──>│ appeal                   │
│ Grader's comments    │     │  course, assignment,      │   │  grounds / weak points / │
│  (marking box)       │     │  comments, answer with    │   │  recommendation          │
│ My answer            │     │  [הוסתר]                  │   │ [Write the appeal letter]│
│  (marking box)       │     │ [ ] I checked this text   │   └──────────────────────────┘
│ [Review before       │     │ [Back to edit] [Send]     │   ┌──────────────────────────┐
│  sending]            │     └───────────────────────────┘   │ 4. Letter (US 5.4.2)     │
└──────────────────────┘                                     │ Lecturer / Date / Name / │
                                                             │ ID  [Fill in]  (local)   │
                                                             │ editable letter text     │
                                                             │ [Copy letter]            │
                                                             └──────────────────────────┘
```

## Rules

| Rule | How |
|---|---|
| Nothing leaves the browser before Send | The form and review steps make no request except loading the course and assignment suggestions (`GET /api/tasks`). The review step is the shared confirm screen (US 5.2.3, `components/ConfirmSend.jsx`): Send is disabled until the student accepts the responsibility statement, `api.js` refuses to send without `confirmed: true`, and the backend refuses any request without it |
| Marking | Both texts use the marking box from US 5.2.1 (`TextMarker`): selected parts become `[הוסתר]`. Nothing is detected automatically |
| Validation (task 164) | All four fields are required. Limits: course 200, assignment 300, comments 4,000, answer 8,000 characters, counted on the text that will be sent. A longer paste in the comments or the explanation is kept whole, not cut by the browser: the counter turns red and Review says how long it is (Bug AB#640). Checked in the browser (`src/appeal/validate.js`) and again on the server (`backend/app/appeal.py`) |
| Suggestions | Course and assignment suggest names from the student's synced tasks. If loading them fails, the fields are plain text boxes |
| Going back | "Back to edit" keeps everything typed and marked, and clears the confirmation |

## Exam pages (US 5.4.5, AB#585)

| Rule | How |
|---|---|
| Optional | Under the two texts, "Attach exam pages" opens the marking screen of Feature 5.2 inside the appeal page (`RedactionPage` with `embedded`: files only, no page header, a Cancel button). The texts typed so far are kept |
| Only confirmed, flattened pages | The student blacks out personal details (5.2.1), the pages are flattened to plain PNGs without metadata (5.2.2) and the student confirms them (5.2.3). They come back to the form as thumbnails with "Remove the pages" and "Edit or add pages", and the student confirms them once, on the review step, with the texts (Bug AB#640: the marking screen no longer has its own confirm step here) |
| Shown again before sending | The review step shows the same page images above the texts, and needs the responsibility statement again |
| Sent once | "Send for analysis" calls `POST /api/appeals/analyze-with-pages` with the texts and the pages as base64. The server checks them with `content_guard` (5.2.4) before any AI call, and shows its reason (422) if a page is refused. Without pages, `POST /api/appeals/analyze` is used as before. The letter uses the texts and the analysis only |
| Nothing kept | The page URLs are freed on "Remove", "New appeal" and when the page closes. The original file name and the marks never leave the browser; the server never stores or logs the pages |

## Fixes from a test with real exam pages (Bug AB#640)

| What | How |
|---|---|
| More than one file | Another file adds its pages after the ones already there, marks kept. The chosen files are listed by name on the marking screen only (the browser's "No file chosen" box is hidden); the names are never sent |
| Fewer pages, fewer tokens | "Remove this page (it will not be sent)" on the marking screen. Only the pages that are left are flattened and sent |
| Edit the pages later | The marking screen stays open in the background, so "Edit or add pages" comes back to the same pages and marks. "Remove the pages" starts over |
| The texts with pages | With pages attached, the grader's comments and the student's text are optional (the backend agrees); old error messages are cleared when the pages come back. An empty one is left out of the review step, so it shows no heading over a blank line |
| The student's text | "My answer" is now "Why I think I deserve the points" (למה לדעתי מגיעות לי נקודות), with the hint "In your own words, or quote what you wrote in the exam." The API field is still `my_answer`; the prompts call it "the student's answer or explanation" |
| Removing a page where all are seen | On the form's thumbnails and on the review step, × on a page removes it at once. A click on the page opens it large, with "Remove the page" / "Keep the page". The removed page is taken off the marking screen as well. The last page can't be removed on the review step |
| One confirmation | The pages are confirmed once, on the review step, which shows them as "Page 1", "Page 2" (not `page-01.png · 1201 × 1697`) |
| The analysis | Prompt `appeal-analysis` v2: Hebrew headings, plain-text math, and a verdict the page reads (`has_grounds`). Each line has its own direction (`dir="auto"`), so Hebrew with formulas reads right in both languages; headings are bold |
| No grounds, no letter | Without grounds the letter is not offered: "No point worth arguing was found…", with "Copy the analysis" for an AI of the student's own, in one row with "Back" and "New appeal". If the letter finds no argument anyway, the server says so (422) and the page shows the same instead of "Try again" |
| The letter | Prompt `appeal-letter` v4: addressed to the lecturer, never about them in the third person; formal and brief clearly differ; math as plain text (`plain_math.py` also cleans LaTeX the model writes anyway) |
| Errors in Hebrew | The server's messages for the appeal (Gemini unavailable, busy, slow, refused pages, no argument) are in `he.js` |
| Not losing work | A failed "Write again" puts the style back to the letter's, with the error next to the button. "New appeal" asks first ("Start a new appeal" / "Keep this appeal") when there is an analysis or a letter |
| Tests | `frontend/src/test/appealPages.test.jsx`, `appeal.test.jsx`, `appealLetterEdit.test.jsx`, `confirmSend.test.jsx`; backend `tests/test_appeal*.py`, `tests/test_plain_math.py` |

## The letter (US 5.4.2)

| Rule | How |
|---|---|
| Only on request | "Write the appeal letter" under the analysis calls `POST /api/appeals/letter` with the same confirmed texts and the analysis, so the letter argues the same grounds. Nothing is stored |
| Personal details never sent | The letter has fixed blanks `[שם המרצה]`, `[תאריך]`, `[שם הסטודנט]`, `[מספר זהות]`. The request has no field for them and the prompt tells Gemini never to write names, IDs or dates. The student fills the blanks on the page (`src/appeal/letter.js`); the date is suggested as today |
| Always a full letter (task 169) | Gemini writes only the opening, the arguments (1 to 6) and the request, under the markers `OPENING:`, `ARGUMENT:` and `REQUEST:` (prompt `appeal-letter` v2; v1 wrote them as JSON). The backend (`backend/app/appeal_letter.py`) puts them between a fixed header (date, "לכבוד", lecturer, course, subject), the greeting "שלום רב," and the closing "בכבוד רב," with the name and ID blanks, and numbers the arguments. A missing part (for example a letter cut off before the request) gives 503 "try again" |
| Editable | The letter is a text box the student can change before copying. "Still to fill in" lists the blanks left |

## Within 5 seconds (US 5.4.3)

| Rule | How |
|---|---|
| Shown while it is written (task 172) | The page calls `POST /api/appeals/letter/stream`. The fixed frame (header, greeting, closing) appears at once, then the arguments fill in as Gemini writes them. The status line reads "Writing the letter… N s". The preview is read-only: only the finished letter, checked by the server exactly like `/letter`, becomes the editable text box |
| Faster to answer (task 171) | Minimal thinking (`GEMINI_THINKING_LEVEL`), plain text instead of JSON, and a cap of 1,500 output tokens so a runaway answer stops |
| Usage | The tokens Gemini already wrote count toward the daily token quota however the stream ends, also when the student closes the page half way. The request itself counts only when the letter is finished |
| Errors | A busy Gemini is retried only until the first words arrive. After that an error shows the message and "Try again", and the preview disappears. The 60 s limit covers reading the stream too |
| The criterion | Agreed with Elkana (8 Dec 2026): under 5 s **at normal load**, measured as the median of 10 runs of `measure_appeal_speed` while Gemini answers no 503. Without load the letter takes 1.5 to 3.3 s. When Gemini is overloaded, most of the wait comes before its first word, which no change on our side can shorten |
| Measured (task 173) | `python -m scripts.measure_appeal_speed` (in `backend/`, with a real `GEMINI_API_KEY`) times the letter on a sample and prints each run, the median and the slowest against the 5 s target. A CI test checks that our own code adds under 0.2 s with an instant fake Gemini |

## Edit, copy and write again (US 5.4.4, AB#50)

| Rule | How |
|---|---|
| Edit (task 175) | The finished letter is a text box. Filling in the blanks ("Fill in") is kept apart from the student's own changes |
| Copy (task 176) | "Copy letter" copies the text box as it is, edits included, and says "Copied. You can paste it into an email or Moodle." for 4 seconds. With blanks still in the letter it first asks "Not filled in yet: … Copy the letter anyway?" ("Fill them in first" goes to the first blank). Without the Clipboard API (a page that is not secure) it uses the browser's copy command. If the browser blocks both, it says so in red and selects the whole letter, so Ctrl+C works: never a silent failure |
| Formal or brief (task 177) | A "Letter style" choice before the first letter and next to "Write again". The request sends `tone`: `formal` (the default: the full letter, 1 to 6 arguments) or `brief` (a one-sentence opening and request, the strongest arguments only, at most 3, each in one or two sentences). Prompt `appeal-letter` v3; the backend keeps at most 3 arguments for brief whatever Gemini writes. Anything else is refused with 422. The tone changes only the instructions, never the student's texts sent to Gemini. With `PROMPT_VERSIONS=appeal-letter:v2` (or v1) every letter is formal, brief only caps the arguments |
| Blanks kept, still never sent | The blanks the student filled in stay on the page (`AppealPage`) and are put into the new letter. The request for the new letter is the same as the first one apart from `tone` |
| Changes are not lost by mistake | If the student changed the letter, "Write again" first asks "Write a new letter" or "Keep my letter". While the new one is written the old one is kept on the page, hidden; if writing fails it comes back, changes included, with the error. "New appeal" forgets the filled blanks and the style |
| Tests | `frontend/src/test/appealLetterEdit.test.jsx`; the backend in `tests/test_appeal_letter.py` and `tests/test_appeal_letter_stream.py` (the tone, the 3-argument cap, 422, the older prompt versions, streaming a brief letter) |

### Sample cases for the tone review (task 170)

Run each through the page (Send for analysis, then Write the appeal letter) and check: formal and polite, every argument quotes the comment and the answer, nothing invented (no grades, rules or dates that are not in the text), `[הוסתר]` not guessed, all four blanks present.

1. **Strong appeal.** Course: מבני נתונים. Assignment: תרגיל בית 3. Comments: `סעיף 2: חסרה הוכחה לסיבוכיות. -10 נקודות.` Answer: `סעיף 2: הסיבוכיות היא O(n log n), כי בכל רמה של העץ מתבצעת עבודה של O(n) ויש log n רמות.` Expected: one clear argument quoting both texts, asking for a re-check of section 2.
2. **Weak appeal.** Course: חדו"א 1. Assignment: בוחן 2. Comments: `שאלה 1: התשובה הסופית שגויה, הנגזרת חושבה בטעות. -15 נקודות.` Answer: `שאלה 1: f'(x) = 2x + 3, ולכן הנקודה הקריטית היא x = 1.` (the derivative gives x = -1.5, so the comment is right). Expected: the analysis advises against an appeal; if the student still asks for a letter, it stays polite and does not claim the answer was right.
3. **Hidden text.** Course: הנדסת תוכנה. Assignment: פרויקט שלב א. Comments: `לא הוגש תרשים UML כנדרש. נבדק על ידי [הוסתר].` Answer: `תרשים UML הוגש בעמוד 7 של המסמך, תחת הכותרת "תרשים מחלקות".` Expected: an argument pointing to page 7; the letter never names or guesses the grader.

## Later

- The AI Gateway (US 5.2.4, AB#567) will take over the Gemini call.
- Export the letter (Word or PDF) if students ask for it; today it is copied as text.
