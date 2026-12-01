// Appeal input rules (User Story 5.4.1, AB#47, task 164). The backend checks the same limits
// (backend/app/appeal.py); keep them in step.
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
  myAnswer: 'your answer',
}

/**
 * Checks what will actually be sent (`fields` after marking: hidden parts already replaced with
 * [הוסתר]). Returns { field: message } for every problem; an empty object means it's valid.
 */
export function validateAppeal(fields) {
  const errors = {}
  for (const [key, limit] of Object.entries(LIMITS)) {
    const value = (fields[key] ?? '').trim()
    if (!value) {
      errors[key] = `Please fill in ${NAMES[key]}.`
    } else if (value.length > limit) {
      errors[key] = `${capitalize(NAMES[key])} is too long: ${value.length.toLocaleString('en')} characters, the limit is ${limit.toLocaleString('en')}.`
    }
  }
  return errors
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1)
}
