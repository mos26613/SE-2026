import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import { addReminderToCalendar, askQuickQuestion, createReminder, downloadExport, sendChat } from '../api'
import ProposalCard from './ProposalCard'
import Icon from './Icon'
import { getLanguage, plural, t, useT } from '../i18n'

// The Markdown and math libraries are big: load them only when the first reply is shown.
const AssistantText = lazy(() => import('./AssistantText'))

/**
 * User Story 5.3.1 (AB#43): a chat window for questions about my tasks, in natural language.
 *
 * - The conversation lasts for the browser tab's session (task 149): it is kept in sessionStorage,
 *   so a page reload keeps it, and closing the tab or signing out (clearChatHistory) ends it.
 *   The server stores nothing; the last MAX_SENT messages go with every question.
 * - While the assistant answers, a typing indicator is shown and the input is disabled.
 * - If a question fails, it goes back into the input box so the student can send it again.
 *
 * User Story 5.3.5 (AB#572): quick-question buttons above the input. The backend answers them from
 * the student's own tasks without AI (GET /api/chat/quick), so they are instant and use no AI quota.
 * The question and its answer join the conversation like any other, so a follow-up can refer to them.
 *
 * User Story 5.1.2 (AB#36): typed questions count toward a daily AI quota. When few are left
 * (LOW_QUOTA or fewer), the panel says how many; over the quota the server's message is shown and
 * the question goes back into the input box, like any failed question.
 */
export const STORAGE_KEY = 'taskhub.chat'
export const MAX_SENT = 20 // must match MAX_HISTORY in backend/app/chat.py
export const LOW_QUOTA = 5 // show "N AI requests left today" from this many

// Must match QuickQuestion in backend/app/quick_questions.py.
export const QUICK_QUESTIONS = [
  { key: 'next', label: 'Next assignment' },
  { key: 'week', label: 'This week' },
  { key: 'month', label: 'This month' },
  { key: 'overdue', label: 'Overdue' },
]

// The last MAX_SENT messages, starting with one of the student's: Gemini expects a conversation
// to open with a user turn, and a cut in the middle could leave an assistant message first.
export function recentMessages(conversation, max = MAX_SENT) {
  const recent = conversation.slice(-max).map(({ role, content }) => ({ role, content })) // not the proposals
  const firstQuestion = recent.findIndex((m) => m.role === 'user')
  return firstQuestion > 0 ? recent.slice(firstQuestion) : recent
}

function loadHistory() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY))
    return Array.isArray(saved) ? saved : []
  } catch {
    return []
  }
}

function saveHistory(messages) {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(messages))
  } catch {
    // storage full or blocked: the chat still works for this page view
  }
}

export function clearChatHistory() {
  try {
    sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    // nothing to clear
  }
}

/**
 * On a phone or a tablet the menu bar opens it (US 4.1.7, compact/CompactShell.jsx): then `open` and `onClose`
 * come from there, and there is no corner button. It is a tap there, so the keyboard does not jump up at once.
 */
