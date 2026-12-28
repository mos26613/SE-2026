import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { NO_ARGUMENTS_CODE, analyzeAppeal, analyzeAppealWithPages, fetchTasks, writeAppealLetter } from '../api'
import AppealLetter, { ToneChoice, copyText } from '../components/AppealLetter'
import ConfirmSend from '../components/ConfirmSend'
import PagePreview from '../components/PagePreview'
import TextMarker from '../components/TextMarker'
import { LIMITS, validateAppeal } from '../appeal/validate'

// How long the copy button says "✓ Copied" before it goes back (review of PR 154).
const COPIED_FOR_MS = 2000
import { releaseFlattened } from '../redaction/flatten'
import { redactText } from '../redaction/marks'
import { supabase } from '../supabase'
import { inTrash } from '../tasks/sections'
import BackLink from '../components/BackLink'
import Icon from '../components/Icon'
import PageTitle from '../components/PageTitle'
import { plural, t, useT } from '../i18n'
import '../lazyPages.css'
import './AppealPages.css'

/**
 * User Story 5.4.1 (AB#47): submit the grader's comments and my answer, so the assistant can
 * look for grounds for an appeal.
 *
 * Three steps, and nothing leaves the browser before the last one:
 *   1. form    the course, the assignment, and the two pasted texts. In each text the student
 *              marks what must not be sent (the marking box from US 5.2.1); marked parts become
 *              [הוסתר]. Required fields and lengths are checked on "Review" (task 164).
 *   2. review  exactly what will be sent, on the shared confirm screen (US 5.2.3, AB#562,
 *              components/ConfirmSend.jsx): Send works only after the student accepts the
 *              responsibility statement (task 165). "Back to edit" keeps everything typed and marked.
 *   3. result  the possible grounds for an appeal, and on request the formal letter (US 5.4.2,
 *              AB#48), written from the same confirmed text. Its blanks for names, ID and date
 *              are filled in on the page and never sent. The letter can be edited, copied, and
 *              written again as a formal or a brief letter (US 5.4.4, AB#50): the blanks the student
 *              filled in are kept on the page and put into the new letter, and a letter the student
 *              changed is replaced only after asking.
 *
 * Exam pages (US 5.4.5, AB#585): on the form the student can also attach the pages of the exam.
 * "Attach exam pages" opens the marking screen of Feature 5.2 inside this page (step 'attach'):
 * the student blacks out personal details, the pages are flattened to plain PNGs (5.2.2) and the
 * student confirms them (5.2.3). Only those confirmed images come back here, are shown again on the
 * review step, and are sent with the texts to POST /api/appeals/analyze-with-pages. The letter uses
 * the texts and the analysis only, so the pages are sent once.
 *
 * Bug AB#640, from a test with real exam pages:
 * - The marking screen stays open in the background, so "Edit or add pages" comes back to the same
 *   pages and marks, and another file adds pages instead of replacing them. A page that is not
 *   needed can be removed where all the pages are seen: on the form's thumbnails and on the review
 *   step (and on the marking screen). The pages are confirmed once, on this page's review step.
 * - With pages attached, the grader's comments and the answer are optional (they are on the pages).
 * - The analysis says whether it found anything worth arguing. Without grounds no letter is offered;
 *   the analysis can be copied instead. Each line of it takes its own direction (dir="auto").
 * - A failed "Write again" puts the style back to the letter's, and its error is shown next to the
 *   button. "New appeal" asks first when there is an analysis or a letter to lose.
 */
// Loaded only when the student attaches pages: it brings pdf.js.
const RedactionPage = lazy(() => import('./RedactionPage'))

const EMPTY = { course: '', assignment: '', graderComments: '', myAnswer: '' }

