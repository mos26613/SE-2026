// User Story 5.1.2 (AB#36), task 122: the daily AI quota in the chat and the appeal calls.
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { aiRequestsLeft, analyzeAppeal, sendChat } from '../api'
import ChatPanel from '../components/ChatPanel'

const QUOTA_MESSAGE = "You've used your 30 AI requests for today. They reset at midnight. The quick questions in a new chat still work."

function response(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => body,
  }
}

function stubFetch(...responses) {
  const fn = vi.fn(async () => responses.shift())
  vi.stubGlobal('fetch', fn)
  return fn
}

async function askInChat(question = 'What is due this week?') {
  const user = userEvent.setup()
  render(<ChatPanel token="tok" />)
  await user.click(screen.getByRole('button', { name: 'Open the study assistant' }))
  await user.type(screen.getByLabelText('Your question'), question)
  await user.click(screen.getByRole('button', { name: 'Send' }))
  return user
}

beforeEach(() => sessionStorage.clear())
afterEach(() => vi.unstubAllGlobals())

describe('aiRequestsLeft', () => {
  it('reads the header, or null when there is none', () => {
    expect(aiRequestsLeft(response(200, {}, { 'X-AI-Requests-Remaining': '4' }))).toBe(4)
    expect(aiRequestsLeft(response(200, {}))).toBeNull()
    expect(aiRequestsLeft({ headers: undefined })).toBeNull()
  })
})

describe('sendChat and the quota', () => {
  it('passes on how many requests are left', async () => {
    stubFetch(response(200, { reply: 'ok' }, { 'X-AI-Requests-Remaining': '12' }))
    const onRequestsLeft = vi.fn()
    expect(await sendChat('tok', [{ role: 'user', content: 'hi' }], { onRequestsLeft })).toBe('ok')
    expect(onRequestsLeft).toHaveBeenCalledWith(12)
  })

  it('shows the server message when the day is used up', async () => {
    stubFetch(response(429, { detail: QUOTA_MESSAGE }, { 'X-AI-Requests-Remaining': '0' }))
    const onRequestsLeft = vi.fn()
    await expect(sendChat('tok', [{ role: 'user', content: 'hi' }], { onRequestsLeft })).rejects.toMatchObject({
      status: 429,
      message: QUOTA_MESSAGE,
    })
    expect(onRequestsLeft).toHaveBeenCalledWith(0)
  })

  it('shows the per-minute message too', async () => {
    stubFetch(response(429, { detail: 'Too many requests. Please wait 20 seconds and try again.' }))
    await expect(sendChat('tok', [{ role: 'user', content: 'hi' }])).rejects.toThrow('Please wait 20 seconds')
  })
})

describe('the appeal calls and the quota', () => {
  it('show the quota message', async () => {
    stubFetch(response(429, { detail: QUOTA_MESSAGE }, { 'X-AI-Requests-Remaining': '0' }))
    await expect(analyzeAppeal('tok', { confirmed: true })).rejects.toThrow(QUOTA_MESSAGE)
  })
})

describe('ChatPanel and the quota', () => {
  it('says nothing while plenty are left', async () => {
    stubFetch(response(200, { reply: 'Homework 3.' }, { 'X-AI-Requests-Remaining': '20' }))
    await askInChat()
    await screen.findByText('Homework 3.')
    expect(screen.queryByText(/left today/)).not.toBeInTheDocument()
  })

  it('says how many are left from 5 down', async () => {
    stubFetch(response(200, { reply: 'Homework 3.' }, { 'X-AI-Requests-Remaining': '1' }))
    await askInChat()
    expect(await screen.findByText('1 AI request left today.')).toBeInTheDocument()
  })

  it('over the quota shows the message and gives the question back', async () => {
    stubFetch(response(429, { detail: QUOTA_MESSAGE }, { 'X-AI-Requests-Remaining': '0' }))
    await askInChat('Explain recursion')
    expect(await screen.findByRole('alert')).toHaveTextContent(QUOTA_MESSAGE)
    expect(screen.getByLabelText('Your question')).toHaveValue('Explain recursion')
    const conversation = screen.getByRole('list', { name: 'Conversation' })
    expect(within(conversation).queryByText('Explain recursion')).not.toBeInTheDocument()
  })

  it('the quick questions still work after that', async () => {
    stubFetch(
      response(429, { detail: QUOTA_MESSAGE }, { 'X-AI-Requests-Remaining': '0' }),
      response(200, { question: "What's overdue?", reply: 'Nothing is overdue. 🎉', count: 0 }),
    )
    const user = await askInChat()
    await screen.findByRole('alert')
    await user.click(within(screen.getByRole('group', { name: 'Quick questions' })).getByRole('button', { name: 'Overdue' }))
    expect(await screen.findByText('Nothing is overdue. 🎉')).toBeInTheDocument()
    expect(screen.getByText('No AI requests left today. The quick questions still work in a new chat.')).toBeInTheDocument()
  })
})
