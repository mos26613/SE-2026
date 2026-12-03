import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import PageMarker from '../components/PageMarker'
import TextMarker from '../components/TextMarker'
import { ACCEPTED_TYPES, FileNotSupportedError, loadPages, releasePages } from '../redaction/loadPages'
import { redactText } from '../redaction/marks'
import { FlattenError, flattenPages, releaseFlattened } from '../redaction/flatten'

/**
 * User Story 5.2.1 (AB#552): the student marks what must not be sent to the AI.
 *
 * Nothing is detected automatically and nothing leaves the browser here. "Continue" flattens
 * the marked pages into plain PNG images with the marks burned in (5.2.2, AB#557, see
 * redaction/flatten.js), or replaces marked text with [הוסתר], and hands the result to the
 * confirm screen (5.2.3, AB#562).
 *
 * What onContinue receives:
 *   { kind: 'file', pages: [{ name: 'page-01.png', type: 'image/png', blob, url, width, height }] }
 *   { kind: 'text', text }
 * The marks and the file name are never passed on. The receiver owns the page URLs and frees
 * them with releaseFlattened() when it is done.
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
  const [flattenState, setFlattenState] = useState({ status: 'idle', error: '' })
  const nextId = useRef(1)
  const pagesRef = useRef(pages)
  pagesRef.current = pages
  // Flattened pages this screen still owns (only when nobody took them through onContinue).
  const ownedRef = useRef([])
  // While the pages are flattened, nothing that changes the result can be touched: the pages
  // and marks are read when Continue is pressed, so a later change would show on screen but
  // not be in the images that are handed on.
  const preparing = flattenState.status === 'working'

  function releaseOwned() {
    releaseFlattened(ownedRef.current)
    ownedRef.current = []
  }

  useEffect(
    () => () => {
      releasePages(pagesRef.current)
      releaseFlattened(ownedRef.current)
    },
    []
  )

  async function pickFile(event) {
    if (preparing) return
    const file = event.target.files?.[0]
    event.target.value = '' // picking the same file again still works
    if (!file) return
    releasePages(pages)
    setPages([])
    setMarks({})
    setCurrent(0)
    setHandedOver(null)
    releaseOwned()
    setFlattenState({ status: 'idle', error: '' })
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
    if (preparing) return
    setMarks((all) => ({ ...all, [current]: [...(all[current] ?? []), { id: nextId.current++, ...rect }] }))
  }

  function removeMark(id) {
    if (preparing) return
    setMarks((all) => ({ ...all, [current]: (all[current] ?? []).filter((m) => m.id !== id) }))
  }

  function changeText(value) {
    setText(value)
    setRanges([])
  }

  const canContinue = !preparing && (mode === 'file' ? pages.length > 0 : text.trim().length > 0)

  function finish(result) {
    releaseOwned()
    if (!onContinue && result.kind === 'file') ownedRef.current = result.pages
    setHandedOver(result)
    onContinue?.(result)
  }

  async function handOver() {
    if (mode === 'text') {
      finish({ kind: 'text', text: redactText(text, ranges) })
      return
    }
    setHandedOver(null)
    setFlattenState({ status: 'working', error: '' })
    try {
      const flattened = await flattenPages(
        pages.map((p, i) => ({ ...p, marks: (marks[i] ?? []).map(({ x, y, w, h }) => ({ x, y, w, h })) }))
      )
      setFlattenState({ status: 'idle', error: '' })
      finish({ kind: 'file', pages: flattened })
    } catch (err) {
      const message = err instanceof FlattenError ? err.message : 'The pages could not be prepared. Try again.'
      setFlattenState({ status: 'error', error: message })
    }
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
        <button type="button" role="tab" aria-selected={mode === 'file'} disabled={preparing} onClick={() => { setMode('file'); setHandedOver(null) }}>
          File
        </button>
        <button type="button" role="tab" aria-selected={mode === 'text'} disabled={preparing} onClick={() => { setMode('text'); setHandedOver(null) }}>
          Paste text
        </button>
      </div>

      {mode === 'file' && (
        <section className="file-marker">
          <label className="file-pick">
            Choose a PDF, scan or image
            <input type="file" accept={ACCEPTED_TYPES.join(',')} onChange={pickFile} disabled={preparing} />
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
                disabled={preparing}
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
        <button type="button" onClick={handOver} disabled={!canContinue}>
          {preparing ? 'Preparing pages…' : 'Continue'}
        </button>
      </div>

      {flattenState.status === 'error' && (
        <p className="status error" role="alert">{flattenState.error}</p>
      )}

      {handedOver && !onContinue && (
        <p className="status" role="status">
          {handedOver.kind === 'file'
            ? `Your ${handedOver.pages.length === 1 ? 'page is' : `${handedOver.pages.length} pages are`} ready as plain images, with the marked areas burned in. `
            : 'Your text is ready, with the marked parts hidden. '}
          The confirm screen comes in the next step (5.2.3); nothing has been sent.
        </p>
      )}
    </div>
  )
}
