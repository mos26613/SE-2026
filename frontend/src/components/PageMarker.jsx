import { useRef, useState } from 'react'
import { isUsableRect, rectFromPoints } from '../redaction/marks'
import { useT } from '../i18n'
import '../lazyPages.css'

const pct = (n) => `${n * 100}%`

/**
 * One page of the student's file with the areas they marked (User Story 5.2.1, task AB#554).
 * Drag on the page to add a mark. Every mark is an opaque black box, never a blur, and has
 * its own remove button.
 *
 * `disabled` locks the marks (no new mark, no remove) while the pages are being flattened
 * (5.2.2), so what the student sees is exactly what is burned in.
 */
export default function PageMarker({ page, pageNumber, marks, onAdd, onRemove, disabled = false }) {
  const t = useT()
  const surface = useRef(null)
  const [start, setStart] = useState(null)
  const [draft, setDraft] = useState(null)

  function point(event) {
    const box = surface.current.getBoundingClientRect()
    return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height }
  }

  function down(event) {
    if (disabled) return
    if (event.button !== undefined && event.button !== 0) return
    if (event.target.closest('button')) return // a remove button, not a new mark
    const p = point(event)
    setStart(p)
    setDraft(rectFromPoints(p, p))
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  function move(event) {
    if (start) setDraft(rectFromPoints(start, point(event)))
  }

  function up(event) {
    if (!start) return
    const rect = rectFromPoints(start, point(event))
    setStart(null)
    setDraft(null)
    if (!disabled && isUsableRect(rect)) onAdd(rect)
  }

  return (
    <div
      ref={surface}
      className={disabled ? 'page-surface locked' : 'page-surface'}
      data-testid="page-surface"
      aria-disabled={disabled || undefined}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => { setStart(null); setDraft(null) }}
    >
      <img src={page.url} alt={t('Page {n}', { n: pageNumber })} width={page.width} height={page.height} draggable={false} />
      {marks.map((m, i) => (
        <div
          key={m.id}
          className="redaction-box"
          data-testid="redaction-box"
          style={{ left: pct(m.x), top: pct(m.y), width: pct(m.w), height: pct(m.h) }}
        >
          <button type="button" className="remove-mark" aria-label={t('Remove mark {n}', { n: i + 1 })} disabled={disabled} onClick={() => onRemove(m.id)}>
            ×
          </button>
        </div>
      ))}
      {draft && (
        <div className="redaction-box draft" style={{ left: pct(draft.x), top: pct(draft.y), width: pct(draft.w), height: pct(draft.h) }} />
      )}
    </div>
  )
}
