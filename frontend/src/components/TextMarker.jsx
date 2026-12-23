import { useRef } from 'react'
import { addRange, hiddenText, removeRange, splitText } from '../redaction/marks'
import Icon from './Icon'
import { useT } from '../i18n'
import '../lazyPages.css'

/**
 * Pasted text with the parts the student hides (User Story 5.2.1, task AB#555). Marked parts
 * become the fixed word [hidden] ([הוסתר] in Hebrew) in what is sent. Changing the text clears the marks, because
 * they point at positions in the old text.
 *
 * `id` and `label` let a page show more than one box (the appeal form, US 5.4.1, has two).
 */
const DEFAULT_LABEL = 'Paste the text, select a part to hide, and press "Hide selected text".'

export default function TextMarker({ text, ranges, onTextChange, onRangesChange, id = 'paste-box', label = DEFAULT_LABEL, maxLength }) {
  const t = useT() // `label` comes in English and is translated here (Bug AB#626)
  const box = useRef(null)
  const shownLabel = t(label)

  function hideSelection() {
    const { selectionStart, selectionEnd } = box.current
    onRangesChange(addRange(ranges, selectionStart, selectionEnd))
  }

  function editText() {
    onRangesChange([])
    box.current?.focus()
  }

  const locked = ranges.length > 0

  return (
    <div className="text-marker">
      <label htmlFor={id}>{shownLabel}</label>
      <textarea
        id={id}
        maxLength={maxLength}
        ref={box}
        rows={8}
        dir={text ? 'auto' : undefined} // empty: the cursor starts on the page's side (Bug AB#626)
        value={text}
        readOnly={locked}
        onChange={(e) => onTextChange(e.target.value)}
      />
      <div className="marker-actions">
        <button type="button" className="secondary-button" onClick={hideSelection} disabled={!text}>
          <Icon name="eyeOff" /> {t('Hide selected text')}
        </button>
        {locked && (
          <button type="button" className="link-button" onClick={editText}>{t('Edit the text (removes all marks)')}</button>
        )}
      </div>

      {text && (
        <section aria-label={id === 'paste-box' ? t('What will be sent') : `${t('What will be sent:')} ${shownLabel}`} className="text-preview">
          <h3>{t('What will be sent')}</h3>
          <p dir="auto">
            {splitText(text, ranges).map((part, i) =>
              part.hidden ? (
                <span key={i} className="hidden-text" data-testid="hidden-text">
                  {hiddenText()}
                  <button
                    type="button"
                    className="remove-mark"
                    aria-label={t('Show hidden part {n} again', { n: part.index + 1 })}
                    onClick={() => onRangesChange(removeRange(ranges, part.index))}
                  >
                    ×
                  </button>
                </span>
              ) : (
                <span key={i}>{part.text}</span>
              ),
            )}
          </p>
        </section>
      )}
    </div>
  )
}
