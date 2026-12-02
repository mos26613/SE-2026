import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { analyzeAppeal, fetchTasks, writeAppealLetter } from '../api'
import AppealLetter from '../components/AppealLetter'
import TextMarker from '../components/TextMarker'
import { LIMITS, validateAppeal } from '../appeal/validate'
import { redactText } from '../redaction/marks'
import { supabase } from '../supabase'

/**
 * User Story 5.4.1 (AB#47): submit the grader's comments and my answer, so the assistant can
 * look for grounds for an appeal.
 *
 * Three steps, and nothing leaves the browser before the last one:
 *   1. form    the course, the assignment, and the two pasted texts. In each text the student
 *              marks what must not be sent (the marking box from US 5.2.1); marked parts become
 *              [הוסתר]. Required fields and lengths are checked on "Review" (task 164).
 *   2. review  exactly what will be sent, a confirmation box, and Send (task 165). Until the
 *              shared confirm screen (US 5.2.3, AB#562) exists, this step is that confirmation.
 *   3. result  the possible grounds for an appeal, and on request the formal letter (US 5.4.2,
 *              AB#48), written from the same confirmed text. Its blanks for names, ID and date
 *              are filled in on the page and never sent.
 */
const EMPTY = { course: '', assignment: '', graderComments: '', myAnswer: '' }

