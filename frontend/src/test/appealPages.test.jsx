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
  await user.type(screen.getByLabelText('Why I think I deserve the points'), 'See page 2.')
}

const fileInput = () => document.querySelector('input[type="file"]')
const pdf = (name) => new File(['%PDF'], name, { type: 'application/pdf' })

/**
 * Attach a two-page file through the embedded marking screen. The pages are confirmed once, on the
 * appeal's own review step (Bug AB#640), so Continue goes straight back to the form.
 */
async function attachTwoPages(user) {
  await user.click(screen.getByRole('button', { name: 'Attach exam pages' }))
  await screen.findByRole('heading', { name: 'Attach exam pages' })
  await user.upload(fileInput(), pdf('dana_cohen_exam.pdf'))
  await screen.findByAltText('Page 1')
  await user.click(screen.getByRole('button', { name: 'Continue' }))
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
    expect(screen.getByLabelText('Why I think I deserve the points')).toHaveValue('See page 2.') // the texts were kept

    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    const review = screen.getByRole('region', { name: 'Review before sending' })
    expect(within(review).getAllByRole('img').map((img) => img.getAttribute('src'))).toEqual(['blob:flat-1', 'blob:flat-2'])
    expect(api.appealCalls()).toHaveLength(0) // nothing sent before the confirmation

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
    expect(releaseFlattened.mock.calls[0][0].map((page) => page.url)).toEqual(['blob:flat-1', 'blob:flat-2'])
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

describe('Exam pages, Bug AB#640', () => {
  it('asks for the responsibility statement once: on the review step, not when attaching', async () => {
    mockApi()
    const user = userEvent.setup()
    renderPage()
    await user.click(screen.getByRole('button', { name: 'Attach exam pages' }))
    await user.upload(fileInput(), pdf('exam.pdf'))
    await screen.findByAltText('Page 1')
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByRole('region', { name: 'Exam pages' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirm these pages' })).not.toBeInTheDocument()
  })

  it('another file adds its pages instead of replacing the first, and lists the files without sending their names', async () => {
    mockApi()
    const user = userEvent.setup()
    renderPage()
    await user.click(screen.getByRole('button', { name: 'Attach exam pages' }))
    await user.upload(fileInput(), pdf('questions.pdf'))
    await screen.findByText('Page 1 of 2')
    loadPages.mockResolvedValueOnce([original(3)])
    await user.upload(fileInput(), pdf('my_answer.pdf'))
    expect(await screen.findByText('Page 3 of 3')).toBeInTheDocument() // the new page is shown
    const files = screen.getByRole('list', { name: 'Chosen files' })
    expect(files).toHaveTextContent('questions.pdf · 2 pages')
    expect(files).toHaveTextContent('my_answer.pdf · 1 page')
    expect(screen.queryByText('No file chosen')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByRole('region', { name: 'Exam pages' })
    const sent = flattenPages.mock.calls[0][0]
    expect(sent.map((p) => p.url)).toEqual(['blob:orig-1', 'blob:orig-2', 'blob:orig-3'])
    expect(JSON.stringify(sent)).not.toMatch(/questions|my_answer/) // the names stay on this screen
  })

  it('a page that is not needed can be removed, and is not sent', async () => {
    mockApi()
    const user = userEvent.setup()
    renderPage()
    await user.click(screen.getByRole('button', { name: 'Attach exam pages' }))
    await user.upload(fileInput(), pdf('exam.pdf'))
    await screen.findByText('Page 1 of 2')
    await user.click(screen.getByRole('button', { name: 'Remove this page (it will not be sent)' }))
    expect(screen.getByText('Page 1 of 1')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByRole('region', { name: 'Exam pages' })
    expect(flattenPages.mock.calls[0][0].map((p) => p.url)).toEqual(['blob:orig-2'])
  })

  it('with the pages, an empty comments or answer field is not shown on the review (review of PR 154)', async () => {
    mockApi()
    const user = userEvent.setup()
    renderPage()
    await user.type(screen.getByLabelText('Course'), 'Data Structures')
    await user.type(screen.getByLabelText('Assignment or exam'), 'Midterm')
    await user.type(screen.getByLabelText('Why I think I deserve the points'), 'See page 2.')
    await attachTwoPages(user)
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    const sent = document.querySelector('.appeal-sent')
    expect([...sent.querySelectorAll('dt')].map((dt) => dt.textContent)).toEqual([
      'Course', 'Assignment', 'Why I think I deserve the points',
    ])
    expect([...sent.querySelectorAll('dd')].map((dd) => dd.textContent)).toEqual(['Data Structures', 'Midterm', 'See page 2.'])
  })

  it('a page can be removed from the attached pages on the form, and does not come back on "Edit or add pages"', async () => {
    mockApi()
    const user = userEvent.setup()
    renderPage()
    await attachTwoPages(user)
    releaseFlattened.mockClear()
    await user.click(screen.getByRole('button', { name: 'Remove page 1' })) // × removes it at once
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    const attached = screen.getByRole('region', { name: 'Exam pages' })
    expect(within(attached).getAllByRole('img').map((img) => img.getAttribute('src'))).toEqual(['blob:flat-2'])
    expect(releaseFlattened).toHaveBeenCalledWith([expect.objectContaining({ url: 'blob:flat-1' })])
    await user.click(screen.getByRole('button', { name: 'Edit or add pages' }))
    expect(await screen.findByText('Page 1 of 1')).toBeInTheDocument() // taken off the marking screen too
  })

  it('a page can be removed on the review step, where all the pages are seen, and is not sent', async () => {
    const api = mockApi()
    const user = userEvent.setup()
    renderPage()
    await fillTexts(user)
    await attachTwoPages(user)
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    const review = screen.getByRole('region', { name: 'Review before sending' })
    await user.click(within(review).getByRole('button', { name: 'Remove page 2' }))
    expect(within(review).getAllByRole('img').map((img) => img.getAttribute('src'))).toEqual(['blob:flat-1'])
    // The last page can't be removed here: that would be a different appeal (text only).
    expect(within(review).queryByRole('button', { name: /Remove page/ })).not.toBeInTheDocument()
    await user.click(within(review).getByRole('checkbox'))
    await user.click(within(review).getByRole('button', { name: 'Send for analysis' }))
    await screen.findByText('Ground 1: page 2 shows the proof.')
    expect(JSON.parse(api.appealCalls()[0][1].body).pages.map((x) => atob(x))).toEqual(['png-1'])
  })

  it('removing the last attached page on the form removes the pages', async () => {
    mockApi()
    loadPages.mockResolvedValueOnce([original(1)])
    const user = userEvent.setup()
    renderPage()
    await attachTwoPages(user) // one page here
    await user.click(screen.getByRole('button', { name: 'Remove page 1' }))
    expect(screen.getByRole('button', { name: 'Attach exam pages' })).toBeInTheDocument()
  })

  it('a page opens large when clicked, and "Keep the page" keeps it', async () => {
    mockApi()
    const user = userEvent.setup()
    renderPage()
    await attachTwoPages(user)
    await user.click(screen.getByRole('button', { name: 'Attached page 2 of 2' }))
    const preview = screen.getByRole('dialog', { name: 'Page 2' })
    await user.click(within(preview).getByRole('button', { name: 'Keep the page' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Exam pages' })).getAllByRole('img')).toHaveLength(2)
    await user.click(screen.getByRole('button', { name: 'Attached page 1 of 2' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    // From the large view the page can be removed too.
    await user.click(screen.getByRole('button', { name: 'Attached page 1 of 2' }))
    const large = screen.getByRole('dialog', { name: 'Page 1' })
    expect(within(large).getByRole('img')).toHaveAttribute('src', 'blob:flat-1')
    await user.click(within(large).getByRole('button', { name: 'Remove the page' }))
    expect(within(screen.getByRole('region', { name: 'Exam pages' })).getAllByRole('img').map((img) => img.getAttribute('src'))).toEqual(['blob:flat-2'])
  })

  it('on the review step a page opens large when clicked', async () => {
    mockApi()
    const user = userEvent.setup()
    renderPage()
    await fillTexts(user)
    await attachTwoPages(user)
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    await user.click(screen.getByRole('button', { name: 'Page 2 of 2, as it will be sent' }))
    const large = screen.getByRole('dialog', { name: 'Page 2' })
    await user.click(within(large).getByRole('button', { name: 'Keep the page' }))
    expect(within(screen.getByRole('region', { name: 'Review before sending' })).getAllByRole('img')).toHaveLength(2)
  })

  it('"Edit or add pages" comes back to the same pages', async () => {
    mockApi()
    const user = userEvent.setup()
    renderPage()
    await attachTwoPages(user)
    await user.click(screen.getByRole('button', { name: 'Edit or add pages' }))
    expect(await screen.findByText('Page 1 of 2')).toBeInTheDocument()
    expect(loadPages).toHaveBeenCalledTimes(1) // not chosen again
  })

  it('with pages attached, the comments and the answer are optional, and old errors are cleared', async () => {
    const api = mockApi()
    const user = userEvent.setup()
    renderPage()
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    expect(screen.getAllByRole('alert').length).toBe(4) // all four are required without pages
    await attachTwoPages(user)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.type(screen.getByLabelText('Course'), 'Infi 1')
    await user.type(screen.getByLabelText('Assignment or exam'), 'Exercise 5')
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    const review = screen.getByRole('region', { name: 'Review before sending' })
    await user.click(within(review).getByRole('checkbox'))
    await user.click(within(review).getByRole('button', { name: 'Send for analysis' }))
    await screen.findByText('Ground 1: page 2 shows the proof.')
    expect(JSON.parse(api.appealCalls()[0][1].body)).toMatchObject({ grader_comments: '', my_answer: '' })
  })

  it('still asks for the course and the assignment with pages attached', async () => {
    mockApi()
    const user = userEvent.setup()
    renderPage()
    await attachTwoPages(user)
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual([
      'Please fill in the course.', 'Please fill in the assignment.',
    ])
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
