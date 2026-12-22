// Show or hide the Done section (Bug AB#636). Finished tasks still move to Done at the bottom, but
// the student can fold the section away so a long list of finished work doesn't stay on screen.
// The heading and its count stay; the choice is kept in this browser.
export const DONE_HIDDEN_KEY = 'taskhub.doneHidden'

/** True when the student hid the Done section in this browser. */
export function readDoneHidden() {
  try {
    return localStorage.getItem(DONE_HIDDEN_KEY) === '1'
  } catch {
    return false // storage blocked: show it
  }
}

/** Remembers the choice; a blocked storage just forgets it. */
export function saveDoneHidden(hidden) {
  try {
    if (hidden) localStorage.setItem(DONE_HIDDEN_KEY, '1')
    else localStorage.removeItem(DONE_HIDDEN_KEY)
  } catch {
    // ignore
  }
}