export default function ChatPanel({ token, onUnauthorized, open: openFromMenu, onClose }) {
  useT()
  const fromMenu = openFromMenu !== undefined
  const [openHere, setOpen] = useState(false)
  const open = fromMenu ? openFromMenu : openHere
  const [messages, setMessages] = useState(loadHistory)
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  // The question that failed and can be sent again as it is (US 5.1.3): no connection, a timeout, busy.
  const [retryable, setRetryable] = useState(false)
  const [requestsLeft, setRequestsLeft] = useState(null)
  const listRef = useRef(null)
  const inputRef = useRef(null)

  useEffect(() => saveHistory(messages), [messages])

  // Keep the newest message in view.
  useEffect(() => {
    const list = listRef.current
    if (list) list.scrollTop = list.scrollHeight
  }, [messages, sending, open])

  // Only when it opens, and never when an answer arrives: the student is reading then (US 4.1.8, AB#674).
  useEffect(() => {
    if (open && !fromMenu) inputRef.current?.focus()
  }, [open, fromMenu])
  // A question that failed is back in the box: on a computer, Enter sends it again.
  useEffect(() => {
    if (error && !fromMenu && inputRef.current?.value) inputRef.current.focus()
  }, [error, fromMenu])

  async function send(event) {
    event?.preventDefault()
    const question = input.trim()
    if (!question || sending) return

    const conversation = [...messages, { role: 'user', content: question }]
    setMessages(conversation)
    setInput('')
    setError('')
    setRetryable(false)
    setSending(true)
    try {
      let proposals = []
      const reply = await sendChat(token, recentMessages(conversation), {
        onRequestsLeft: setRequestsLeft,
        onProposals: (list) => { proposals = list },
      })
      // US 5.3.3: a reminder or an event the assistant prepared is shown under its reply, to confirm.
      const answer = { role: 'assistant', content: reply }
      if (proposals.length) answer.proposals = proposals.map((p) => ({ ...p, state: 'pending' }))
      setMessages([...conversation, answer])
    } catch (err) {
      if (err.status === 401 && onUnauthorized) {
        onUnauthorized()
        return
      }
      // Take the unanswered question out of the history and give it back to the student.
      setMessages(messages)
      setInput(question)
      setError(err.message)
      setRetryable(Boolean(err.retryable))
    } finally {
      setSending(false)
    }
  }

  async function askQuick(key, label) {
    if (sending) return
    setError('')
    setRetryable(false)
    setSending(true)
    try {
      const { question, reply } = await askQuickQuestion(token, key, getLanguage())
      setMessages((current) => [
        ...current,
        { role: 'user', content: question || t(label) },
        { role: 'assistant', content: reply },
      ])
    } catch (err) {
      if (err.status === 401 && onUnauthorized) {
        onUnauthorized()
        return
      }
      setError(err.message)
    } finally {
      setSending(false)
    }
  }

  // US 5.3.3: update one proposal (by message index and proposal id) in the conversation.
  function setProposal(messageIndex, id, changes) {
    setMessages((current) => current.map((m, i) => (i !== messageIndex ? m : {
      ...m,
      proposals: m.proposals.map((p) => (p.id === id ? { ...p, ...changes } : p)),
    })))
  }

  async function confirmProposal(messageIndex, proposal) {
    setProposal(messageIndex, proposal.id, { state: 'saving' })
    try {
      const saved = await createReminder(token, proposal)
      setProposal(messageIndex, proposal.id, { state: 'added', reminderId: saved?.id })
    } catch (err) {
      setProposal(messageIndex, proposal.id, { state: 'pending' })
      if (err.status === 401 && onUnauthorized) {
        onUnauthorized()
        return
      }
      throw err
    }
  }

  // US 4.4.5 (AB#668): the student chose to add the saved reminder to Google Calendar.
  async function addProposalToCalendar(messageIndex, proposal) {
    setProposal(messageIndex, proposal.id, { calendar: 'adding', calendarError: '' })
    try {
      await addReminderToCalendar(token, proposal.reminderId)
      setProposal(messageIndex, proposal.id, { calendar: 'added' })
    } catch (err) {
      if (err.status === 401 && onUnauthorized) {
        onUnauthorized()
        return
      }
      // 409: no Google account, or its access expired. The card offers to connect, or the file.
      setProposal(messageIndex, proposal.id, {
        calendar: err.status === 409 ? 'not-connected' : 'error',
        calendarError: err.message,
      })
    }
  }

  // The calendar file (all upcoming deadlines and reminders), for a student without Google Calendar.
  async function downloadCalendarFile() {
    try {
      const { blob, filename } = await downloadExport(token, 'ics')
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    } catch (err) {
      if (err.status === 401 && onUnauthorized) {
        onUnauthorized()
        return
      }
      throw err
    }
  }

  function onKeyDown(event) {
    // Enter sends, Shift+Enter starts a new line.
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) send(event)
  }

  function newChat() {
    setMessages([])
    setError('')
    setRetryable(false)
    clearChatHistory()
  }

  if (!open && fromMenu) return null
  if (!open) {
    return (
      <button type="button" className="chat-toggle" onClick={() => setOpen(true)} aria-label={t('Open the study assistant')}>
        <Icon name="sparkles" />
        {t('AI Assistant')}
      </button>
    )
  }

  return (
    <section className="chat-panel" aria-label={t('Study assistant')}>
      <header className="chat-header">
        <h2><Icon name="sparkles" />{t('Study assistant')}</h2>
        <div className="chat-actions">
          <button type="button" className="chat-header-button" onClick={newChat} disabled={sending || messages.length === 0}>
            <Icon name="plus" />
            {t('New chat')}
          </button>
          <button type="button" className="chat-header-button chat-close" onClick={() => (fromMenu ? onClose() : setOpen(false))} aria-label={t('Close the study assistant')} title={t('Close')}>
            <Icon name="close" />
          </button>
        </div>
      </header>

      <ol className="chat-messages" ref={listRef} aria-label={t('Conversation')} aria-live="polite">
        {messages.length === 0 && (
          <li className="chat-hint">
            {t('Ask about your assignments and deadlines, for example "What\'s due this week?"')}
            <br />
            {t("Don't type personal details such as your ID number.")}
          </li>
        )}
        {messages.map((m, i) => (
          <li key={i} className={`chat-message ${m.role}`} dir="auto">
            <span className="visually-hidden">{m.role === 'user' ? t('You:') : t('Assistant:')} </span>
            {m.role === 'assistant' ? (
              <Suspense fallback={m.content}>
                <AssistantText text={m.content} />
              </Suspense>
            ) : (
              m.content
            )}
            {m.proposals?.map((p) => (
              <ProposalCard
                key={p.id}
                proposal={p}
                onConfirm={() => confirmProposal(i, p)}
                onCancel={() => setProposal(i, p.id, { state: 'cancelled' })}
                onAddToCalendar={() => addProposalToCalendar(i, p)}
                onDownload={downloadCalendarFile}
              />
            ))}
          </li>
        ))}
        {sending && (
          <li className="chat-message assistant typing" role="status">
            <span className="visually-hidden">{t('The assistant is typing…')}</span>
            <span className="dot" aria-hidden="true" />
            <span className="dot" aria-hidden="true" />
            <span className="dot" aria-hidden="true" />
          </li>
        )}
      </ol>

      {error && (
        <p className="chat-error" role="alert">
          {error}
          {retryable && input.trim() && (
            <>
              {' '}
              <button type="button" className="link-button" onClick={() => send()} disabled={sending}>{t('Try again')}</button>
            </>
          )}
        </p>
      )}
      {requestsLeft !== null && requestsLeft <= LOW_QUOTA && !error && (
        <p className="chat-quota" aria-live="polite">
          {requestsLeft === 0
            ? t('No AI requests left today. The quick questions still work in a new chat.')
            : plural(requestsLeft, '1 AI request left today.', '{n} AI requests left today.')}
        </p>
      )}

      {/* A way to start, so only before the first message; "New chat" brings them back (US 4.1.8, AB#674). */}
      {messages.length === 0 && (
        <div className="chat-quick" role="group" aria-label={t('Quick questions')}>
          {QUICK_QUESTIONS.map(({ key, label }) => (
            <button key={key} type="button" className="chat-quick-button" onClick={() => askQuick(key, label)} disabled={sending}>
              {t(label)}
            </button>
          ))}
        </div>
      )}

      <form className="chat-form" onSubmit={send}>
        <label htmlFor="chat-input" className="visually-hidden">{t('Your question')}</label>
        <textarea
          id="chat-input"
          ref={inputRef}
          dir={input ? 'auto' : undefined} // empty: the placeholder follows the page (Bug AB#626)
          rows={2}
          maxLength={2000}
          placeholder={t('Type a question…')}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          disabled={sending}
        />
        <button type="submit" className="chat-send" disabled={sending || !input.trim()}>
          <Icon name="send" />
          {t('Send')}
        </button>
      </form>
    </section>
  )
}
