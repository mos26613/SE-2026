import { useEffect, useRef, useState } from 'react'
import ConfirmSend from '../components/ConfirmSend'
import PageMarker from '../components/PageMarker'
import TextMarker from '../components/TextMarker'
import { ACCEPTED_TYPES, FileNotSupportedError, loadPages, releasePages } from '../redaction/loadPages'
import { redactText } from '../redaction/marks'
import { FlattenError, flattenPages, releaseFlattened } from '../redaction/flatten'
import BackLink from '../components/BackLink'
import Icon from '../components/Icon'
import PageTitle from '../components/PageTitle'
import { plural, t, useT } from '../i18n'
import '../lazyPages.css'

/**
 * User Story 5.2.1 (AB#552): the student marks what must not be sent to the AI.
 *
 * Nothing is detected automatically and nothing leaves the browser here. "Continue" flattens
 * the marked pages into plain PNG images with the marks burned in (5.2.2, AB#557, see
 * redaction/flatten.js), or replaces marked text with [hidden] ([הוסתר] in Hebrew), and shows the confirm screen
 * (5.2.3, AB#562, components/ConfirmSend.jsx): exactly those images or that text, and the
 * responsibility statement. "Back to marking" returns here with every mark kept.
 *
 * Only after the student confirms does onSend receive the result, with the confirmation flag:
 *   { kind: 'file', pages: [{ name: 'page-01.png', type: 'image/png', blob, url, width, height }], confirmed: true }
 *   { kind: 'text', text, confirmed: true }
 * The marks and the file name are never passed on. The receiver owns the page URLs and frees
 * them with releaseFlattened() when it is done.
 *
 * `embedded` (the appeal page, US 5.4.5, AB#585): shown inside another page, files only, without
 * the page header; `onCancel` adds a Cancel button that goes back without handing anything on.
 */
