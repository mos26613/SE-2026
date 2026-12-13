import { useEffect, useRef, useState } from 'react'
import { BLANK_LABELS, fillBlanks, remainingBlanks, todayForLetter } from '../appeal/letter'
import './AppealLetter.css'

const COPIED_FOR_MS = 4000

export const TONES = [
  { value: 'formal', label: 'Formal', hint: 'the full letter' },
  { value: 'brief', label: 'Brief', hint: 'shorter, up to 3 points' },
]

/** Formal or brief (US 5.4.4, AB#177). Both are polite; brief is only shorter. */
export function ToneChoice({ value, onChange, disabled }) {
  return (
    <fieldset className="tone-choice" disabled={disabled}>
      <legend>Letter style</legend>
      {TONES.map((tone) => (
        <label key={tone.value}>
          <input
            type="radio"
            name="letter-tone"
            value={tone.value}
            checked={value === tone.value}
            onChange={() => onChange(tone.value)}
          />{' '}
          {tone.label} <span className="hint">({tone.hint})</span>
        </label>
      ))}
    </fieldset>
  )
}

/** Copies `text`: the Clipboard API, or the browser's copy command on the selected text area. */
async function copyText(text, textarea) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Blocked (no permission, not a secure page): try the older way below.
    }
  }
  try {
    textarea.focus()
    textarea.select()
    return document.execCommand?.('copy') === true
  } catch {
    return false
  }
}

/**
 * The appeal letter (US 5.4.2, AB#48): editable, with the blanks for names, ID and date filled in
 * here in the browser. These details are never sent to the server or the AI.
 *
 * US 5.4.4 (AB#50):
 * - Copy (AB#176) copies the letter as edited. With blanks left it asks first; when the browser blocks
 *   the clipboard it says so and selects the letter, so Ctrl+C works.
 * - Write again (AB#177) in another style. `filled` are the blanks the student filled in: they are kept
 *   in the page, put into the new letter too, and still never sent. If the student changed the
 *   letter, they are asked first, because the new letter replaces their changes.
 */
export default function AppealLetter({ letter, blanks, filled = {}, onFill = () => {}, tone, onToneChange, onRewrite, writing = false }) {
  const original = fillBlanks(letter, filled)
  const [text, setText] = useState(original)
  const [values, setValues] = useState(() =>
    Object.fromEntries(blanks.map((b) => [b, filled[b] ?? (b === '[תאריך]' ? todayForLetter() : '')])),
  )
  const [copied, setCopied] = useState({ text: '', failed: false })
  const [askCopy, setAskCopy] = useState(false) // copy with blanks left?
  const [askRewrite, setAskRewrite] = useState(false) // replace my changes?
  const textarea = useRef(null)
  const firstBlank = useRef(null)

  const left = remainingBlanks(text, blanks)
  const changed = text !== original

  // "Copied." goes away by itself; a failure stays until the next action.
  useEffect(() => {
    if (!copied.text || copied.failed) return undefined
    const timer = setTimeout(() => setCopied({ text: '', failed: false }), COPIED_FOR_MS)
    return () => clearTimeout(timer)
  }, [copied])

  function fill(event) {
    event.preventDefault()
    setText((t) => fillBlanks(t, values))
    onFill(values)
    setCopied({ text: '', failed: false })
    setAskCopy(false)
  }

  async function copy({ anyway = false } = {}) {
    setAskRewrite(false)
    if (left.length > 0 && !anyway) {
      setAskCopy(true)
      setCopied({ text: '', failed: false })
      return
    }
    setAskCopy(false)
    if (await copyText(text, textarea.current)) {
      setCopied({ text: 'Copied. You can paste it into an email or Moodle.', failed: false })
    } else {
      textarea.current?.focus()
      textarea.current?.select()
      setCopied({
        text: 'Your browser blocked copying. The letter is selected: press Ctrl+C (⌘C on a Mac) to copy it.',
        failed: true,
      })
    }
  }

  function rewrite({ anyway = false } = {}) {
    setAskCopy(false)
    if (changed && !anyway) {
      setAskRewrite(true)
      return
    }
    setAskRewrite(false)
    onRewrite()
  }

  return (
    <section aria-label="Appeal letter" className="appeal-letter">
      <h2>Your appeal letter</h2>
      <p className="hint">
        Read it and change anything you like. Your name, ID, the lecturer's name and the date are filled in only on
        this page: they are never sent to the AI.
      </p>

      {left.length > 0 && (
        <form onSubmit={fill} className="letter-blanks" aria-label="Fill in the blanks">
          {left.map((blank, i) => (
            <label key={blank}>
              {BLANK_LABELS[blank] ?? blank}
              <input
                ref={i === 0 ? firstBlank : undefined}
                dir="auto"
                value={values[blank] ?? ''}
                onChange={(e) => setValues((v) => ({ ...v, [blank]: e.target.value }))}
                placeholder={blank}
                autoComplete="off"
              />
            </label>
          ))}
          <button type="submit">Fill in</button>
        </form>
      )}

      <label htmlFor="appeal-letter-text" className="visually-hidden">Letter text</label>
      <textarea
        id="appeal-letter-text"
        ref={textarea}
        dir="rtl"
        rows={18}
        value={text}
        readOnly={writing}
        onChange={(e) => {
          setText(e.target.value)
          setCopied({ text: '', failed: false })
          setAskCopy(false)
        }}
      />

      {left.length > 0 && (
        <p className="hint" role="status">Still to fill in: {left.join(', ')}</p>
      )}

      {askCopy && (
        <div className="letter-confirm" role="alert">
          <p>Not filled in yet: {left.map((b) => BLANK_LABELS[b] ?? b).join(', ')}. Copy the letter anyway?</p>
          <button type="button" onClick={() => copy({ anyway: true })}>Copy anyway</button>
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setAskCopy(false)
              firstBlank.current?.focus()
            }}
          >
            Fill them in first
          </button>
        </div>
      )}

      <div className="marker-footer">
        {/* Always rendered, so the button doesn't jump when the message appears. */}
        <span role="status" className={copied.failed ? 'error-text' : undefined}>{copied.text}</span>
        <button type="button" onClick={() => copy()}>Copy letter</button>
      </div>

      {onRewrite && (
        <div className="letter-rewrite">
          <ToneChoice value={tone} onChange={onToneChange} disabled={writing} />
          <button type="button" onClick={() => rewrite()} disabled={writing}>Write again</button>
        </div>
      )}
      {askRewrite && (
        <div className="letter-confirm" role="alert">
          <p>
            You changed this letter. A new letter replaces your changes (the blanks you filled in are kept). Write a new
            one anyway?
          </p>
          <button type="button" onClick={() => rewrite({ anyway: true })}>Write a new letter</button>
          <button type="button" className="link-button" onClick={() => setAskRewrite(false)}>Keep my letter</button>
        </div>
      )}
    </section>
  )
}
