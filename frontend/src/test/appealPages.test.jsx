// User Story 5.4.5 (AB#585), task 589: attach the redacted exam pages to the appeal.
// The pages go through the marking, flattening and confirm screens (Feature 5.2) before they reach
// the appeal page, and only the confirmed flattened images are sent, with the texts.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } } }))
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

import AppealPage from '../pages/AppealPage'
import { analyzeAppealWithPages, blobToBase64, MAX_TOTAL_PAGE_BYTES, NOT_CONFIRMED_MESSAGE, TOO_MANY_PAGE_BYTES_MESSAGE } from '../api'

const original = (n) => ({ url: `blob:orig-${n}`, width: 800, height: 1000 })
const flat = (n) => ({ name: `page-0${n}.png`, type: 'image/png', blob: new Blob([`png-${n}`]), url: `blob:flat-${n}`, width: 800, height: 1000 })

function mockApi({ status = 200, body = { analysis: 'Ground 1: page 2 shows the proof.' } } = {}) {
  const fn = vi.fn((url) => {
    if (url.endsWith('/api/tasks')) return Promise.resolve({ ok: true, status: 200, json: async () => [] })
    return Promise.resolve({ ok: status < 400, status, json: async () => body })
  })
  vi.stubGlobal('fetch', fn)
  return { appealCalls: () => fn.mock.calls.filter(([url]) => url.includes('/api/appeals/')) }
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/appeal']}>
      <Routes>
        <Route path="/appeal" element={<AppealPage token="tok" />} />
      </Routes>
    </MemoryRouter>,
  )
}

async function fillTexts(user) {
  await user.type(screen.getByLabelText('Course'), 'Data Structures')
  await user.type(screen.getByLabelText('Assignment or exam'), 'Midterm')
  await user.type(screen.getByLabelText("The grader's comments"), 'Missing proof.')
  await user.type(screen.getByLabelText('My answer'), 'See page 2.')
}

/** Attach a two-page file through the embedded marking and confirm screens. */
async function attachTwoPages(user, { confirm = true } = {}) {
  await user.click(screen.getByRole('button', { name: 'Attach exam pages' }))
  await screen.findByRole('heading', { name: 'Attach exam pages' })
  await user.upload(document.querySelector('input[type="file"]'), new File(['%PDF'], 'dana_cohen_exam.pdf', { type: 'application/pdf' }))
  await screen.findByAltText('Page 1')
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByRole('button', { name: 'Confirm these pages' })
  if (!confirm) return
  await user.click(screen.getByRole('checkbox'))
  await user.click(screen.getByRole('button', { name: 'Confirm these pages' }))
  await screen.findByRole('region', { name: 'Exam pages' })
}

beforeEach(() => {
  vi.clearAllMocks()
  loadPages.mockResolvedValue([original(1), original(2)])
  flattenPages.mockImplementation(async (pages) => pages.map((_, i) => flat(i + 1)))
})
afterEach(() => vi.unstubAllGlobals())

