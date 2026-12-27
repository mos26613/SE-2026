// Appeal input rules (User Story 5.4.1, AB#47, task 164). The backend checks the same limits
// (backend/app/appeal.py); keep them in step.
import { t } from '../i18n'

export const LIMITS = {
  course: 200,
  assignment: 300,
  graderComments: 4000,
  myAnswer: 8000,
}

const NAMES = {
  course: 'the course',
  assignment: 'the assignment',
  graderComments: "the grader's comments",
  myAnswer: 'your explanation',
}

/** Not required when the exam pages are attached: they hold the comments and the answer (Bug AB#640). */
const ON_THE_PAGES = ['graderComments', 'myAnswer']

/**
 * Checks what will actually be sent (`fields` after marking: hidden parts already replaced with
 * [הוסתר]). Returns { field: message } for every problem; an empty object means it's valid.
 * With `hasPages`, the grader's comments and the answer may be empty (the backend agrees).
 */
export function validateAppeal(fields, { hasPages = false } = {}) {
  const errors = {}
  for (const [key, limit] of Object.entries(LIMITS)) {
    const value = (fields[key] ?? '').trim()
    if (!value && hasPages && ON_THE_PAGES.includes(key)) continue
    if (!value) {
      errors[key] = t('Please fill in {field}.', { field: t(NAMES[key]) })
    } else if (value.length > limit) {
      errors[key] = t('{Field} is too long: {n} characters, the limit is {max}.', {
        Field: capitalize(t(NAMES[key])), n: value.length.toLocaleString('en'), max: limit.toLocaleString('en'),
      })
    }
  }
  return errors
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1)
}