export default function AppealPage({ token }) {
  useT()
  const navigate = useNavigate()
  const [step, setStep] = useState('form')
  const [fields, setFields] = useState(EMPTY)
  const [ranges, setRanges] = useState({ graderComments: [], myAnswer: [] })
  const [errors, setErrors] = useState({})
  const [reviewKey, setReviewKey] = useState(0) // a new confirm screen, unticked, for every review
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [analysis, setAnalysis] = useState('')
  const [hasGrounds, setHasGrounds] = useState(true) // false: nothing worth arguing, no letter (Bug AB#640)
  // Copying the analysis: '', 'copied' (the button says so for COPIED_FOR_MS) or 'blocked'. The state is kept,
  // not the translated text, so a language change shows it in the new language (review of PR 154).
  const [analysisCopied, setAnalysisCopied] = useState('')
  const [askStartOver, setAskStartOver] = useState(false)
  const [attachKey, setAttachKey] = useState(0) // a new key: a fresh marking screen
  const [attachOpened, setAttachOpened] = useState(false)
  const [removedIds, setRemovedIds] = useState([]) // pages removed here, taken off the marking screen too
  const [preview, setPreview] = useState(null) // the attached page shown large, by index
  const [tasks, setTasks] = useState([])
  const [letter, setLetter] = useState(null) // { letter, blanks }
  const [writing, setWriting] = useState(false)
  const [letterError, setLetterError] = useState('')
  const [draft, setDraft] = useState('') // the letter while it is written (US 5.4.3)
  const [tone, setTone] = useState('formal') // US 5.4.4: 'formal' or 'brief'
  const [letterTone, setLetterTone] = useState('formal') // the style of the letter on the page
  const [filled, setFilled] = useState({}) // the blanks the student filled in; never sent
  const [seconds, setSeconds] = useState(0)
  const [pages, setPages] = useState([]) // confirmed, flattened pages: [{ name, blob, url, width, height }]
  const pagesRef = useRef(pages)
  pagesRef.current = pages

  // This page owns the confirmed page URLs: free them when it closes.
  useEffect(() => () => releaseFlattened(pagesRef.current), [])

  // Suggestions from the student's synced tasks. Only a convenience: if this fails, the fields
  // are plain text boxes.
  useEffect(() => {
    let active = true
    fetchTasks(token)
      .then((list) => active && setTasks(list.filter((task) => !inTrash(task)))) // not the trash (Bug AB#656)
      .catch(() => {})
    return () => {
      active = false
    }
  }, [token])

  const courses = useMemo(() => [...new Set(tasks.map((t) => t.course_name).filter(Boolean))].sort(), [tasks])
  const assignments = useMemo(
    () => tasks.filter((t) => !fields.course || t.course_name === fields.course).map((t) => t.title),
    [tasks, fields.course],
  )

  // What will be sent: marked parts replaced with [הוסתר].
  const outgoing = {
    course: fields.course.trim(),
    assignment: fields.assignment.trim(),
    graderComments: redactText(fields.graderComments, ranges.graderComments).trim(),
    myAnswer: redactText(fields.myAnswer, ranges.myAnswer).trim(),
  }

  function setField(key, value) {
    setFields((f) => ({ ...f, [key]: value }))
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }))
  }

  function setText(key, value) {
    setField(key, value)
    setRanges((r) => ({ ...r, [key]: [] })) // marks point at positions in the old text
  }

  function review(event) {
    event.preventDefault()
    const found = validateAppeal(outgoing, { hasPages: pages.length > 0 })
    setErrors(found)
    if (Object.keys(found).length > 0) {
      document.getElementById(`appeal-${Object.keys(found)[0]}`)?.focus()
      return
    }
    setReviewKey((k) => k + 1)
    setSendError('')
    setStep('review')
  }

  function openAttach() {
    setAttachOpened(true)
    setStep('attach')
  }

  // The marking screen hands over the flattened pages; the student confirms them on the review
  // step, with the texts (Bug AB#640: one confirmation, not two).
  function attachPages(result) {
    if (result?.kind === 'file' && result.pages.length > 0) {
      releaseFlattened(pagesRef.current)
      setPages(result.pages)
      setErrors({}) // the texts may be empty now, and old messages would be wrong (Bug AB#640)
    }
    setStep('form')
  }

  function removePages() {
    releaseFlattened(pagesRef.current)
    setPages([])
    setRemovedIds([])
    setAttachKey((k) => k + 1) // the next "Attach" starts from no pages
    setAttachOpened(false)
  }

  // Bug AB#640: one page off, from the form or the review step, where all the pages are seen.
  function removePage(page) {
    if (pages.length <= 1) {
      removePages()
      return
    }
    releaseFlattened([page])
    setPages((all) => all.filter((p) => p !== page))
    if (page.pageId !== undefined) setRemovedIds((ids) => [...ids, page.pageId])
  }

  // Called by the confirm screen only after the responsibility statement was accepted.
  async function send({ confirmed }) {
    if (!confirmed || sending) return
    setSending(true)
    setSendError('')
    try {
      const appeal = {
        course: outgoing.course,
        assignment: outgoing.assignment,
        grader_comments: outgoing.graderComments,
        my_answer: outgoing.myAnswer,
        confirmed,
      }
      const result = pages.length > 0 ? await analyzeAppealWithPages(token, appeal, pages) : await analyzeAppeal(token, appeal)
      setAnalysis(result.analysis)
      setHasGrounds(result.hasGrounds)
      setAnalysisCopied('')
      setLetter(null)
      setLetterError('')
      setStep('result')
    } catch (err) {
      if (await signOutIfExpired(err)) return
      setSendError(err.message)
    } finally {
      setSending(false)
    }
  }

  // The seconds since the letter was asked for, shown while it is written (US 5.4.3).
  useEffect(() => {
    if (!writing) return undefined
    setSeconds(0)
    const started = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [writing])

  // The same confirmed text as the analysis, plus the analysis, so the letter argues the same grounds.
  // The letter is shown while it is written; only the finished one, checked by the server, can be edited.
  async function writeLetter() {
    if (writing) return
    const asked = tone
    setWriting(true)
    setLetterError('')
    setDraft('')
    try {
      setLetter(
        await writeAppealLetter(
          token,
          {
            course: outgoing.course,
            assignment: outgoing.assignment,
            grader_comments: outgoing.graderComments,
            my_answer: outgoing.myAnswer,
            analysis,
            tone,
            confirmed: true, // the same text the student confirmed for the analysis
          },
          { onPartial: setDraft },
        ),
      )
      setLetterTone(asked)
    } catch (err) {
      if (await signOutIfExpired(err)) return
      setLetterError(err.message)
      if (letter) setTone(letterTone) // the letter on the page is still in its own style (Bug AB#640)
      // No argument was found: trying again would only make one up (Bug AB#640). Known by the stream's
      // error code, not by a status: a 422 is a check of the form, and the letter stays on offer.
      if (err.code === NO_ARGUMENTS_CODE) setHasGrounds(false)
    } finally {
      setDraft('')
      setWriting(false)
    }
  }

  async function signOutIfExpired(err) {
    if (err.status !== 401) return false
    await supabase.auth.signOut()
    navigate('/login', { replace: true })
    return true
  }

  async function copyAnalysis() {
    setAnalysisCopied((await copyText(analysis)) ? 'copied' : 'blocked')
  }

  useEffect(() => {
    if (analysisCopied !== 'copied') return undefined
    const timer = setTimeout(() => setAnalysisCopied(''), COPIED_FOR_MS)
    return () => clearTimeout(timer)
  }, [analysisCopied])

  // Bug AB#640: "New appeal" asks first when there is something to lose.
  function askToStartOver() {
    if (analysis || letter) setAskStartOver(true)
    else startOver()
  }

  function startOver() {
    setAskStartOver(false)
    setHasGrounds(true)
    setAnalysisCopied('')
    setLetterTone('formal')
    setFields(EMPTY)
    setRanges({ graderComments: [], myAnswer: [] })
    setErrors({})
    setAnalysis('')
    setLetter(null)
    setLetterError('')
    setTone('formal')
    setFilled({})
    removePages()
    setStep('form')
  }

  return (
    <div className="dashboard appeal">
      <header className="dashboard-header">
        <BackLink to="/">Back to my tasks</BackLink>
        <PageTitle icon="scale">Appeal a grade</PageTitle>
      </header>

      {step === 'form' && (
        <form onSubmit={review} noValidate aria-label={t('Appeal details')} className="page-card">
          <p className="summary">
            {t("Paste the grader's comments and explain why you think you deserve the points. Mark anything that must not be sent to the AI (names, ID numbers, emails): it becomes [hidden]. Nothing is sent until you review and confirm.")}
          </p>

          <div className="appeal-row">
            <Field id="appeal-course" label={t('Course')} error={errors.course}>
              <input
                id="appeal-course"
                list="appeal-courses"
                dir={fields.course ? 'auto' : undefined} // empty: the page's side (Bug AB#626)
                maxLength={LIMITS.course}
                value={fields.course}
                onChange={(e) => setField('course', e.target.value)}
                aria-invalid={Boolean(errors.course)}
                aria-describedby={errors.course ? 'appeal-course-error' : undefined}
              />
              <datalist id="appeal-courses">
                {courses.map((c) => <option key={c} value={c} />)}
              </datalist>
            </Field>
            <Field id="appeal-assignment" label={t('Assignment or exam')} error={errors.assignment}>
              <input
                id="appeal-assignment"
                list="appeal-assignments"
                dir={fields.assignment ? 'auto' : undefined} // empty: the page's side (Bug AB#626)
                maxLength={LIMITS.assignment}
                value={fields.assignment}
                onChange={(e) => setField('assignment', e.target.value)}
                aria-invalid={Boolean(errors.assignment)}
                aria-describedby={errors.assignment ? 'appeal-assignment-error' : undefined}
              />
              <datalist id="appeal-assignments">
                {assignments.map((a, i) => <option key={`${a}-${i}`} value={a} />)}
              </datalist>
            </Field>
          </div>

          <MarkedText
            id="appeal-graderComments"
            label="The grader's comments"
            limit={LIMITS.graderComments}
            text={fields.graderComments}
            ranges={ranges.graderComments}
            sentLength={outgoing.graderComments.length}
            error={errors.graderComments}
            onTextChange={(v) => setText('graderComments', v)}
            onRangesChange={(r) => setRanges((all) => ({ ...all, graderComments: r }))}
          />
          <MarkedText
            id="appeal-myAnswer"
            label="Why I think I deserve the points"
            hint="In your own words, or quote what you wrote in the exam."
            limit={LIMITS.myAnswer}
            text={fields.myAnswer}
            ranges={ranges.myAnswer}
            sentLength={outgoing.myAnswer.length}
            error={errors.myAnswer}
            onTextChange={(v) => setText('myAnswer', v)}
            onRangesChange={(r) => setRanges((all) => ({ ...all, myAnswer: r }))}
          />

          <section className="appeal-field appeal-pages" aria-label={t('Exam pages')}>
            <h2>{t('Exam pages (optional)')}</h2>
            {pages.length === 0 ? (
              <>
                <p className="hint">
                  {t("Attach the pages of your exam so the assistant can read your answer and the grader's marks. You black out your personal details first, and you confirm the pages before anything is sent.")}
                </p>
                <button type="button" className="secondary-button" onClick={openAttach}>
                  <Icon name="paperclip" /> {t('Attach exam pages')}
                </button>
              </>
            ) : (
              <>
                <p className="hint">
                  {plural(pages.length, 'One page is attached, as plain images with your marks blacked out.', '{n} pages are attached, as plain images with your marks blacked out.')}{' '}
                  {t("With the pages attached, the grader's comments and your explanation are optional.")}
                </p>
                <ol className="sent-pages appeal-page-thumbs">
                  {pages.map((page, i) => (
                    <li key={page.url}>
                      <button type="button" className="page-zoom" onClick={() => setPreview(i)} title={t('Enlarge page {n}', { n: i + 1 })}>
                        <img src={page.url} alt={t('Attached page {n} of {total}', { n: i + 1, total: pages.length })} />
                      </button>
                      {/* × removes the page at once; a click on the page opens it large. */}
                      <button
                        type="button"
                        className="remove-page"
                        aria-label={t('Remove page {n}', { n: i + 1 })}
                        title={t('Remove page {n}', { n: i + 1 })}
                        onClick={() => removePage(page)}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ol>
                {preview !== null && pages[preview] && (
                  <PagePreview
                    page={pages[preview]}
                    number={preview + 1}
                    onRemove={() => {
                      removePage(pages[preview])
                      setPreview(null)
                    }}
                    onClose={() => setPreview(null)}
                  />
                )}
                <div className="marker-footer">
                  <button type="button" className="link-button" onClick={removePages}>{t('Remove the pages')}</button>
                  <button type="button" onClick={openAttach}>{t('Edit or add pages')}</button>
                </div>
              </>
            )}
          </section>

          <div className="marker-footer">
            <span className="summary">{t('Next: check exactly what will be sent.')}</span>
            <button type="submit" className="primary-button">{t('Review before sending')} <Icon name="arrowRight" /></button>
          </div>
        </form>
      )}

      {/* Kept open in the background once used, so the pages and marks are there to edit (Bug AB#640). */}
      {attachOpened && (
        <div hidden={step !== 'attach'}>
          <Suspense fallback={<p className="status" role="status">{t('Loading…')}</p>}>
            <RedactionPage
              key={attachKey}
              embedded
              confirmHere={false}
              removedIds={removedIds}
              onSend={attachPages}
              onCancel={() => setStep('form')}
            />
          </Suspense>
        </div>
      )}

      {step === 'review' && (
        <ConfirmSend
          key={reviewKey}
          content={pages.length > 0 ? { kind: 'file', pages } : undefined}
          sendLabel={sendError ? 'Try again' : 'Send for analysis'}
          sendingLabel="Analyzing…"
          cancelLabel="Back to edit"
          sending={sending}
          error={sendError}
          onCancel={() => setStep('form')}
          onConfirm={send}
          onRemovePage={removePage}
        >
          <dl className="appeal-sent">
            <dt>{t('Course')}</dt>
            <dd dir="auto">{outgoing.course}</dd>
            <dt>{t('Assignment')}</dt>
            <dd dir="auto">{outgoing.assignment}</dd>
            {/* With the pages attached these two may be empty: an empty one is not shown (review of PR 154). */}
            {outgoing.graderComments.trim() && (
              <>
                <dt>{t("The grader's comments")}</dt>
                <dd dir="auto" className="sent-text">{outgoing.graderComments}</dd>
              </>
            )}
            {outgoing.myAnswer.trim() && (
              <>
                <dt>{t('Why I think I deserve the points')}</dt>
                <dd dir="auto" className="sent-text">{outgoing.myAnswer}</dd>
              </>
            )}
          </dl>
        </ConfirmSend>
      )}
      {step === 'review' && sending && <p className="status" role="status">{t('Looking for grounds for an appeal…')}</p>}

      {step === 'result' && (
        <section aria-label={t('Grounds for an appeal')} className="appeal-result">
          <h2>{t('Possible grounds for an appeal')}</h2>
          <p className="hint">
            {outgoing.course} · {outgoing.assignment}. {t('This is a starting point, not a promise: check it against the course rules.')}
          </p>
          <Analysis text={analysis} />
          {letterError && !letter && <p className="error-text" role="alert">{letterError}</p>}
          {!hasGrounds && !letter && (
            <div className="no-grounds">
              <p className="hint">
                {t('No point worth arguing was found, so no appeal letter is offered. If you still want to appeal, you can copy the analysis and continue with an AI assistant of your own.')}
              </p>
            </div>
          )}
          {hasGrounds && !letter && <ToneChoice value={tone} onChange={setTone} disabled={writing} />}
          <div className="marker-footer">
            <button type="button" className="link-button" onClick={() => setStep('review')} disabled={writing}>{t('Back')}</button>
            {!hasGrounds && !letter ? (
              // No grounds: copying the analysis and a new appeal, in one row with Back (review of PR 154).
              <div className="footer-actions">
                <span role="status" className={analysisCopied === 'copied' ? 'visually-hidden' : undefined}>
                  {analysisCopied === 'copied' ? t('Copied.') : analysisCopied === 'blocked' ? t('Your browser blocked copying. Select the text and copy it.') : ''}
                </span>
                <button type="button" className="secondary-button" onClick={askToStartOver} disabled={writing}>{t('New appeal')}</button>
                {/* Both labels take the same place, so the button keeps its width and the row doesn't move. */}
                <button type="button" className={analysisCopied === 'copied' ? 'copy-button copied-button' : 'copy-button'} onClick={copyAnalysis}>
                  <span hidden={analysisCopied === 'copied'} className="copy-label">{t('Copy the analysis')}</span>
                  <span hidden={analysisCopied !== 'copied'} className="copy-label">
                    <span aria-hidden="true">✓ </span>{t('Copied')}
                  </span>
                </button>
              </div>
            ) : (
              <button type="button" onClick={askToStartOver} disabled={writing}>{t('New appeal')}</button>
            )}
            {hasGrounds && !letter && (
              <button type="button" onClick={writeLetter} disabled={writing}>
                {writing ? t('Writing…') : letterError ? t('Try again') : t('Write the appeal letter')}
              </button>
            )}
          </div>
          {askStartOver && (
            <div className="letter-confirm" role="alert">
              <p>{t('Start a new appeal? This analysis and the letter, with your changes, will be cleared.')}</p>
              <button type="button" onClick={startOver}>{t('Start a new appeal')}</button>
              <button type="button" className="link-button" onClick={() => setAskStartOver(false)}>{t('Keep this appeal')}</button>
            </div>
          )}
          {writing && !letter && <Writing seconds={seconds} />}
        </section>
      )}

      {/* Writing it again (US 5.4.4): the progress above the letter; an error next to the button (Bug AB#640). */}
      {step === 'result' && letter && writing && <Writing seconds={seconds} />}

      {step === 'result' && writing && draft && (
        <section aria-label={t('Letter being written')} className="appeal-letter">
          <h2>{t('Appeal letter')}</h2>
          <div dir="auto" className="sent-text letter-preview" aria-busy="true">
            {draft}
          </div>
        </section>
      )}

      {step === 'result' && letter && (
        // Hidden, not removed, while a new one is written: if that fails, the student's letter is still here.
        <div hidden={writing && Boolean(draft)}>
          <AppealLetter
            key={letter.letter}
            letter={letter.letter}
            blanks={letter.blanks}
            filled={filled}
            onFill={(values) => setFilled((before) => ({ ...before, ...values }))}
            tone={tone}
            onToneChange={setTone}
            onRewrite={writeLetter}
            writing={writing}
            rewriteError={letterError}
          />
        </div>
      )}
    </div>
  )
}

/**
 * The analysis, a paragraph per line, each in its own direction: a Hebrew line right to left, an
 * English one left to right, whatever the app's language (Bug AB#640). Headings ("המלצה:") are bold.
 */
function Analysis({ text }) {
  const lines = text.split('\n')
  return (
    <div className="sent-text analysis">
      {lines.map((line, i) =>
        line.trim() ? (
          <p key={i} dir="auto" className={/^[^.!?]{2,60}:\s*$/.test(line.trim()) ? 'analysis-heading' : undefined}>
            {line}
          </p>
        ) : (
          <br key={i} />
        ),
      )}
    </div>
  )
}

function Writing({ seconds }) {
  return (
    <p className="status" role="status">
      {t('Writing the letter…')}<span aria-hidden="true"> {t('{n} s', { n: seconds })}</span>
    </p>
  )
}

function Field({ id, label, error, children }) {
  return (
    <div className="appeal-field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error && <p id={`${id}-error`} className="error-text" role="alert">{error}</p>}
    </div>
  )
}

function MarkedText({ id, label, hint, limit, text, ranges, sentLength, error, onTextChange, onRangesChange }) {
  return (
    <div className="appeal-field">
      <TextMarker
        id={id}
        label={label}
        text={text}
        ranges={ranges}
        // No maxLength (Bug AB#640): the browser would cut a long paste without a word. The whole text
        // stays, the counter turns red, and Review says how long it is and what the limit is.
        onTextChange={onTextChange}
        onRangesChange={onRangesChange}
      />
      {hint && <p className="hint">{t(hint)}</p>}
      <p className={`hint ${sentLength > limit ? 'error-text' : ''}`}>
        {t('{n} / {max} characters', { n: sentLength.toLocaleString('en'), max: limit.toLocaleString('en') })}
      </p>
      {error && <p id={`${id}-error`} className="error-text" role="alert">{error}</p>}
    </div>
  )
}
