// The student's own reminders and events (User Story 5.3.3, AB#45) on the semester calendar.
// They are turned into calendar items shaped like tasks, so the grid places them by Israel day and
// time with the deadlines; `personal` marks them ('reminder' or 'event').

/** GET /api/reminders' answer as calendar items. Anything that is not a reminder or event is ignored. */
export function personalItems(data) {
  if (!Array.isArray(data)) return []
  return data
    .filter((r) => r && (r.kind === 'reminder' || r.kind === 'event') && typeof r.title === 'string' && r.starts_at)
    .map((r) => ({
      moodle_id: `personal-${r.id}`,
      reminder_id: r.id,
      personal: r.kind,
      title: r.title,
      due_date: r.starts_at,
      ends_at: r.ends_at ?? null,
      status: 'open',
    }))
}
