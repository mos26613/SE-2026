// User Story 5.2.1 (AB#552), task AB#556: the pure rules behind the marks.
import { afterEach, describe, expect, it } from 'vitest'
import { loadLanguage, setLanguage } from '../i18n'
import { addRange, hiddenText, isUsableRect, rectFromPoints, redactText, removeRange, splitText } from '../redaction/marks'

describe('rectFromPoints', () => {
  it('works in any drag direction', () => {
    const r = rectFromPoints({ x: 0.6, y: 0.5 }, { x: 0.2, y: 0.1 })
    expect(r.x).toBeCloseTo(0.2)
    expect(r.y).toBeCloseTo(0.1)
    expect(r.w).toBeCloseTo(0.4)
    expect(r.h).toBeCloseTo(0.4)
  })

  it('keeps marks inside the page', () => {
    const r = rectFromPoints({ x: -0.3, y: 0.9 }, { x: 0.5, y: 1.4 })
    expect(r.x).toBe(0)
    expect(r.y).toBeCloseTo(0.9)
    expect(r.w).toBe(0.5)
    expect(r.h).toBeCloseTo(0.1)
  })

  it('treats a click without a drag as no mark', () => {
    expect(isUsableRect(rectFromPoints({ x: 0.5, y: 0.5 }, { x: 0.502, y: 0.5 }))).toBe(false)
    expect(isUsableRect(rectFromPoints({ x: 0.1, y: 0.1 }, { x: 0.3, y: 0.2 }))).toBe(true)
  })
})

describe('text ranges', () => {
  it('merges overlapping and touching ranges', () => {
    let r = addRange([], 10, 15)
    r = addRange(r, 2, 4)
    r = addRange(r, 12, 20)
    r = addRange(r, 4, 6)
    expect(r).toEqual([{ start: 2, end: 6 }, { start: 10, end: 20 }])
  })

  it('ignores an empty selection', () => {
    expect(addRange([], 5, 5)).toEqual([])
  })

  it('removes one range', () => {
    expect(removeRange([{ start: 0, end: 1 }, { start: 3, end: 4 }], 0)).toEqual([{ start: 3, end: 4 }])
  })

  it('replaces each marked part with the fixed word, whatever its length', () => {
    const text = 'Dana Cohen 123456782 wrote: the proof is correct.'
    const out = redactText(text, [{ start: 0, end: 10 }, { start: 11, end: 20 }])
    expect(out).toBe('[hidden] [hidden] wrote: the proof is correct.')
    expect(out).not.toContain('Dana')
    expect(out).not.toContain('123456782')
  })

  it('works on Hebrew text', () => {
    const text = 'שלום, אני דנה כהן'
    const start = text.indexOf('דנה')
    expect(redactText(text, [{ start, end: text.length }])).toBe('שלום, אני [hidden]')
  })

  describe('in Hebrew (Bug AB#626)', () => {
    afterEach(() => setLanguage('en', { remember: false }))

    it('writes the fixed word in the app\'s language', async () => {
      expect(hiddenText()).toBe('[hidden]')
      await loadLanguage('he')
      setLanguage('he', { remember: false })
      expect(hiddenText()).toBe('[הוסתר]')
      const text = 'שלום, אני דנה כהן'
      expect(redactText(text, [{ start: text.indexOf('דנה'), end: text.length }])).toBe('שלום, אני [הוסתר]')
    })
  })

  it('splits text into plain and hidden parts in order', () => {
    expect(splitText('abcdef', [{ start: 2, end: 4 }])).toEqual([
      { text: 'ab', hidden: false },
      { text: 'cd', hidden: true, index: 0 },
      { text: 'ef', hidden: false },
    ])
  })
})
