// User Story 5.2.3 (AB#562): review exactly what will be sent, and confirm it.
// Tasks: 563 the review screen, 564 the responsibility statement, 565 the confirmation flag,
// 566 nothing is sent without confirmation.
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const loadPages = vi.fn()
vi.mock('../redaction/loadPages', async (importOriginal) => ({
  ...(await importOriginal()),
  loadPages: (...args) => loadPages(...args),
  releasePages: vi.fn(),
}))
const flattenPages = vi.fn()
const releaseFlattened = vi.fn()
vi.mock('../redaction/flatten', async (importOriginal) => ({
  ...(await importOriginal()),
  flattenPages: (...args) => flattenPages(...args),
  releaseFlattened: (...args) => releaseFlattened(...args),
}))

import { analyzeAppeal, NOT_CONFIRMED_MESSAGE, writeAppealLetter } from '../api'
import ConfirmSend, { RESPONSIBILITY_STATEMENT } from '../components/ConfirmSend'
import RedactionPage from '../pages/RedactionPage'

const page = (n) => ({ name: `page-0${n}.png`, type: 'image/png', blob: new Blob(['png']), url: `blob:flat-${n}`, width: 800, height: 1000 })
const FILE = { kind: 'file', pages: [page(1), page(2)] }

beforeEach(() => {
  loadPages.mockReset()
  flattenPages.mockReset()
  releaseFlattened.mockReset()
  flattenPages.mockImplementation(async (pages) => pages.map((_, i) => page(i + 1)))
})
afterEach(() => vi.unstubAllGlobals())

describe('ConfirmSend', () => {
  it('shows exactly the flattened pages that will be sent (task 563)', () => {
    render(<ConfirmSend content={FILE} onConfirm={vi.fn()} onCancel={vi.fn()} />)
    const review = screen.getByRole('region', { name: 'Review before sending' })
    expect(within(review).getByRole('heading', { name: 'This is exactly what will be sent' })).toBeInTheDocument()
    const images = within(review).getAllByRole('img')
    expect(images.map((img) => img.getAttribute('src'))).toEqual(['blob:flat-1', 'blob:flat-2'])
    expect(images[0]).toHaveAccessibleName('Page 1 of 2, as it will be sent')
    // "Page 1", not the neutral file name and the size (Bug AB#640).
    expect(within(review).getAllByRole('figure').map((f) => f.textContent)).toEqual(['Page 1', 'Page 2'])
    expect(review).not.toHaveTextContent('page-01.png')
  })

  it('shows exactly the text that will be sent (task 563)', () => {
    render(<ConfirmSend content={{ kind: 'text', text: 'Grader: [הוסתר] lost 5 points' }} onConfirm={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.getByTestId('sent-text')).toHaveTextContent('Grader: [הוסתר] lost 5 points')
  })

  it('cannot send before the responsibility statement is accepted, then sends the flag (tasks 564, 565, 566)', async () => {
    const onConfirm = vi.fn()
    render(<ConfirmSend content={FILE} sendLabel="Send" onConfirm={onConfirm} onCancel={vi.fn()} />)
    const statement = screen.getByRole('checkbox', { name: RESPONSIBILITY_STATEMENT })
    expect(statement).not.toBeChecked()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Send' })) // even a forced click
    expect(onConfirm).not.toHaveBeenCalled()

    await userEvent.click(statement)
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onConfirm).toHaveBeenCalledWith({ confirmed: true })
  })

  it('cancelling goes back without sending', async () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    render(<ConfirmSend content={FILE} onConfirm={onConfirm} onCancel={onCancel} />)
    await userEvent.click(screen.getByRole('checkbox'))
    await userEvent.click(screen.getByRole('button', { name: 'Back to marking' }))
    expect(onCancel).toHaveBeenCalled()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('locks the buttons while sending and shows an error', () => {
    render(<ConfirmSend content={FILE} sending error="The server is busy." sendingLabel="Sending…" onConfirm={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Sending…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Back to marking' })).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('The server is busy.')
  })
})

describe('the marking screen with the confirm screen', () => {
  const twoPages = [
    { url: 'data:image/png;base64,AAA', width: 800, height: 1000 },
    { url: 'data:image/png;base64,BBB', width: 800, height: 1000 },
  ]

  function drag(x1, y1, x2, y2) {
    const surface = screen.getByTestId('page-surface')
    surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 1000, right: 800, bottom: 1000 })
    fireEvent.pointerDown(surface, { clientX: x1, clientY: y1, button: 0 })
    fireEvent.pointerMove(surface, { clientX: x2, clientY: y2 })
    fireEvent.pointerUp(surface, { clientX: x2, clientY: y2 })
  }

  async function markAndContinue(onSend) {
    loadPages.mockResolvedValue(twoPages)
    render(<MemoryRouter><RedactionPage onSend={onSend} /></MemoryRouter>)
    await userEvent.upload(document.querySelector('input[type="file"]'), new File(['%PDF'], 'dana_cohen.pdf', { type: 'application/pdf' }))
    await screen.findByAltText('Page 1')
    drag(80, 100, 400, 300)
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByRole('region', { name: 'Review before sending' })
  }

  it('cancelling returns to the marking screen with every mark kept, and throws the images away', async () => {
    const onSend = vi.fn()
    await markAndContinue(onSend)
    await userEvent.click(screen.getByRole('button', { name: 'Back to marking' }))

    expect(screen.queryByRole('region', { name: 'Review before sending' })).not.toBeInTheDocument()
    expect(screen.getAllByTestId('redaction-box')).toHaveLength(1)
    expect(screen.getByText('1 area marked')).toBeInTheDocument()
    expect(releaseFlattened).toHaveBeenCalledWith([page(1), page(2)])
    expect(onSend).not.toHaveBeenCalled()
  })

  it('a new review starts unconfirmed', async () => {
    await markAndContinue(vi.fn())
    await userEvent.click(screen.getByRole('checkbox'))
    await userEvent.click(screen.getByRole('button', { name: 'Back to marking' }))
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByRole('checkbox')).not.toBeChecked()
    expect(screen.getByRole('button', { name: 'Confirm these pages' })).toBeDisabled()
  })

  it('without a receiver (the /redact page today) it says nothing was sent', async () => {
    await markAndContinue(undefined)
    await userEvent.click(screen.getByRole('checkbox'))
    await userEvent.click(screen.getByRole('button', { name: 'Confirm these pages' }))
    expect(screen.getByRole('status')).toHaveTextContent('You confirmed these 2 pages. Nothing has been sent yet')
  })
})

describe('the confirmation flag on requests (tasks 565, 566)', () => {
  it('an appeal request without confirmed: true never leaves the browser', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const appeal = { course: 'c', assignment: 'a', grader_comments: 'g', my_answer: 'm' }
    await expect(analyzeAppeal('tok', appeal)).rejects.toThrow(NOT_CONFIRMED_MESSAGE)
    await expect(analyzeAppeal('tok', { ...appeal, confirmed: 'yes' })).rejects.toThrow(NOT_CONFIRMED_MESSAGE)
    await expect(writeAppealLetter('tok', { ...appeal, analysis: 'x' })).rejects.toThrow(NOT_CONFIRMED_MESSAGE)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('with the flag, the request carries confirmed: true', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ analysis: 'ok' }) })
    vi.stubGlobal('fetch', fetch)
    await analyzeAppeal('tok', { course: 'c', assignment: 'a', grader_comments: 'g', my_answer: 'm', confirmed: true })
    expect(JSON.parse(fetch.mock.calls[0][1].body).confirmed).toBe(true)
  })
})
