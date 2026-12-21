/**
 * The three counters above the task list (User Story 4.1.3, AB#21, task AB#53).
 *
 * The numbers come from GET /api/tasks/summary, which counts the same tasks as the list.
 * Windows run from now: overdue = the deadline passed, next 24 hours (API key `due_today`),
 * this week = the next 7 days. When the summary could not be loaded (`summary` is null)
 * the widgets show a dash instead of a number, and the list below still works.
 * Each has an icon in the corner (Bug AB#617).
 */
import Icon from './Icon'
import { t, useT } from '../i18n'

const WIDGETS = [
  { key: 'overdue', label: 'Overdue', hint: 'deadline passed', icon: 'alert' },
  { key: 'due_today', label: 'Next 24 hours', hint: 'due within a day', icon: 'clock' },
  { key: 'due_this_week', label: 'This week', hint: 'next 7 days', icon: 'calendar' },
]

export default function SummaryWidgets({ summary }) {
  useT()
  return (
    <section className="widgets" aria-label={t('Summary')}>
      {WIDGETS.map(({ key, label, hint, icon }) => {
        const count = summary ? summary[key] : null
        const alert = key === 'overdue' && count > 0
        return (
          <div key={key} className={`widget widget-${key}${alert ? ' widget-alert' : ''}`}>
            <span className="widget-icon"><Icon name={icon} /></span>
            <span className="widget-count" aria-label={`${t(label)}: ${count ?? t('unavailable')}`}>{count ?? '—'}</span>
            <span className="widget-label">{t(label)}</span>
            <span className="widget-hint">{t(hint)}</span>
          </div>
        )
      })}
    </section>
  )
}
