// User Story 5.3.2 (AB#44): assistant replies are shown formatted, with math as real formulas.
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import AssistantText from '../components/AssistantText'

function show(text) {
  return render(<AssistantText text={text} />).container
}

describe('AssistantText', () => {
  it('shows bold and lists instead of raw * symbols', () => {
    const box = show('Due this week:\n\n* **Homework 3** (Algorithms), Thursday\n* **Midterm exam** (Calculus 1), today')
    expect(box.textContent).not.toContain('*')
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    expect(screen.getByText('Homework 3').tagName).toBe('STRONG')
  })

  it('draws inline and block math with KaTeX instead of raw $ signs', () => {
    const box = show('The derivative of $x^2$ is:\n\n$$\n\\frac{d}{dx}x^2 = 2x\n$$')
    expect(box.querySelectorAll('.katex').length).toBe(2)
    expect(box.querySelector('.katex-display')).not.toBeNull()
    expect(box.textContent).not.toContain('$')
  })

  it('shows broken LaTeX as text instead of crashing', () => {
    const box = show('Broken: $\\frac{1}{$')
    expect(box.textContent).toContain('Broken')
  })

  it('keeps Hebrew text and tables', () => {
    show('| מטלה | מועד |\n|---|---|\n| תרגיל 3 | יום ה׳ |')
    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(screen.getByText('תרגיל 3')).toBeInTheDocument()
  })

  it('never renders HTML from the reply, and links open in a new tab', () => {
    const box = show('<img src=x onerror="alert(1)"> <script>alert(2)</script> [Moodle](https://moodle.jct.ac.il/mod/assign/view.php?id=1)')
    expect(box.querySelector('img')).toBeNull()
    expect(box.querySelector('script')).toBeNull()
    const link = screen.getByRole('link', { name: 'Moodle' })
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })
})
