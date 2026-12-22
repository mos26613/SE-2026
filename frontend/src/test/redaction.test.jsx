// User Story 5.2.1 (AB#552), task AB#556: the marking screen.
// User Story 5.2.2 (AB#557): Continue flattens the marked pages before handing them over.
// User Story 5.2.3 (AB#562): they are handed over only after the student confirms them.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const loadPages = vi.fn()
// A failure is thrown from a plain function, not from the vi.fn, because Vitest reports
// errors that a mock threw even when the code under test caught them.
let failure = null
vi.mock('../redaction/loadPages', async (importOriginal) => ({
  ...(await importOriginal()),
  loadPages: async (...args) => {
    if (failure) throw failure
    return loadPages(...args)
  },
  releasePages: vi.fn(),
}))

// The flattening itself is tested in flatten.test.js; here only what the screen does with it.
const flattenPages = vi.fn()
vi.mock('../redaction/flatten', async (importOriginal) => ({
  ...(await importOriginal()),
  flattenPages: (...args) => flattenPages(...args),
  releaseFlattened: vi.fn(),
}))

import RedactionPage from '../pages/RedactionPage'
import { FlattenError } from '../redaction/flatten'
import { FileNotSupportedError } from '../redaction/loadPages'

const twoPages = [
  { url: 'data:image/png;base64,AAA', width: 800, height: 1000 },
  { url: 'data:image/png;base64,BBB', width: 800, height: 1000 },
]

function renderPage(onSend) {
  return render(<MemoryRouter><RedactionPage onSend={onSend} /></MemoryRouter>)
}

/** On the confirm screen: accept the responsibility statement and confirm. */
async function confirm(name = 'Confirm these pages') {
  await userEvent.click(await screen.findByRole('checkbox'))
  await userEvent.click(screen.getByRole('button', { name }))
}

async function pick(file = new File(['%PDF'], 'dana_cohen_ex3.pdf', { type: 'application/pdf' })) {
  const input = document.querySelector('input[type="file"]')
  await userEvent.upload(input, file)
}

/** Drags from (x1, y1) to (x2, y2) on a page drawn 800 x 1000 px at the top left. */
function drag(x1, y1, x2, y2) {
  const surface = screen.getByTestId('page-surface')
  surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 1000, right: 800, bottom: 1000 })
  fireEvent.pointerDown(surface, { clientX: x1, clientY: y1, button: 0 })
  fireEvent.pointerMove(surface, { clientX: x2, clientY: y2 })
  fireEvent.pointerUp(surface, { clientX: x2, clientY: y2 })
}

const flatPage = (n) => ({
  name: `page-0${n}.png`,
  type: 'image/png',
  blob: new Blob(['png'], { type: 'image/png' }),
  url: `blob:flat-${n}`,
  width: 800,
  height: 1000,
})

beforeEach(() => {
  loadPages.mockReset()
  flattenPages.mockReset()
  flattenPages.mockImplementation(async (pages) => pages.map((_, i) => flatPage(i + 1)))
  failure = null
})

