import { useState } from 'react'
import { downloadExport } from '../api'
import Icon from './Icon'
import { useT } from '../i18n'
import '../lazyPages.css'

/**
 * Bulk export of all upcoming deadlines (US 3.4.2, AB#434): a calendar file (.ics) for Google
 * Calendar / Outlook / Apple Calendar, or a spreadsheet (.csv). Shown in the Calendar page's Export tab
 * (US 4.3.5), as two buttons with icons (Bug AB#617).
 */
export default function ExportMenu({ token, onUnauthorized }) {
  const t = useT()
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
    <div className="export-menu" role="group" aria-label={t('Export deadlines')}>
      <button type="button" className="export-option" onClick={() => exportAs('ics')} disabled={Boolean(busy)}>
        <Icon name="calendar" />
        {busy === 'ics' ? t('Exporting…') : t('Export to calendar (.ics)')}
      </button>
      <button type="button" className="export-option" onClick={() => exportAs('csv')} disabled={Boolean(busy)}>
        <Icon name="sheet" />
        {busy === 'csv' ? t('Exporting…') : t('Export as CSV')}
      </button>
      {error && <span className="export-error" role="alert">{error}</span>}
    </div>
  )
}
