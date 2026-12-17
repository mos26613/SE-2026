// User Story 3.4.2 (AB#434): bulk export of upcoming deadlines.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ExportMenu from '../components/ExportMenu'

function mockExportResponse({ status = 200, filename = 'deadlines.ics', body = 'BEGIN:VCALENDAR' } = {}) {
  const fetch = vi.fn().mockResolvedValue({
    ok: status < 400,
    status,
    headers: { get: (name) => (name === 'Content-Disposition' ? `attachment; filename="${filename}"` : null) },
    blob: async () => new Blob([body]),
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

/** Opens the Export menu (Bug AB#617: the two exports are in a menu now). */
async function openMenu() {
  await userEvent.click(screen.getByRole('button', { name: 'Export' }))
}

let clicked
beforeEach(() => {
  clicked = []
  URL.createObjectURL = vi.fn(() => 'blob:export')
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
    clicked.push({ href: this.href, download: this.download })
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ExportMenu', () => {
  it('keeps the two exports in a menu that opens from one Export button, and closes on Escape', async () => {
    render(<ExportMenu token="t" />)
    const toggle = screen.getByRole('button', { name: 'Export' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: 'Export as CSV' })).toBeNull()

    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('group', { name: 'Export deadlines' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Export to calendar (.ics)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Export as CSV' })).toBeInTheDocument()

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('group', { name: 'Export deadlines' })).toBeNull()
    expect(toggle).toHaveFocus()
  })

  it('closes on a click outside the menu', async () => {
    render(<><ExportMenu token="t" /><p>elsewhere</p></>)
    await openMenu()
    await userEvent.click(screen.getByText('elsewhere'))
    expect(screen.queryByRole('group', { name: 'Export deadlines' })).toBeNull()
  })


  it('downloads the calendar file with the student token', async () => {
    const fetch = mockExportResponse()
    render(<ExportMenu token="student-token" />)
    await openMenu()
    await userEvent.click(screen.getByRole('button', { name: 'Export to calendar (.ics)' }))

    expect(fetch).toHaveBeenCalledWith('http://api.test/api/tasks/export?format=ics', {
      headers: { Authorization: 'Bearer student-token' },
    })
    expect(clicked).toEqual([{ href: 'blob:export', download: 'deadlines.ics' }])
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:export')
  })

  it('downloads a CSV with the name the server gave', async () => {
    const fetch = mockExportResponse({ filename: 'deadlines.csv' })
    render(<ExportMenu token="t" />)
    await openMenu()
    await userEvent.click(screen.getByRole('button', { name: 'Export as CSV' }))
    expect(fetch.mock.calls[0][0]).toBe('http://api.test/api/tasks/export?format=csv')
    expect(clicked[0].download).toBe('deadlines.csv')
  })

  it('shows an error when the export fails, and signs out on 401', async () => {
    mockExportResponse({ status: 502 })
    const { unmount } = render(<ExportMenu token="t" />)
    await openMenu()
    await userEvent.click(screen.getByRole('button', { name: 'Export as CSV' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not export your deadlines')
    expect(clicked).toEqual([])
    unmount()

    mockExportResponse({ status: 401 })
    const onUnauthorized = vi.fn()
    render(<ExportMenu token="t" onUnauthorized={onUnauthorized} />)
    await openMenu()
    await userEvent.click(screen.getByRole('button', { name: 'Export as CSV' }))
    expect(onUnauthorized).toHaveBeenCalled()
  })
})
