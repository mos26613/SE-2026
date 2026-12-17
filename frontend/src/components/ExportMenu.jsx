import { useEffect, useId, useRef, useState } from 'react'
import { downloadExport } from '../api'
import Icon from './Icon'

/**
 * Bulk export of all upcoming deadlines (US 3.4.2, AB#434): a calendar file (.ics) for Google
 * Calendar / Outlook / Apple Calendar, or a spreadsheet (.csv). Shown in the dashboard header.
 *
 * One "Export" button opens a small menu with the two exports (Bug AB#617), instead of two links
 * side by side. The menu stays open while a file downloads, so "Exporting…" can be seen and the
 * other format is one click away. It closes on Escape, on a click outside it, or on "Export" again.
 * An error is shown next to the button, also after the menu closes.
 */
export default function ExportMenu({ token, onUnauthorized }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const menuId = useId()
  const root = useRef(null)
  const toggle = useRef(null)

  useEffect(() => {
    if (!open) return undefined
    const onPointer = (event) => {
      if (!root.current?.contains(event.target)) setOpen(false)
    }
    const onKey = (event) => {
      if (event.key === 'Escape') {
        setOpen(false)
        toggle.current?.focus()
      }
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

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
    <div className="export-menu" ref={root}>
      <button
        ref={toggle}
        type="button"
        className="export-toggle"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="download" />
        Export
        <Icon name="chevronDown" className="export-chevron" />
      </button>
      {open && (
        <div id={menuId} className="export-popover" role="group" aria-label="Export deadlines">
          <p className="export-popover-title">Upcoming deadlines</p>
          <button type="button" className="export-option" onClick={() => exportAs('ics')} disabled={Boolean(busy)}>
            <Icon name="calendar" />
            {busy === 'ics' ? 'Exporting…' : 'Export to calendar (.ics)'}
          </button>
          <button type="button" className="export-option" onClick={() => exportAs('csv')} disabled={Boolean(busy)}>
            <Icon name="sheet" />
            {busy === 'csv' ? 'Exporting…' : 'Export as CSV'}
          </button>
        </div>
      )}
      {error && <span className="export-error" role="alert">{error}</span>}
    </div>
  )
}
