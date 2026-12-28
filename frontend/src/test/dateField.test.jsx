// Bug AB#659: in Hebrew the Custom range's dates are typed and shown as dd/mm/yyyy.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DateField, { fromDayFirst, toDayFirst } from '../components/DateField'
import DeadlineFilter from '../components/DeadlineFilter'
import { loadLanguage, setLanguage } from '../i18n'

describe('dd/mm/yyyy ⇄ yyyy-mm-dd', () => {
  it('shows a date day first', () => {
    expect(toDayFirst('2026-12-24')).toBe('24/12/2026')
    expect(toDayFirst('')).toBe('')
  })

  it('reads /, . or - and one-digit days and months', () => {
    expect(fromDayFirst('24/12/2026')).toBe('2026-12-24')
    expect(fromDayFirst('1.2.2027')).toBe('2027-02-01')
    expect(fromDayFirst(' 05-01-2027 ')).toBe('2027-01-05')
  })

  it('refuses half-typed and impossible dates', () => {
    for (const text of ['24/12', '24/12/26', '31/02/2027', '00/01/2027', '12/13/2026', 'abc']) {
      expect(fromDayFirst(text)).toBeNull()
    }
  })
})

describe('DateField', () => {
  it('sends yyyy-mm-dd once the date is complete, and goes back to the last good date on blur', () => {
    const onChange = vi.fn()
    render(<label>From<DateField value="" onChange={onChange} /></label>)
    const box = screen.getByLabelText('From')
    expect(box).toHaveAttribute('placeholder', 'dd/mm/yyyy')
    fireEvent.change(box, { target: { value: '24/12/20' } })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.change(box, { target: { value: '24/12/2026' } })
    expect(onChange).toHaveBeenLastCalledWith('2026-12-24')
    fireEvent.change(box, { target: { value: '24/1' } })
    fireEvent.blur(box)
    expect(box).toHaveValue('') // the parent never took the date, so the value is still ''
  })

  it('clearing the box clears the date', () => {
    const onChange = vi.fn()
    render(<label>To<DateField value="2026-12-24" onChange={onChange} /></label>)
    const box = screen.getByLabelText('To')
    expect(box).toHaveValue('24/12/2026')
    fireEvent.change(box, { target: { value: '' } })
    expect(onChange).toHaveBeenLastCalledWith('')
  })

  it('the calendar button opens the browser date picker', () => {
    const showPicker = vi.fn()
    HTMLInputElement.prototype.showPicker = showPicker
    render(<DateField value="" onChange={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Choose a date' }))
    expect(showPicker).toHaveBeenCalledTimes(1)
    delete HTMLInputElement.prototype.showPicker
  })
})

describe('DeadlineFilter in each language', () => {
  afterEach(() => setLanguage('en', { remember: false }))

  it('English keeps the browser date boxes', () => {
    render(<DeadlineFilter filter={{ range: 'custom', from: '2026-12-24', to: '' }} onChange={vi.fn()} />)
    expect(screen.getByLabelText('From', { exact: true })).toHaveAttribute('type', 'date')
  })

  it('Hebrew shows dd/mm/yyyy', async () => {
    await loadLanguage('he')
    setLanguage('he', { remember: false })
    render(<DeadlineFilter filter={{ range: 'custom', from: '2026-12-24', to: '' }} onChange={vi.fn()} />)
    const from = screen.getByLabelText('מתאריך', { exact: true })
    expect(from).toHaveAttribute('type', 'text')
    expect(from).toHaveValue('24/12/2026')
  })
})

describe('the hidden picker input (review of PR 166)', () => {
  it('keeps its 1px size even inside the filter bar, so a phone page does not scroll sideways', () => {
    render(<DateField value="" onChange={vi.fn()} />)
    const hidden = document.querySelector('input[type="date"]')
    expect(hidden).toHaveClass('visually-hidden')
    expect(hidden.style.width).toBe('1px')
  })
})
