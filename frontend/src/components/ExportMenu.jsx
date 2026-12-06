import { useState } from 'react'
import { downloadExport } from '../api'

/**
 * Bulk export of all upcoming deadlines (US 3.4.2, AB#434): a calendar file (.ics) for Google
 * Calendar / Outlook / Apple Calendar, or a spreadsheet (.csv). Shown in the dashboard header.
 */
export default function ExportMenu({ token, onUnauthorized }) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')

  async function exportAs(format) {
    setBusy(format)
    setError('')
    try {
      const { blob, filename } = await downloadExport(token, format)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    } catch (err) {
      if (err.status === 401 && onUnauthorized) {
        await onUnauthorized()
        return
      }
      setError(err.message)
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="export-menu" role="group" aria-label="Export deadlines">
      <button type="button" className="link-button" onClick={() => exportAs('ics')} disabled={Boolean(busy)}>
        {busy === 'ics' ? 'Exporting…' : 'Export to calendar (.ics)'}
      </button>
      <button type="button" className="link-button" onClick={() => exportAs('csv')} disabled={Boolean(busy)}>
        {busy === 'csv' ? 'Exporting…' : 'Export as CSV'}
      </button>
      {error && <span className="export-error" role="alert">{error}</span>}
    </div>
  )
}