export default function RedactionPage({ onSend, embedded = false, onCancel }) {
  useT()
  const [mode, setMode] = useState('file')
  const [pages, setPages] = useState([])
  const [marks, setMarks] = useState({}) // page index -> [{ id, x, y, w, h }]
  const [current, setCurrent] = useState(0)
  const [fileState, setFileState] = useState({ status: 'empty', error: '' })
  const [text, setText] = useState('')
  const [ranges, setRanges] = useState([])
  const [review, setReview] = useState(null) // what Continue prepared, shown on the confirm screen
  const [confirmedResult, setConfirmedResult] = useState(null) // only when there is no onSend
  const [flattenState, setFlattenState] = useState({ status: 'idle', error: '' })
  const nextId = useRef(1)
  const pagesRef = useRef(pages)
  pagesRef.current = pages
  // Flattened pages this screen still owns (until onSend takes them).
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
    setReview(null)
    setConfirmedResult(null)
    releaseOwned()
    setFlattenState({ status: 'idle', error: '' })
    setFileState({ status: 'loading', error: '' })
    try {
      const loaded = await loadPages(file)
      setPages(loaded)
      setFileState({ status: 'ready', error: '' })
    } catch (err) {
      const message = err instanceof FileNotSupportedError ? err.message : t('This file could not be opened.')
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

  function showReview(result) {
    releaseOwned()
    if (result.kind === 'file') ownedRef.current = result.pages
    setConfirmedResult(null)
    setReview(result)
  }

  // Back to marking: the flattened images are thrown away, the pages and marks stay.
  function backToMarking() {
    releaseOwned()
    setReview(null)
  }

  function confirmSend({ confirmed }) {
    const result = { ...review, confirmed }
    setReview(null)
    if (onSend) {
      ownedRef.current = [] // the receiver owns the page URLs now
      onSend(result)
    } else {
      setConfirmedResult(result)
    }
  }

  async function handOver() {
    if (mode === 'text') {
      showReview({ kind: 'text', text: redactText(text, ranges) })
      return
    }
    setReview(null)
    setFlattenState({ status: 'working', error: '' })
    try {
      const flattened = await flattenPages(
        pages.map((p, i) => ({ ...p, marks: (marks[i] ?? []).map(({ x, y, w, h }) => ({ x, y, w, h })) }))
      )
      setFlattenState({ status: 'idle', error: '' })
      showReview({ kind: 'file', pages: flattened })
    } catch (err) {
      const message = err instanceof FlattenError ? err.message : t('The pages could not be prepared. Try again.')
      setFlattenState({ status: 'error', error: message })
    }
  }

  return (
    <div className={embedded ? 'redaction embedded' : 'dashboard redaction'}>
      {embedded ? (
        <h2>{t('Attach exam pages')}</h2>
      ) : (
        <header className="dashboard-header">
          <BackLink to="/">Back to my tasks</BackLink>
          <PageTitle icon="shield">Hide personal information</PageTitle>
        </header>
      )}

      <p className="summary">
        {t('Mark everything that must not be sent to the AI: your name, ID number and email, and those of your team members and lecturers. Only what you mark is hidden, and nothing is sent until you confirm.')}
      </p>

      {!embedded && <div role="tablist" className="tabs">
        <button type="button" role="tab" aria-selected={mode === 'file'} disabled={preparing || Boolean(review)} onClick={() => { setMode('file'); setConfirmedResult(null) }}>
          {t('File')}
        </button>
        <button type="button" role="tab" aria-selected={mode === 'text'} disabled={preparing || Boolean(review)} onClick={() => { setMode('text'); setConfirmedResult(null) }}>
          {t('Paste text')}
        </button>
      </div>}

      {review && (
        <ConfirmSend
          key={review.kind === 'file' ? review.pages.map((p) => p.url).join() : review.text}
          content={review}
          sendLabel={review.kind === 'file' ? 'Confirm these pages' : 'Confirm this text'}
          onCancel={backToMarking}
          onConfirm={confirmSend}
        />
      )}

      {!review && mode === 'file' && (
        <section className="file-marker">
          <label className="file-pick">
            <Icon name="upload" className="file-pick-icon" />
            {t('Choose a PDF, scan or image')}
            <input type="file" accept={ACCEPTED_TYPES.join(',')} onChange={pickFile} disabled={preparing} />
          </label>

          {fileState.status === 'loading' && <p className="status" role="status">{t('Opening the file…')}</p>}
          {fileState.status === 'error' && <p className="status error" role="alert">{fileState.error}</p>}

          {pages.length > 0 && (
            <>
              <div className="page-nav">
                <button type="button" onClick={() => setCurrent((n) => n - 1)} disabled={current === 0}>{t('Previous page')}</button>
                <span aria-live="polite">{t('Page {n} of {total}', { n: current + 1, total: pages.length })}</span>
                <button type="button" onClick={() => setCurrent((n) => n + 1)} disabled={current === pages.length - 1}>{t('Next page')}</button>
              </div>
              <p className="hint">{t('Drag over an area to black it out. Use × to remove a mark.')}</p>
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

      {!review && mode === 'text' && (
        <TextMarker text={text} ranges={ranges} onTextChange={changeText} onRangesChange={setRanges} />
      )}

      {!review && (
        <div className="marker-footer">
          <span className="summary">
            {mode === 'file'
              ? plural(markCount, '1 area marked', '{n} areas marked')
              : plural(ranges.length, '1 part hidden', '{n} parts hidden')}
          </span>
          {onCancel && (
            <button type="button" className="link-button" onClick={onCancel} disabled={preparing}>{t('Cancel')}</button>
          )}
          <button type="button" onClick={handOver} disabled={!canContinue}>
            {preparing ? t('Preparing pages…') : t('Continue')}
          </button>
        </div>
      )}

      {flattenState.status === 'error' && (
        <p className="status error" role="alert">{flattenState.error}</p>
      )}

      {confirmedResult && (
        <p className="status" role="status">
          {confirmedResult.kind === 'file'
            ? plural(confirmedResult.pages.length, 'You confirmed this page.', 'You confirmed these {n} pages.')
            : t('You confirmed this text.')}{' '}
          {t('Nothing has been sent yet: on this page there is nothing to send it to. The features that send your own content to the AI use this same review and confirmation.')}
        </p>
      )}
    </div>
  )
}
