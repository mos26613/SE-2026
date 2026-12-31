import { useRef } from 'react'
import { rangeButtons } from '../tasks/filters'
import { useLanguage, useT } from '../i18n'
import DateField from './DateField'

/**
 * The deadline filter bar of the dashboard (User Story 4.2.2, AB#24, Task 63).
 *
 * One button per range (All, Today, This week, This month, Custom); the chosen one is pressed
 * (aria-pressed). Custom shows two date fields, From and To, both optional and both included.
 * The filter itself lives in the URL (tasks/filters.js): this component only shows `filter` and
 * calls `onChange(nextFilter)`. `everyRange` adds Overdue and 24 hours (US 4.1.7, tasks/filters.js).
 */
export default function DeadlineFilter({ filter, onChange, everyRange = false }) {
  const t = useT()
  const dayFirst = useLanguage() === 'he' // Bug AB#659: dd/mm/yyyy in Hebrew
  // The filter as last changed, even before the dashboard has drawn it again: typing From and then To
  // quickly must not send a To change built on the old, empty From (it erased From in the URL).
  const latest = useRef(filter)
  latest.current = filter
  const change = (next) => {
    latest.current = next
    onChange(next)
  }
  const choose = (range) => {
    if (range === latest.current.range) return
    const { from, to } = latest.current
    change(range === 'custom' ? { range, from, to } : { range, from: '', to: '' })
  }

  return (
    <div className="deadline-filter">
      <div className="filter-ranges" role="group" aria-label={t('Filter by deadline')}>
        {rangeButtons(filter.range, everyRange).map((r) => (
          <button
            key={r.key}
            type="button"
            className="filter-range"
            aria-pressed={filter.range === r.key}
            onClick={() => choose(r.key)}
          >
            {t(r.label)}
          </button>
        ))}
      </div>
      {filter.range === 'custom' && (
        // Bug AB#659: From → To as two compact boxes, each label set into its box's top border, so the
        // row keeps its height and the course box stays on it.
        <div className="filter-custom">
          <label className="date-field">
            <span className="date-field-label">{t('From')}</span>
            {dayFirst ? (
              <DateField value={filter.from} max={filter.to || undefined} onChange={(v) => change({ ...latest.current, from: v })} />
            ) : (
              <input
                type="date"
                value={filter.from}
                max={filter.to || undefined}
                onChange={(e) => change({ ...latest.current, from: e.target.value })}
              />
            )}
          </label>
          <span className="date-arrow" aria-hidden="true">{t('→')}</span>
          <label className="date-field">
            <span className="date-field-label">{t('To')}</span>
            {dayFirst ? (
              <DateField value={filter.to} min={filter.from || undefined} onChange={(v) => change({ ...latest.current, to: v })} />
            ) : (
              <input
                type="date"
                value={filter.to}
                min={filter.from || undefined}
                onChange={(e) => change({ ...latest.current, to: e.target.value })}
              />
            )}
          </label>
        </div>
      )}
    </div>
  )
}
