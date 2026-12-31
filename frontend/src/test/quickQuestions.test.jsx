// User Story 5.3.5 (AB#572), task 576: quick questions in the chat without AI.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ChatPanel, { QUICK_QUESTIONS, STORAGE_KEY } from '../components/ChatPanel'

function stubFetch(...responses) {
  const fn = vi.fn(async () => responses.shift())
  vi.stubGlobal('fetch', fn)
  return fn
}

const ok = (body) => ({ ok: true, status: 200, json: async () => body })

async function openChat(props = {}) {
  const user = userEvent.setup()
  render(<ChatPanel token="tok" {...props} />)
  await user.click(screen.getByRole('button', { name: 'Open the study assistant' }))
  return user
}

const conversation = () => screen.getByRole('list', { name: 'Conversation' })
const quick = () => screen.getByRole('group', { name: 'Quick questions' })

beforeEach(() => sessionStorage.clear())
afterEach(() => vi.unstubAllGlobals())

describe('Quick questions', () => {
  it('shows the four buttons', async () => {
    await openChat()
    expect(within(quick()).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Next assignment', 'This week', 'This month', 'Overdue',
    ])
    expect(QUICK_QUESTIONS.map((q) => q.key)).toEqual(['next', 'week', 'month', 'overdue'])
  })

  it('asks GET /api/chat/quick with my token, not the AI chat', async () => {
    const fetch = stubFetch(ok({ question: "What's overdue?", reply: 'Nothing is overdue. 🎉', count: 0 }))
    const user = await openChat()
    await user.click(within(quick()).getByRole('button', { name: 'Overdue' }))
    await screen.findByText('Nothing is overdue. 🎉')
    const [url, options] = fetch.mock.calls[0]
    expect(url).toMatch(/\/api\/chat\/quick\?q=overdue$/)
    expect(options.headers.Authorization).toBe('Bearer tok')
    expect(options.method).toBeUndefined() // a GET, never POST /api/chat
  })

  it('adds the question and the answer to the conversation and keeps them', async () => {
    stubFetch(ok({ question: "What's due this week?", reply: '1 task due in the next 7 days:\n\n- **Algorithms**: HW 3, due Tue 8 Dec, 23:59', count: 1 }))
    const user = await openChat()
    await user.click(within(quick()).getByRole('button', { name: 'This week' }))
    expect(await within(conversation()).findByText("What's due this week?")).toBeInTheDocument()
    expect(await within(conversation()).findByText('Algorithms')).toBeInTheDocument() // the Markdown is rendered
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY))
    expect(saved.map((m) => m.role)).toEqual(['user', 'assistant'])
  })

  it('then a typed follow-up sends the quick answer along to the assistant', async () => {
    const fetch = stubFetch(
      ok({ question: "What's my next assignment?", reply: 'Your next assignment:\n\n- HW 3', count: 1 }),
      ok({ reply: 'Start with the first exercise.' }),
    )
    const user = await openChat()
    await user.click(within(quick()).getByRole('button', { name: 'Next assignment' }))
    await within(conversation()).findByText("What's my next assignment?")
    await user.type(screen.getByLabelText('Your question'), 'How should I start it?')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText('Start with the first exercise.')
    const sent = JSON.parse(fetch.mock.calls[1][1].body).messages
    expect(sent.map((m) => m.content)).toEqual(["What's my next assignment?", 'Your next assignment:\n\n- HW 3', 'How should I start it?'])
  })

  it('disables the buttons while an answer is loading', async () => {
    let release
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { release = resolve })))
    const user = await openChat()
    await user.click(within(quick()).getByRole('button', { name: 'This month' }))
    within(quick()).getAllByRole('button').forEach((b) => expect(b).toBeDisabled())
    release(ok({ question: "What's due this month?", reply: 'Nothing is due in the next 30 days. 🎉', count: 0 }))
    await screen.findByText('Nothing is due in the next 30 days. 🎉')
    expect(screen.queryByRole('group', { name: 'Quick questions' })).not.toBeInTheDocument()
  })

  it('shows them only before the first message, and again in a new chat (US 4.1.8)', async () => {
    stubFetch(ok({ reply: 'Start with the first exercise.' }))
    const user = await openChat()
    await user.type(screen.getByLabelText('Your question'), 'How should I start?')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText('Start with the first exercise.')
    expect(screen.queryByRole('group', { name: 'Quick questions' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'New chat' }))
    within(quick()).getAllByRole('button').forEach((b) => expect(b).toBeEnabled())
  })

  it('does not put the cursor in the text box when an answer arrives (US 4.1.8)', async () => {
    stubFetch(ok({ reply: 'Start with the first exercise.' }))
    const user = await openChat()
    const box = screen.getByLabelText('Your question')
    expect(box).toHaveFocus() // when it opens on a computer
    await user.type(box, 'How should I start?')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText('Start with the first exercise.')
    expect(box).toBeEnabled()
    expect(box).not.toHaveFocus()
  })

  it('shows an error and adds nothing when it fails', async () => {
    stubFetch({ ok: false, status: 500, json: async () => ({}) })
    const user = await openChat()
    await user.click(within(quick()).getByRole('button', { name: 'Overdue' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your tasks')
    expect(within(conversation()).queryByText("What's overdue?")).not.toBeInTheDocument()
  })

  it('says to wait when there were too many at once', async () => {
    stubFetch({ ok: false, status: 429, json: async () => ({}) })
    const user = await openChat()
    await user.click(within(quick()).getByRole('button', { name: 'Overdue' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('wait a moment')
  })

  it('signs out when the login expired', async () => {
    stubFetch({ ok: false, status: 401, json: async () => ({}) })
    const onUnauthorized = vi.fn()
    const user = await openChat({ onUnauthorized })
    await user.click(within(quick()).getByRole('button', { name: 'Overdue' }))
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalled())
  })
})
