// User Story 4.3.1 (AB#27, task AB#77): the searched words, and marking them in the results.
import { render } from '@testing-library/react'
import { createElement, Fragment } from 'react'
import { describe, expect, it } from 'vitest'
import { containsMatch, highlight, searchWords, snippet } from '../tasks/highlight'

// Renders what highlight() returns and gives back the HTML, to see exactly what is on the page.
function html(text, query) {
  const { container } = render(createElement(Fragment, null, highlight(text, query)))
  return container.innerHTML
}

describe('searchWords (same rules as the backend search_terms)', () => {
  it.each([
    ['', []],
    ['   ', []],
    [null, []],
    ['Homework', ['homework']],
    ['  homework   3 ', ['homework', '3']],
    ['HOMEWORK homework', ['homework']],
    ['מבני נתונים', ['מבני', 'נתונים']],
    ['בְּחִינָה', ['בחינה']],
    ['Ｈｏｍｅｗｏｒｋ', ['homework']],
    ['hw_3', ['hw', '3']],
    ['50%', ['50']],
    ["'; drop table tasks; --", ['drop', 'table', 'tasks']],
    ['a & b | !c :* (d)', ['a', 'b', 'c', 'd']],
    ['\\ % _ \' " ; *', []],
  ])('%j -> %j', (query, expected) => {
    expect(searchWords(query)).toEqual(expected)
  })

  it('uses at most eight words', () => {
    expect(searchWords('a b c d e f g h i j')).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
  })
})

describe('highlight', () => {
  it('marks every searched word, keeping the original case', () => {
    expect(html('Homework 3 for Algorithms', 'home algo')).toBe(
      '<mark>Home</mark>work 3 for <mark>Algo</mark>rithms',
    )
  })

  it('marks every place a word appears', () => {
    expect(html('test, retest, TEST', 'test')).toBe('<mark>test</mark>, re<mark>test</mark>, <mark>TEST</mark>')
  })

  it('marks a word inside a Hebrew word (the ה prefix)', () => {
    expect(html('הבחינה בסוף הסמסטר', 'בחינה')).toBe('ה<mark>בחינה</mark> בסוף הסמסטר')
  })

  it('prefers the longer word when two searched words overlap', () => {
    expect(html('Homework', 'home homework')).toBe('<mark>Homework</mark>')
  })

  it('returns the text unchanged when nothing matches or nothing is searched', () => {
    expect(highlight('Lab report', 'exam')).toBe('Lab report')
    expect(highlight('Lab report', '')).toBe('Lab report')
    expect(highlight('Lab report', '%%')).toBe('Lab report')
    expect(highlight(null, 'exam')).toBe(null)
    expect(highlight('', 'exam')).toBe('')
  })

  it('treats regular-expression characters in the search as plain text', () => {
    expect(() => highlight('a (b) [c]', '(b) [c] .* \\')).not.toThrow()
    expect(html('price 1.5 or 125', '1.5')).toBe('price <mark>1</mark>.<mark>5</mark> or <mark>1</mark>2<mark>5</mark>')
  })

  it('never turns task text into HTML (no dangerouslySetInnerHTML)', () => {
    const out = html('<img src=x onerror="alert(1)"> exam', 'exam')
    expect(out).toBe('&lt;img src=x onerror="alert(1)"&gt; <mark>exam</mark>')
    expect(out).not.toContain('<img')
  })
})

describe('containsMatch and snippet', () => {
  it('says whether a text contains a searched word', () => {
    expect(containsMatch('Dynamic programming', 'program')).toBe(true)
    expect(containsMatch('Dynamic programming', 'graph')).toBe(false)
    expect(containsMatch(null, 'graph')).toBe(false)
    expect(containsMatch('anything', '')).toBe(false)
  })

  it('cuts a long text around the first match, with … where it was cut', () => {
    const text = `${'x'.repeat(100)} graphs ${'y'.repeat(100)}`
    const piece = snippet(text, 'graphs', 10)
    expect(piece).toBe(`…${'x'.repeat(9)} graphs ${'y'.repeat(9)}…`)
  })

  it('keeps a short text whole, and gives null when the word is not there', () => {
    expect(snippet('Graphs and trees', 'trees')).toBe('Graphs and trees')
    expect(snippet('Graphs and trees', 'heaps')).toBe(null)
  })
})
