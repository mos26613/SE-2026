import { useRef } from 'react'
import { RANGES } from '../tasks/filters'
import { useT } from '../i18n'

/**
 * The deadline filter bar of the dashboard (User Story 4.2.2, AB#24, Task 63).
 *
 * One button per range (All, Today, This week, This month, Custom); the chosen one is pressed
 * (aria-pressed). Custom shows two date fields, From and To, both optional and both included.
 * The filter itself lives in the URL (tasks/filters.js): this component only shows `filter` and
 * calls `onChange(nextFilter)`.
 */
export default function DeadlineFilter({ filter, onChange }) {
  const t = useT()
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
        {RANGES.map((r) => (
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
        <div className="filter-custom">
          <label>
            {t('From')}
            <input
              type="date"
              value={filter.from}
              max={filter.to || undefined}
              onChange={(e) => change({ ...latest.current, from: e.target.value })}
            />
          </label>
          <label>
            {t('To')}
            <input
              type="date"
              value={filter.to}
              min={filter.from || undefined}
              onChange={(e) => change({ ...latest.current, to: e.target.value })}
            />
          </label>
        </div>
      )}
    </div>
  )
}
