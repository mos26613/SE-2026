// The blanks in the appeal letter (US 5.4.2, AB#48). The server writes them as fixed text and
// never sees the real values: the student fills them in here, in the browser.

export const BLANK_LABELS = {
  '[שם המרצה]': "Lecturer's name",
  '[תאריך]': 'Date',
  '[שם הסטודנט]': 'Your name',
  '[מספר זהות]': 'Your ID number',
}

/** Replaces every blank that has a value. Empty values leave the blank as it is. */
export function fillBlanks(text, values) {
  let filled = text
  for (const [blank, value] of Object.entries(values)) {
    const trimmed = (value ?? '').trim()
    if (trimmed) filled = filled.split(blank).join(trimmed)
  }
  return filled
}

/** The blanks still in the text, in the order given. */
export function remainingBlanks(text, blanks) {
  return blanks.filter((blank) => text.includes(blank))
}

/** Today in the usual Israeli form, e.g. 2.12.2026. */
export function todayForLetter(now = new Date()) {
  return `${now.getDate()}.${now.getMonth() + 1}.${now.getFullYear()}`
}
