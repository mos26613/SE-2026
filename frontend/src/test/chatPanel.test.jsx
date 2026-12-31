// User Story 5.3.1 (AB#43), task 150: chat window for natural-language questions.
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ChatPanel, { MAX_SENT, STORAGE_KEY, clearChatHistory, recentMessages } from '../components/ChatPanel'
import { loadLanguage, setLanguage } from '../i18n'

// A fetch whose answer we release by hand, so the test can look at the "typing" state.
function deferredFetch() {
  const pending = []
  const fn = vi.fn(() => new Promise((resolve, reject) => pending.push({ resolve, reject })))
  vi.stubGlobal('fetch', fn)
  return {
    fn,
    reply: (text) => pending.shift().resolve({ ok: true, status: 200, json: async () => ({ reply: text }) }),
    fail: (status, body) => pending.shift().resolve({ ok: false, status, json: async () => body }),
    networkError: () => pending.shift().reject(new TypeError('Failed to fetch')),
    sentMessages: (call = -1) => JSON.parse(fn.mock.calls.at(call)[1].body).messages,
  }
}

async function openChat(props = {}) {
  const user = userEvent.setup()
  render(<ChatPanel token="tok" {...props} />)
  await user.click(screen.getByRole('button', { name: 'Open the study assistant' }))
  return user
}

const conversation = () => screen.getByRole('list', { name: 'Conversation' })
const bubbles = () => within(conversation()).queryAllByRole('listitem').filter((li) => li.classList.contains('chat-message') && !li.classList.contains('typing'))

beforeEach(() => sessionStorage.clear())
afterEach(() => vi.unstubAllGlobals())

describe('ChatPanel', () => {
  it('starts closed, opens from the button, and closes again', async () => {
    const user = await openChat()
    expect(screen.getByRole('region', { name: 'Study assistant' })).toBeInTheDocument()
    expect(screen.getByText(/Ask about your assignments/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Close the study assistant' }))
    expect(screen.queryByRole('region', { name: 'Study assistant' })).not.toBeInTheDocument()
  })

  it('shows my question, a typing indicator while waiting, then the reply', async () => {
    const api = deferredFetch()
    const user = await openChat()
    await user.type(screen.getByLabelText('Your question'), 'What is due this week?')
    await user.click(screen.getByRole('button', { name: 'Send' }))

    expect(within(conversation()).getByText('What is due this week?')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('The assistant is typing')
    expect(screen.getByLabelText('Your question')).toBeDisabled()
    expect(screen.getByLabelText('Your question')).toHaveValue('')

    api.reply('Homework 3 in Algorithms, on Thursday.')
    expect(await screen.findByText('Homework 3 in Algorithms, on Thursday.')).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(bubbles().map((b) => b.className)).toEqual(['chat-message user', 'chat-message assistant'])
  })

  it('calls POST /api/chat with my login token', async () => {
    const api = deferredFetch()
    const user = await openChat()
    await user.type(screen.getByLabelText('Your question'), 'Hi{Enter}')
    const [url, init] = api.fn.mock.calls[0]
    expect(url).toMatch(/\/api\/chat$/)
    expect(init.method).toBe('POST')
    expect(init.headers.Authorization).toBe('Bearer tok')
    expect(api.sentMessages()).toEqual([{ role: 'user', content: 'Hi' }])
  })

  it('Enter sends, Shift+Enter adds a new line, and an empty question is not sent', async () => {
    const api = deferredFetch()
    const user = await openChat()
    const input = screen.getByLabelText('Your question')
    await user.type(input, '   {Enter}')
    expect(api.fn).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()

    await user.clear(input)
    await user.type(input, 'line one{Shift>}{Enter}{/Shift}line two')
    expect(input).toHaveValue('line one\nline two')
    await user.keyboard('{Enter}')
    expect(api.sentMessages()).toEqual([{ role: 'user', content: 'line one\nline two' }])
  })

  it('keeps context: every question carries the conversation so far', async () => {
    const api = deferredFetch()
    const user = await openChat()
    await user.type(screen.getByLabelText('Your question'), 'When is the Calculus exam?{Enter}')
    api.reply('On Monday at 9:00.')
    await screen.findByText('On Monday at 9:00.')

    await user.type(screen.getByLabelText('Your question'), 'And where is it?{Enter}')
    expect(api.sentMessages()).toEqual([
      { role: 'user', content: 'When is the Calculus exam?' },
      { role: 'assistant', content: 'On Monday at 9:00.' },
      { role: 'user', content: 'And where is it?' },
    ])
  })

  it('the window sent to the server always starts with a question, even after a long chat', () => {
    // 21 messages ending with a question: the plain last 20 would start with an assistant reply.
    const chat = Array.from({ length: 21 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` }))
    const sent = recentMessages(chat)
    expect(sent[0].role).toBe('user')
    expect(sent).toHaveLength(MAX_SENT - 1)
    expect(sent.at(-1)).toEqual({ role: 'user', content: 'm20' })
    expect(recentMessages(chat.slice(0, 3))).toEqual(chat.slice(0, 3))
  })

  it('reminds me not to type personal details', async () => {
    await openChat()
    expect(screen.getByText(/Don't type personal details/)).toBeInTheDocument()
  })

  it(`sends at most the last ${MAX_SENT} messages`, async () => {
    const long = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` }))
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(long))
    const api = deferredFetch()
    const user = await openChat()
    await user.type(screen.getByLabelText('Your question'), 'latest{Enter}')
    const sent = api.sentMessages()
    expect(sent).toHaveLength(MAX_SENT - 1) // the 20th from the end is a reply, so it is left out
    expect(sent[0].role).toBe('user')
    expect(sent.at(-1)).toEqual({ role: 'user', content: 'latest' })
  })

  it('keeps the conversation for the session: it survives a reload of the page', async () => {
    const api = deferredFetch()
    const user = await openChat()
    await user.type(screen.getByLabelText('Your question'), 'Hello{Enter}')
    api.reply('Hi! How can I help?')
    await screen.findByText('Hi! How can I help?')

    // A reload: the component starts again from sessionStorage.
    document.body.innerHTML = ''
    await openChat()
    expect(within(conversation()).getByText('Hello')).toBeInTheDocument()
    expect(within(conversation()).getByText('Hi! How can I help?')).toBeInTheDocument()
  })

  it('"New chat" and clearChatHistory (used on sign out) forget the conversation', async () => {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify([{ role: 'user', content: 'old' }, { role: 'assistant', content: 'reply' }]))
    const user = await openChat()
    expect(bubbles()).toHaveLength(2)
    await user.click(screen.getByRole('button', { name: 'New chat' }))
    expect(bubbles()).toHaveLength(0)
    expect(JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '[]')).toEqual([])

    sessionStorage.setItem(STORAGE_KEY, '[{"role":"user","content":"x"}]')
    clearChatHistory()
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('on an error, shows the server message and gives my question back to retry', async () => {
    const api = deferredFetch()
    const user = await openChat()
    await user.type(screen.getByLabelText('Your question'), 'What is due?{Enter}')
    api.fail(503, { detail: 'The assistant is not available right now.' })

    expect(await screen.findByRole('alert')).toHaveTextContent('The assistant is not available right now.')
    expect(screen.getByLabelText('Your question')).toHaveValue('What is due?')
    expect(bubbles()).toHaveLength(0) // the unanswered question is not left in the history

    await user.keyboard('{Enter}') // send it again
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    api.reply('Homework 3.')
    expect(await screen.findByText('Homework 3.')).toBeInTheDocument()
    expect(api.sentMessages()).toEqual([{ role: 'user', content: 'What is due?' }])
  })

  it('shows a connection message when the server cannot be reached', async () => {
    const api = deferredFetch()
    const user = await openChat()
    await user.type(screen.getByLabelText('Your question'), 'Hi{Enter}')
    api.networkError()
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the server')
  })

  it('an expired login calls onUnauthorized instead of showing an error', async () => {
    const api = deferredFetch()
    const onUnauthorized = vi.fn()
    const user = await openChat({ onUnauthorized })
    await user.type(screen.getByLabelText('Your question'), 'Hi{Enter}')
    api.fail(401, {})
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledOnce())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows Hebrew in the right direction', async () => {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify([{ role: 'user', content: 'מה להגיש השבוע?' }]))
    const user = await openChat()
    expect(within(conversation()).getByText('מה להגיש השבוע?').closest('li')).toHaveAttribute('dir', 'auto')
    // Empty, the box (and its placeholder) follows the page's direction (Bug AB#626); typed text takes its own.
    expect(screen.getByLabelText('Your question')).not.toHaveAttribute('dir')
    await user.type(screen.getByLabelText('Your question'), 'שלום')
    expect(screen.getByLabelText('Your question')).toHaveAttribute('dir', 'auto')
  })
})

