import { useEffect, useRef, useState } from 'react'
import Icon from './Icon'
import { useT } from '../i18n'

/**
 * A date box that reads and writes dd/mm/yyyy (Bug AB#659), for the Hebrew app.
 *
 * The browser draws <input type="date"> in the format of its own language (mm/dd/yyyy in an English
 * Chrome), whatever the page's language, and a page cannot change that. In Hebrew, Israel's day-first
 * format is expected, so this box is a text field in dd/mm/yyyy; the calendar button still opens the
 * browser's own date picker (a hidden date input). `value`, `min` and `max` are yyyy-mm-dd like a date
 * input's, and onChange(value) gets yyyy-mm-dd, or '' when the box is cleared.
 */
export function toDayFirst(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '')
  return m ? `${m[3]}/${m[2]}/${m[1]}` : ''
}

/** "24/12/2026", "24.12.2026" or "24-12-2026" (day and month may have one digit) → "2026-12-24"; else null. */
export function fromDayFirst(text) {
  const m = /^\s*(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\s*$/.exec(text)
  if (!m) return null
  const [day, month, year] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null // 31/02 and the like
  return date.toISOString().slice(0, 10)
}

// Inline, so the first page's CSS stays inside its budget (US 4.1.2).
const ROOM_FOR_BUTTON = { paddingInlineEnd: '2.4rem' }
// The hidden date input must stay 1px wide: `.filter-custom input` (more specific than .visually-hidden)
// would make it a full-width box that pushes the page sideways on a phone.
const ONE_PIXEL = { width: '1px', padding: 0, border: 0 }
const PICKER_BUTTON = { position: 'absolute', insetInlineEnd: '0.3rem', top: '50%', transform: 'translateY(-50%)' }

export default function DateField({ value, min, max, onChange }) {
  const t = useT()
  const [text, setText] = useState(() => toDayFirst(value))
  const picker = useRef(null)
  // A new value from outside (the picker, the URL, another range): show it.
  useEffect(() => setText(toDayFirst(value)), [value])

  const type = (next) => {
    setText(next)
    if (!next.trim()) onChange('')
    else {
      const iso = fromDayFirst(next)
      if (iso && iso !== value) onChange(iso)
    }
  }

  return (
    <>
      <input
        type="text"
        inputMode="numeric"
        placeholder="dd/mm/yyyy"
        style={ROOM_FOR_BUTTON}
        value={text}
        onChange={(e) => type(e.target.value)}
        onBlur={() => setText(toDayFirst(value))} // a half-typed date goes back to the last good one
      />
      <button type="button" className="icon-button small" style={PICKER_BUTTON} title={t('Choose a date')} onClick={() => picker.current?.showPicker?.()}>
        <Icon name="calendar" />
        <span className="visually-hidden">{t('Choose a date')}</span>
      </button>
      <input
        ref={picker}
        type="date"
        className="visually-hidden"
        style={ONE_PIXEL}
        tabIndex={-1}
        aria-hidden="true"
        value={value}
        min={min}
        max={max}
        onChange={(e) => onChange(e.target.value)}
      />
    </>
  )
}
