# Prompt: appeal-analysis

Used by appeal.py, grounds for an appeal (US 5.4.1).

## v1 (Dec 6, 2026)

The prompt as it was in the code before prompts were versioned (US 5.1.4, AB#38), moved here unchanged. Placeholders: `{{hidden_text}}` (the [הוסתר] marker).

## v2 (Dec 22, 2026)

Bug AB#640, found in a test with real exam pages:
- The headings are written in the language of the grader's comments ("עילות אפשריות לערעור:",
  "נקודות חלשות:", "המלצה:"). v1 gave them in English, and the model copied them into Hebrew answers.
- A last line `VERDICT: APPEAL` or `VERDICT: NO_APPEAL`. `appeal.read_verdict()` takes it off and
  returns `has_grounds`; the dashboard offers the letter only when there are grounds. With no
  grounds, the v3 letter had no arguments and failed with "try again", and trying again made one up.
- Plain-text math instead of LaTeX (`$f''(x)…$`, `\lim_{x\to 1}`), which a student can't send on.
  `plain_math.py` also cleans what the model writes anyway.
- Written about the answer and the comments, not about "the student" or "you" (v1 mixed both).
- The comments or the answer may be missing when the exam pages are attached.
- The student's text is now "the answer or explanation": the field is called "Why I think I deserve
  the points" (למה לדעתי מגיעות לי נקודות) and may hold what was written in the exam, why it
  deserves the points, or both.