describe('marking a file', () => {
  it('shows the pages of the chosen file and moves between them', async () => {
    loadPages.mockResolvedValue(twoPages)
    renderPage()
    await pick()
    expect(await screen.findByAltText('Page 1')).toBeInTheDocument()
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }))
    expect(screen.getByAltText('Page 2')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled()
  })

  it('draws a mark as an opaque black box where the student dragged', async () => {
    loadPages.mockResolvedValue(twoPages)
    renderPage()
    await pick()
    await screen.findByAltText('Page 1')
    drag(80, 100, 400, 300)
    const box = screen.getByTestId('redaction-box')
    expect(box).toHaveClass('redaction-box')
    expect(box.style.left).toBe('10%')
    expect(box.style.top).toBe('10%')
    expect(box.style.width).toBe('40%')
    expect(box.style.height).toBe('20%')
    expect(screen.getByText('1 area marked')).toBeInTheDocument()
  })

  it('ignores a click that is not a drag', async () => {
    loadPages.mockResolvedValue(twoPages)
    renderPage()
    await pick()
    await screen.findByAltText('Page 1')
    drag(100, 100, 101, 100)
    expect(screen.queryByTestId('redaction-box')).not.toBeInTheDocument()
  })

  it('removes a mark with its × button', async () => {
    loadPages.mockResolvedValue(twoPages)
    renderPage()
    await pick()
    await screen.findByAltText('Page 1')
    drag(80, 100, 400, 300)
    drag(80, 500, 400, 600)
    expect(screen.getAllByTestId('redaction-box')).toHaveLength(2)
    await userEvent.click(screen.getByRole('button', { name: 'Remove mark 1' }))
    expect(screen.getAllByTestId('redaction-box')).toHaveLength(1)
    expect(screen.getByText('1 area marked')).toBeInTheDocument()
  })

  it('keeps marks per page', async () => {
    loadPages.mockResolvedValue(twoPages)
    renderPage()
    await pick()
    await screen.findByAltText('Page 1')
    drag(80, 100, 400, 300)
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }))
    expect(screen.queryByTestId('redaction-box')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Previous page' }))
    expect(screen.getAllByTestId('redaction-box')).toHaveLength(1)
  })

  it('flattens every page with its own marks', async () => {
    loadPages.mockResolvedValue(twoPages)
    renderPage(vi.fn())
    await pick()
    await screen.findByAltText('Page 1')
    drag(80, 100, 400, 300)
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    const [given] = flattenPages.mock.calls[0]
    expect(given).toHaveLength(2)
    expect(given[0].url).toBe(twoPages[0].url)
    expect(given[0].marks).toHaveLength(1)
    const [m] = given[0].marks
    expect(Object.keys(m).sort()).toEqual(['h', 'w', 'x', 'y'])
    expect([m.x, m.y, m.w, m.h].map((n) => Math.round(n * 100))).toEqual([10, 10, 40, 20])
    expect(given[1].marks).toEqual([])
  })

  it('hands over only the flattened images, after confirming: no marks, no original page, never the file name', async () => {
    loadPages.mockResolvedValue(twoPages)
    const onSend = vi.fn()
    renderPage(onSend)
    await pick()
    await screen.findByAltText('Page 1')
    drag(80, 100, 400, 300)
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByRole('region', { name: 'Review before sending' })
    expect(onSend).not.toHaveBeenCalled()
    await confirm()
    expect(onSend).toHaveBeenCalledTimes(1)
    const result = onSend.mock.calls[0][0]
    expect(result).toEqual({ kind: 'file', pages: [flatPage(1), flatPage(2)], confirmed: true })
    const json = JSON.stringify(result)
    expect(json).not.toContain('dana_cohen')
    expect(json).not.toContain('marks')
    expect(json).not.toContain(twoPages[0].url)
  })

  it('shows that the pages are being prepared, and Continue waits', async () => {
    loadPages.mockResolvedValue(twoPages)
    let done
    flattenPages.mockImplementation(() => new Promise((resolve) => { done = resolve }))
    renderPage()
    await pick()
    await screen.findByAltText('Page 1')
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(screen.getByRole('button', { name: 'Preparing pages…' })).toBeDisabled()
    done([flatPage(1), flatPage(2)])
    expect(await screen.findByAltText('Page 2 of 2, as it will be sent')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Back to marking' }))
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled()
  })

  it('locks the marks, the file and the tabs while the pages are prepared', async () => {
    // The marks and pages are read when Continue is pressed. A change made while flattening
    // would show on screen but not be burned into the images that are handed on.
    loadPages.mockResolvedValue(twoPages)
    let done
    flattenPages.mockImplementation(() => new Promise((resolve) => { done = resolve }))
    const onSend = vi.fn()
    renderPage(onSend)
    await pick()
    await screen.findByAltText('Page 1')
    drag(100, 100, 300, 200)
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))

    const input = document.querySelector('input[type="file"]')
    expect(input).toBeDisabled()
    expect(screen.getByRole('tab', { name: 'File' })).toBeDisabled()
    expect(screen.getByRole('tab', { name: 'Paste text' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Remove mark 1' })).toBeDisabled()
    expect(screen.getByTestId('page-surface')).toHaveAttribute('aria-disabled', 'true')

    // Even events that get through change nothing.
    drag(400, 400, 600, 600)
    fireEvent.click(screen.getByRole('button', { name: 'Remove mark 1' }))
    fireEvent.change(input, { target: { files: [new File(['%PDF'], 'other.pdf', { type: 'application/pdf' })] } })
    expect(screen.getAllByTestId('redaction-box')).toHaveLength(1)
    expect(screen.getByText('1 area marked')).toBeInTheDocument()
    expect(loadPages).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument()

    done([flatPage(1), flatPage(2)])
    await screen.findByRole('region', { name: 'Review before sending' })
    expect(flattenPages.mock.calls[0][0][0].marks).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Back to marking' }))
    expect(onSend).not.toHaveBeenCalled()
    expect(document.querySelector('input[type="file"]')).toBeEnabled()
    expect(screen.getByRole('tab', { name: 'Paste text' })).toBeEnabled()
    drag(400, 400, 600, 600)
    expect(screen.getAllByTestId('redaction-box')).toHaveLength(2)
  })

  it('explains when the pages cannot be flattened, and hands nothing over', async () => {
    loadPages.mockResolvedValue(twoPages)
    flattenPages.mockImplementation(async () => {
      throw new FlattenError('At most 20 pages can be sent to the AI. This file has 25.')
    })
    const onSend = vi.fn()
    renderPage(onSend)
    await pick()
    await screen.findByAltText('Page 1')
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('At most 20 pages')
    expect(onSend).not.toHaveBeenCalled()
    expect(screen.queryByRole('region', { name: 'Review before sending' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled()
  })

  it('explains when a file cannot be used', async () => {
    failure = new FileNotSupportedError('This PDF could not be opened. It may be damaged or password protected.')
    renderPage()
    await pick()
    expect(await screen.findByRole('alert')).toHaveTextContent('password protected')
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
  })
})

describe('checkFile', () => {
  it('accepts PDF, PNG and JPG only, up to 20 MB', async () => {
    const { checkFile } = await vi.importActual('../redaction/loadPages')
    expect(() => checkFile({ type: 'application/pdf', size: 1000 })).not.toThrow()
    expect(() => checkFile({ type: 'image/jpeg', size: 1000 })).not.toThrow()
    expect(() => checkFile({ type: 'application/msword', size: 1000 })).toThrow('Choose a PDF, PNG or JPG file.')
    expect(() => checkFile({ type: 'image/png', size: 21 * 1024 * 1024 })).toThrow('20 MB')
  })
})

describe('marking pasted text', () => {
  async function pasteAndSelect(text, word) {
    await userEvent.click(screen.getByRole('tab', { name: 'Paste text' }))
    const box = screen.getByLabelText(/Paste the text/)
    fireEvent.change(box, { target: { value: text } })
    const start = text.indexOf(word)
    box.setSelectionRange(start, start + word.length)
    await userEvent.click(screen.getByRole('button', { name: 'Hide selected text' }))
    return box
  }

  it('replaces the marked words with [hidden] in what will be sent', async () => {
    const onSend = vi.fn()
    renderPage(onSend)
    await pasteAndSelect('Grader: Dana Cohen lost 5 points', 'Dana Cohen')
    const preview = screen.getByRole('region', { name: 'What will be sent' })
    expect(within(preview).getByTestId('hidden-text')).toHaveTextContent('[hidden]')
    expect(preview).not.toHaveTextContent('Dana')
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(screen.getByTestId('sent-text')).toHaveTextContent('Grader: [hidden] lost 5 points')
    expect(onSend).not.toHaveBeenCalled()
    await confirm('Confirm this text')
    expect(onSend).toHaveBeenCalledWith({ kind: 'text', text: 'Grader: [hidden] lost 5 points', confirmed: true })
  })

  it('lets the student show a hidden part again', async () => {
    renderPage()
    await pasteAndSelect('Grader: Dana Cohen lost 5 points', 'Dana Cohen')
    await userEvent.click(screen.getByRole('button', { name: 'Show hidden part 1 again' }))
    expect(screen.queryByTestId('hidden-text')).not.toBeInTheDocument()
    expect(screen.getByText('0 parts hidden')).toBeInTheDocument()
  })

  it('locks the text while it has marks, and editing clears them', async () => {
    renderPage()
    const box = await pasteAndSelect('Grader: Dana Cohen lost 5 points', 'Dana')
    expect(box).toHaveAttribute('readonly')
    await userEvent.click(screen.getByRole('button', { name: /Edit the text/ }))
    expect(box).not.toHaveAttribute('readonly')
    expect(screen.queryByTestId('hidden-text')).not.toBeInTheDocument()
  })
})
