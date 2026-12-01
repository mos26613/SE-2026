# Appeal page: grader comments and my answer

User Story 5.4.1 (AB#47), tasks AB#163 to AB#166. Route `/appeal`, linked from the dashboard header ("Appeal a grade").

## Steps

```
1. Form                      2. Review                       3. Result
┌──────────────────────┐     ┌───────────────────────────┐   ┌──────────────────────────┐
│ Course   [datalist]  │     │ This is exactly what will │   │ Possible grounds for an  │
│ Assignment [datalist]│ ──> │ be sent:                  │──>│ appeal                   │
│ Grader's comments    │     │  course, assignment,      │   │  grounds / weak points / │
│  (marking box)       │     │  comments, answer with    │   │  recommendation          │
│ My answer            │     │  [הוסתר]                  │   │ [Back]   [New appeal]    │
│  (marking box)       │     │ [ ] I checked this text   │   └──────────────────────────┘
│ [Review before       │     │ [Back to edit] [Send]     │
│  sending]            │     └───────────────────────────┘
└──────────────────────┘
```

## Rules

| Rule | How |
|---|---|
| Nothing leaves the browser before Send | The form and review steps make no request except loading the course and assignment suggestions (`GET /api/tasks`). Send is disabled until the box is ticked, and the backend refuses any request without `"confirmed": true` |
| Marking | Both texts use the marking box from US 5.2.1 (`TextMarker`): selected parts become `[הוסתר]`. Nothing is detected automatically |
| Validation (task 164) | All four fields are required. Limits: course 200, assignment 300, comments 4,000, answer 8,000 characters, counted on the text that will be sent. Checked in the browser (`src/appeal/validate.js`) and again on the server (`backend/app/appeal.py`) |
| Suggestions | Course and assignment suggest names from the student's synced tasks. If loading them fails, the fields are plain text boxes |
| Going back | "Back to edit" keeps everything typed and clears the confirmation |

## Later

- The shared confirm screen (US 5.2.3, AB#562) can replace the review step.
- The AI Gateway (US 5.2.4, AB#567) will take over the Gemini call.
- The appeal letter is US 5.4.2 (AB#48).
