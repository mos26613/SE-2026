// Bug AB#636: the Done section can be folded away and stays folded in this browser.
import { describe, expect, it, beforeEach } from 'vitest'
import { DONE_HIDDEN_KEY, readDoneHidden, saveDoneHidden } from '../tasks/doneSection'

describe('Done section: hidden or shown (Bug AB#636)', () => {
  beforeEach(() => localStorage.clear())

  it('is shown until the student hides it', () => {
    expect(readDoneHidden()).toBe(false)
  })

  it('remembers hiding, and showing again clears the choice', () => {
    saveDoneHidden(true)
    expect(localStorage.getItem(DONE_HIDDEN_KEY)).toBe('1')
    expect(readDoneHidden()).toBe(true)
    saveDoneHidden(false)
    expect(localStorage.getItem(DONE_HIDDEN_KEY)).toBeNull()
    expect(readDoneHidden()).toBe(false)
  })
})
