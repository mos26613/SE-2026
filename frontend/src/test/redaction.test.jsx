// User Story 5.2.1 (AB#552), task AB#556: the marking screen.
import { fireEvent, render, screen, within } from '@testing-library/react'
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

import RedactionPage from '../pages/RedactionPage'
import { FileNotSupportedError } from '../redaction/loadPages'

const twoPages = [
  { url: 'data:image/png;base64,AAA', width: 800, height: 1000 },
  { url: 'data:image/png;base64,BBB', width: 800, height: 1000 },
]

function renderPage(onContinue) {
  return render(<MemoryRouter><RedactionPage onContinue={onContinue} /></MemoryRouter>)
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

beforeEach(() => {
  loadPages.mockReset()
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

  it('hands over the pages and marks, but never the file name', async () => {
    loadPages.mockResolvedValue(twoPages)
    const onContinue = vi.fn()
    renderPage(onContinue)
    await pick()
    await screen.findByAltText('Page 1')
    drag(80, 100, 400, 300)
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    const result = onContinue.mock.calls[0][0]
    expect(result.kind).toBe('file')
    expect(result.pages).toHaveLength(2)
    expect(result.pages[0].marks).toHaveLength(1)
    const [m] = result.pages[0].marks
    expect(Object.keys(m).sort()).toEqual(['h', 'w', 'x', 'y'])
    expect([m.x, m.y, m.w, m.h].map((n) => Math.round(n * 100))).toEqual([10, 10, 40, 20])
    expect(result.pages[1].marks).toEqual([])
    expect(JSON.stringify(result)).not.toContain('dana_cohen')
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

  it('replaces the marked words with [הוסתר] in what will be sent', async () => {
    const onContinue = vi.fn()
    renderPage(onContinue)
    await pasteAndSelect('Grader: Dana Cohen lost 5 points', 'Dana Cohen')
    const preview = screen.getByRole('region', { name: 'What will be sent' })
    expect(within(preview).getByTestId('hidden-text')).toHaveTextContent('[הוסתר]')
    expect(preview).not.toHaveTextContent('Dana')
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(onContinue).toHaveBeenCalledWith({ kind: 'text', text: 'Grader: [הוסתר] lost 5 points' })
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
