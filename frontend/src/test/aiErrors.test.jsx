// User Story 5.1.3 (AB#37), task 126: timeouts and failures of the AI show a clear message and a
// way to try again, instead of a spinner that never ends.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AI_TIMEOUT_MESSAGE, AI_TIMEOUT_MS, analyzeAppeal, sendChat } from '../api'
import ChatPanel from '../components/ChatPanel'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

// A fetch that never answers, but rejects like the browser does when its signal is aborted.
function hangingFetch() {
  const fn = vi.fn(
    (url, init) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      }),
  )
  vi.stubGlobal('fetch', fn)
  return fn
}

describe('the AI calls give up after a while', () => {
  it('the chat stops waiting after AI_TIMEOUT_MS with a retryable message', async () => {
    vi.useFakeTimers()
    const fn = hangingFetch()
    const result = sendChat('tok', [{ role: 'user', content: 'Hi' }]).catch((e) => e)
    await vi.advanceTimersByTimeAsync(AI_TIMEOUT_MS - 1)
    expect(fn.mock.calls[0][1].signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    const error = await result
    expect(error.message).toBe(AI_TIMEOUT_MESSAGE)
    expect(error.retryable).toBe(true)
  })

  it('the appeal analysis has the same limit', async () => {
    vi.useFakeTimers()
    hangingFetch()
    const result = analyzeAppeal('tok', { confirmed: true }).catch((e) => e)
    await vi.advanceTimersByTimeAsync(AI_TIMEOUT_MS)
    expect((await result).message).toBe(AI_TIMEOUT_MESSAGE)
  })

  it('a lost connection is retryable too, a 503 is, other errors are not', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    const offline = await sendChat('tok', []).catch((e) => e)
    expect(offline.retryable).toBe(true)
    expect(offline.message).toMatch(/Could not reach the server/)

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503, json: async () => ({ detail: 'The assistant is busy right now. Please try again in a minute.' }) }))
    const busy = await sendChat('tok', []).catch((e) => e)
    expect(busy.retryable).toBe(true)
    expect(busy.message).toBe('The assistant is busy right now. Please try again in a minute.')

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 422, json: async () => ({}) }))
    expect((await sendChat('tok', []).catch((e) => e)).retryable).toBe(false)
  })
})

describe('ChatPanel: Try again', () => {
  it('sends the same question again after the assistant was busy', async () => {
    const answers = [
      { ok: false, status: 503, json: async () => ({ detail: 'The assistant is busy right now. Please try again in a minute.' }) },
      { ok: true, status: 200, headers: new Headers(), json: async () => ({ reply: 'Your next deadline is HW 3.' }) },
    ]
    const fn = vi.fn(async () => answers.shift())
    vi.stubGlobal('fetch', fn)
    const user = userEvent.setup()
    render(<ChatPanel token="tok" />)
    await user.click(screen.getByRole('button', { name: 'Open the study assistant' }))
    await user.type(screen.getByRole('textbox'), "What's next?")
    await user.keyboard('{Enter}')

    expect(await screen.findByRole('alert')).toHaveTextContent('busy right now')
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByText('Your next deadline is HW 3.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    const sent = JSON.parse(fn.mock.calls[1][1].body).messages
    expect(sent.at(-1)).toEqual({ role: 'user', content: "What's next?" })
  })

  it('offers no Try again when trying again would not help', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 429, headers: new Headers({ 'X-AI-Requests-Remaining': '0' }), json: async () => ({ detail: "You've used your AI requests for today." }) }))
    const user = userEvent.setup()
    render(<ChatPanel token="tok" />)
    await user.click(screen.getByRole('button', { name: 'Open the study assistant' }))
    await user.type(screen.getByRole('textbox'), 'Hi')
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('AI requests for today')
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
  })
})