export default function AppealPage({ token }) {
  const navigate = useNavigate()
  const [step, setStep] = useState('form')
  const [fields, setFields] = useState(EMPTY)
  const [ranges, setRanges] = useState({ graderComments: [], myAnswer: [] })
  const [errors, setErrors] = useState({})
  const [confirmed, setConfirmed] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [analysis, setAnalysis] = useState('')
  const [tasks, setTasks] = useState([])
  const [letter, setLetter] = useState(null) // { letter, blanks }
  const [writing, setWriting] = useState(false)
  const [letterError, setLetterError] = useState('')

  // Suggestions from the student's synced tasks. Only a convenience: if this fails, the fields
  // are plain text boxes.
  useEffect(() => {
    let active = true
    fetchTasks(token)
      .then((list) => active && setTasks(list))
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
    const found = validateAppeal(outgoing)
    setErrors(found)
    if (Object.keys(found).length > 0) {
      document.getElementById(`appeal-${Object.keys(found)[0]}`)?.focus()
      return
    }
    setConfirmed(false)
    setSendError('')
    setStep('review')
  }

  async function send() {
    if (!confirmed || sending) return
    setSending(true)
    setSendError('')
    try {
      const text = await analyzeAppeal(token, {
        course: outgoing.course,
        assignment: outgoing.assignment,
        grader_comments: outgoing.graderComments,
        my_answer: outgoing.myAnswer,
      })
      setAnalysis(text)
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

  // The same confirmed text as the analysis, plus the analysis, so the letter argues the same grounds.
  async function writeLetter() {
    if (writing) return
    setWriting(true)
    setLetterError('')
    try {
      setLetter(
        await writeAppealLetter(token, {
          course: outgoing.course,
          assignment: outgoing.assignment,
          grader_comments: outgoing.graderComments,
          my_answer: outgoing.myAnswer,
          analysis,
        }),
      )
    } catch (err) {
      if (await signOutIfExpired(err)) return
      setLetterError(err.message)
    } finally {
      setWriting(false)
    }
  }

  async function signOutIfExpired(err) {
    if (err.status !== 401) return false
    await supabase.auth.signOut()
    navigate('/login', { replace: true })
    return true
  }

  function startOver() {
    setFields(EMPTY)
    setRanges({ graderComments: [], myAnswer: [] })
    setErrors({})
    setAnalysis('')
    setLetter(null)
    setLetterError('')
    setStep('form')
  }

  return (
    <div className="dashboard appeal">
      <header className="dashboard-header">
        <h1>Appeal a grade</h1>
        <Link to="/">Back to my tasks</Link>
      </header>

      {step === 'form' && (
        <form onSubmit={review} noValidate aria-label="Appeal details">
          <p className="summary">
            Paste the grader's comments and your answer. Mark anything that must not be sent to the AI
            (names, ID numbers, emails): it becomes [הוסתר]. Nothing is sent until you review and confirm.
          </p>

          <div className="appeal-row">
            <Field id="appeal-course" label="Course" error={errors.course}>
              <input
                id="appeal-course"
                list="appeal-courses"
                dir="auto"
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
            <Field id="appeal-assignment" label="Assignment or exam" error={errors.assignment}>
              <input
                id="appeal-assignment"
                list="appeal-assignments"
                dir="auto"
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
            label="My answer"
            limit={LIMITS.myAnswer}
            text={fields.myAnswer}
            ranges={ranges.myAnswer}
            sentLength={outgoing.myAnswer.length}
            error={errors.myAnswer}
            onTextChange={(v) => setText('myAnswer', v)}
            onRangesChange={(r) => setRanges((all) => ({ ...all, myAnswer: r }))}
          />

          <div className="marker-footer">
            <span className="summary">Next: check exactly what will be sent.</span>
            <button type="submit">Review before sending</button>
          </div>
        </form>
      )}

      {step === 'review' && (
        <section aria-label="Review before sending" className="appeal-review">
          <h2>This is exactly what will be sent</h2>
          <dl>
            <dt>Course</dt>
            <dd dir="auto">{outgoing.course}</dd>
            <dt>Assignment</dt>
            <dd dir="auto">{outgoing.assignment}</dd>
            <dt>The grader's comments</dt>
            <dd dir="auto" className="sent-text">{outgoing.graderComments}</dd>
            <dt>My answer</dt>
            <dd dir="auto" className="sent-text">{outgoing.myAnswer}</dd>
          </dl>

          <label className="confirm-box">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            I checked this text. It contains nothing I don't want to send to the AI.
          </label>

          {sendError && <p className="error-text" role="alert">{sendError}</p>}

          <div className="marker-footer">
            <button type="button" className="link-button" onClick={() => setStep('form')} disabled={sending}>
              Back to edit
            </button>
            <button type="button" onClick={send} disabled={!confirmed || sending}>
              {sending ? 'Analyzing…' : 'Send for analysis'}
            </button>
          </div>
          {sending && <p className="status" role="status">Looking for grounds for an appeal…</p>}
        </section>
      )}

      {step === 'result' && (
        <section aria-label="Grounds for an appeal" className="appeal-result">
          <h2>Possible grounds for an appeal</h2>
          <p className="hint">
            {outgoing.course} · {outgoing.assignment}. This is a starting point, not a promise: check it against the
            course rules.
          </p>
          <div dir="auto" className="sent-text analysis">{analysis}</div>
          {letterError && <p className="error-text" role="alert">{letterError}</p>}
          <div className="marker-footer">
            <button type="button" className="link-button" onClick={() => setStep('review')} disabled={writing}>Back</button>
            <button type="button" onClick={startOver} disabled={writing}>New appeal</button>
            {!letter && (
              <button type="button" onClick={writeLetter} disabled={writing}>
                {writing ? 'Writing…' : 'Write the appeal letter'}
              </button>
            )}
          </div>
          {writing && <p className="status" role="status">Writing a formal letter from the same text…</p>}
        </section>
      )}

      {step === 'result' && letter && <AppealLetter key={letter.letter} letter={letter.letter} blanks={letter.blanks} />}
    </div>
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

function MarkedText({ id, label, limit, text, ranges, sentLength, error, onTextChange, onRangesChange }) {
  return (
    <div className="appeal-field">
      <TextMarker
        id={id}
        label={label}
        text={text}
        ranges={ranges}
        maxLength={limit}
        onTextChange={onTextChange}
        onRangesChange={onRangesChange}
      />
      <p className={`hint ${sentLength > limit ? 'error-text' : ''}`}>
        {sentLength.toLocaleString('en')} / {limit.toLocaleString('en')} characters
      </p>
      {error && <p id={`${id}-error`} className="error-text" role="alert">{error}</p>}
    </div>
  )
}
