import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import PageMarker from '../components/PageMarker'
import TextMarker from '../components/TextMarker'
import { ACCEPTED_TYPES, FileNotSupportedError, loadPages, releasePages } from '../redaction/loadPages'
import { redactText } from '../redaction/marks'

/**
 * User Story 5.2.1 (AB#552): the student marks what must not be sent to the AI.
 *
 * Nothing is detected automatically and nothing leaves the browser here. "Continue" hands
 * the pages with their marks (or the text with [הוסתר]) to the next step: flattening
 * (5.2.2, AB#557) and the confirm screen (5.2.3, AB#562). The file name is never passed on.
 */
export default function RedactionPage({ onContinue }) {
  const [mode, setMode] = useState('file')
  const [pages, setPages] = useState([])
  const [marks, setMarks] = useState({}) // page index -> [{ id, x, y, w, h }]
  const [current, setCurrent] = useState(0)
  const [fileState, setFileState] = useState({ status: 'empty', error: '' })
  const [text, setText] = useState('')
  const [ranges, setRanges] = useState([])
  const [handedOver, setHandedOver] = useState(null)
  const nextId = useRef(1)
  const pagesRef = useRef(pages)
  pagesRef.current = pages

  useEffect(() => () => releasePages(pagesRef.current), [])

  async function pickFile(event) {
    const file = event.target.files?.[0]
    event.target.value = '' // picking the same file again still works
    if (!file) return
    releasePages(pages)
    setPages([])
    setMarks({})
    setCurrent(0)
    setHandedOver(null)
    setFileState({ status: 'loading', error: '' })
    try {
      const loaded = await loadPages(file)
      setPages(loaded)
      setFileState({ status: 'ready', error: '' })
    } catch (err) {
      const message = err instanceof FileNotSupportedError ? err.message : 'This file could not be opened.'
      setFileState({ status: 'error', error: message })
    }
  }

  const pageMarks = marks[current] ?? []
  const markCount = Object.values(marks).reduce((n, list) => n + list.length, 0)

  function addMark(rect) {
    setMarks((all) => ({ ...all, [current]: [...(all[current] ?? []), { id: nextId.current++, ...rect }] }))
  }

  function removeMark(id) {
    setMarks((all) => ({ ...all, [current]: (all[current] ?? []).filter((m) => m.id !== id) }))
  }

  function changeText(value) {
    setText(value)
    setRanges([])
  }

  const canContinue = mode === 'file' ? pages.length > 0 : text.trim().length > 0

  function handOver() {
    const result =
      mode === 'file'
        ? {
            kind: 'file',
            pages: pages.map((p, i) => ({
              ...p,
              marks: (marks[i] ?? []).map(({ x, y, w, h }) => ({ x, y, w, h })),
            })),
          }
        : { kind: 'text', text: redactText(text, ranges) }
    setHandedOver(result)
    onContinue?.(result)
  }

  return (
    <div className="dashboard redaction">
      <header className="dashboard-header">
        <h1>Hide personal information</h1>
        <Link to="/">Back to my tasks</Link>
      </header>

      <p className="summary">
        Mark everything that must not be sent to the AI: your name, ID number and email, and those of
        your team members and lecturers. Only what you mark is hidden, and nothing is sent until you
        confirm.
      </p>

      <div role="tablist" className="tabs">
        <button type="button" role="tab" aria-selected={mode === 'file'} onClick={() => { setMode('file'); setHandedOver(null) }}>
          File
        </button>
        <button type="button" role="tab" aria-selected={mode === 'text'} onClick={() => { setMode('text'); setHandedOver(null) }}>
          Paste text
        </button>
      </div>

      {mode === 'file' && (
        <section className="file-marker">
          <label className="file-pick">
            Choose a PDF, scan or image
            <input type="file" accept={ACCEPTED_TYPES.join(',')} onChange={pickFile} />
          </label>

          {fileState.status === 'loading' && <p className="status" role="status">Opening the file…</p>}
          {fileState.status === 'error' && <p className="status error" role="alert">{fileState.error}</p>}

          {pages.length > 0 && (
            <>
              <div className="page-nav">
                <button type="button" onClick={() => setCurrent((n) => n - 1)} disabled={current === 0}>Previous page</button>
                <span aria-live="polite">Page {current + 1} of {pages.length}</span>
                <button type="button" onClick={() => setCurrent((n) => n + 1)} disabled={current === pages.length - 1}>Next page</button>
              </div>
              <p className="hint">Drag over an area to black it out. Use × to remove a mark.</p>
              <PageMarker
                page={pages[current]}
                pageNumber={current + 1}
                marks={pageMarks}
                onAdd={addMark}
                onRemove={removeMark}
              />
            </>
          )}
        </section>
      )}

      {mode === 'text' && (
        <TextMarker text={text} ranges={ranges} onTextChange={changeText} onRangesChange={setRanges} />
      )}

      <div className="marker-footer">
        <span className="summary">
          {mode === 'file'
            ? `${markCount} ${markCount === 1 ? 'area' : 'areas'} marked`
            : `${ranges.length} ${ranges.length === 1 ? 'part' : 'parts'} hidden`}
        </span>
        <button type="button" onClick={handOver} disabled={!canContinue}>Continue</button>
      </div>

      {handedOver && !onContinue && (
        <p className="status" role="status">
          Your marks are ready. Flattening and the confirm screen come in the next steps (5.2.2 and 5.2.3);
          nothing has been sent.
        </p>
      )}
    </div>
  )
}
