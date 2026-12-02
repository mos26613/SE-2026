import { useState } from 'react'
import { BLANK_LABELS, fillBlanks, remainingBlanks, todayForLetter } from '../appeal/letter'

/**
 * The appeal letter (US 5.4.2, AB#48): editable, with the blanks for names, ID and date filled in
 * here in the browser. These details are never sent to the server or the AI.
 */
export default function AppealLetter({ letter, blanks }) {
  const [text, setText] = useState(letter)
  const [values, setValues] = useState(() => Object.fromEntries(blanks.map((b) => [b, b === '[תאריך]' ? todayForLetter() : ''])))
  const [copied, setCopied] = useState('')

  const left = remainingBlanks(text, blanks)

  function fill(event) {
    event.preventDefault()
    setText((t) => fillBlanks(t, values))
    setCopied('')
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied('Copied.')
    } catch {
      setCopied('Copying failed. Select the text and copy it yourself.')
    }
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
          {left.map((blank) => (
            <label key={blank}>
              {BLANK_LABELS[blank] ?? blank}
              <input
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
        dir="rtl"
        rows={18}
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setCopied('')
        }}
      />

      {left.length > 0 && (
        <p className="hint" role="status">Still to fill in: {left.join(', ')}</p>
      )}
      <div className="marker-footer">
        {/* Always rendered, so the button doesn't jump when the message appears. */}
        <span role="status">{copied}</span>
        <button type="button" onClick={copy}>Copy letter</button>
      </div>
    </section>
  )
}