describe('Attach exam pages to the appeal (US 5.4.5)', () => {
  it('the embedded marking screen has no page header and no text tab', async () => {
    mockApi()
    const user = userEvent.setup()
    renderPage()
    await user.click(screen.getByRole('button', { name: 'Attach exam pages' }))
    await screen.findByRole('heading', { name: 'Attach exam pages' })
    expect(screen.queryByRole('heading', { name: 'Hide personal information' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Paste text' })).not.toBeInTheDocument()
  })

  it('cancelling the marking screen attaches nothing', async () => {
    mockApi()
    const user = userEvent.setup()
    renderPage()
    await user.click(screen.getByRole('button', { name: 'Attach exam pages' }))
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Attach exam pages' })).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  it('shows the confirmed flattened pages on the form, then on the review, and sends them with the texts', async () => {
    const api = mockApi()
    const user = userEvent.setup()
    renderPage()
    await fillTexts(user)
    await attachTwoPages(user)

    const attached = screen.getByRole('region', { name: 'Exam pages' })
    expect(within(attached).getAllByRole('img').map((img) => img.getAttribute('src'))).toEqual(['blob:flat-1', 'blob:flat-2'])
    expect(attached).toHaveTextContent('2 pages are attached')
    expect(screen.getByLabelText('My answer')).toHaveValue('See page 2.') // the texts were kept

    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    const review = screen.getByRole('region', { name: 'Review before sending' })
    expect(within(review).getAllByRole('img').map((img) => img.getAttribute('src'))).toEqual(['blob:flat-1', 'blob:flat-2'])
    expect(api.appealCalls()).toHaveLength(0) // nothing sent before the second confirmation

    await user.click(within(review).getByRole('checkbox'))
    await user.click(within(review).getByRole('button', { name: 'Send for analysis' }))
    expect(await screen.findByText('Ground 1: page 2 shows the proof.')).toBeInTheDocument()

    const [[url, init]] = api.appealCalls()
    expect(url).toMatch(/\/api\/appeals\/analyze-with-pages$/)
    const body = JSON.parse(init.body)
    expect(body).toMatchObject({ course: 'Data Structures', my_answer: 'See page 2.', confirmed: true })
    expect(body.pages.map((p) => atob(p))).toEqual(['png-1', 'png-2'])
    expect(init.body).not.toContain('dana_cohen') // the original file name never leaves the browser
  })

  it('without pages the text-only endpoint is used, as before', async () => {
    const api = mockApi()
    const user = userEvent.setup()
    renderPage()
    await fillTexts(user)
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'Send for analysis' }))
    await screen.findByText('Ground 1: page 2 shows the proof.')
    expect(api.appealCalls()[0][0]).toMatch(/\/api\/appeals\/analyze$/)
  })

  it('removing the pages frees them and goes back to text only', async () => {
    mockApi()
    const user = userEvent.setup()
    renderPage()
    await attachTwoPages(user)
    releaseFlattened.mockClear()
    await user.click(screen.getByRole('button', { name: 'Remove the pages' }))
    expect(releaseFlattened).toHaveBeenCalledWith([flat(1), flat(2)])
    expect(screen.getByRole('button', { name: 'Attach exam pages' })).toBeInTheDocument()
  })

  it("shows the server's reason when the pages are refused", async () => {
    mockApi({ status: 422, body: { detail: 'The image still has text or metadata in it. Flatten the pages again and retry.' } })
    const user = userEvent.setup()
    renderPage()
    await fillTexts(user)
    await attachTwoPages(user)
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'Send for analysis' }))
    expect(await screen.findByText(/text or metadata in it/)).toBeInTheDocument()
  })
})

describe('analyzeAppealWithPages', () => {
  it('sends nothing without the confirmation flag', async () => {
    const fn = vi.fn()
    vi.stubGlobal('fetch', fn)
    await expect(analyzeAppealWithPages('tok', { confirmed: false }, [flat(1)])).rejects.toThrow(NOT_CONFIRMED_MESSAGE)
    expect(fn).not.toHaveBeenCalled()
  })

  it('refuses pages over the total size limit before uploading anything', async () => {
    const fn = vi.fn()
    vi.stubGlobal('fetch', fn)
    const big = { blob: { size: MAX_TOTAL_PAGE_BYTES / 2 + 1 } }
    await expect(analyzeAppealWithPages('tok', { confirmed: true }, [big, big])).rejects.toThrow(TOO_MANY_PAGE_BYTES_MESSAGE)
    expect(fn).not.toHaveBeenCalled()
  })

  it('encodes large pages as plain base64', async () => {
    const bytes = new Uint8Array(100_000).map((_, i) => i % 256)
    const encoded = await blobToBase64(new Blob([bytes]))
    expect(Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))).toEqual(bytes)
  })
})