describe('ChatPanel formatting (US 5.3.2)', () => {
  it('formats the assistant reply but shows my own message as I typed it', async () => {
    const api = deferredFetch()
    const user = await openChat()
    await user.type(screen.getByLabelText('Your question'), 'what is **this**?{Enter}')
    api.reply('It is **bold** and $x^2$.')
    await screen.findByText('bold')
    expect(screen.getByText('bold').tagName).toBe('STRONG')
    expect(conversation().querySelector('.katex')).not.toBeNull()
    expect(within(conversation()).getByText('what is **this**?')).toBeInTheDocument()
  })
})

// Bug AB#632: the server writes its messages in English; in Hebrew the student reads them in Hebrew.
describe('ChatPanel in Hebrew', () => {
  beforeEach(async () => {
    await loadLanguage('he')
    act(() => setLanguage('he', { remember: false }))
  })
  afterEach(() => act(() => setLanguage('en', { remember: false })))

  it.each([
    [503, 'The assistant is not available right now.', 'העוזר לא זמין כרגע.'],
    [503, 'The assistant could not answer right now. Please try again.', 'העוזר לא הצליח לענות כרגע. אפשר לנסות שוב.'],
    [
      429,
      "You've used your 20 AI requests for today. They reset at midnight. The quick questions in a new chat still work.",
      "נוצלו כל 20 בקשות ה-AI של היום. הן מתחדשות בחצות. השאלות המהירות עדיין עובדות בשיחה חדשה.",
    ],
    [429, 'Too many requests. Please wait 12 seconds and try again.', 'יותר מדי בקשות. כדאי לחכות 12 שניות ולנסות שוב.'],
  ])('a %i with "%s" is shown in Hebrew', async (status, detail, hebrew) => {
    const api = deferredFetch()
    const user = userEvent.setup()
    render(<ChatPanel token="tok" />)
    await user.click(screen.getByRole('button', { name: 'פתיחת העוזר הלימודי' }))
    await user.type(screen.getByLabelText('השאלה שלך'), 'מה צריך להגיש?{Enter}')
    api.fail(status, { detail })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(hebrew)
    expect(alert.textContent).not.toMatch(/[A-Za-z]{3}/) // no English words left (AI is not a word)
  })
})
