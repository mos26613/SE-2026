import Icon from './Icon'
import { plural, useT } from '../i18n'
import './NewFromMoodle.css'

/**
 * "New from Moodle" (User Story AB#661): what the syncs added or changed since the student last looked,
 * also an automatic sync while the dashboard was closed, and the new tasks the AI hid. The server keeps
 * this (`unseen` on each task, `unseen_hidden`), so it stays until the student looks at it.
 * "Show" lists those tasks; "Show all" goes back to the usual list, and it and × mark them as seen.
 * Loaded after the dashboard, with its own CSS.
 */
export default function NewFromMoodle({ added, changed, hidden, showing, onShow, onDone }) {
  const t = useT()
  const parts = []
  if (added > 0) parts.push(plural(added, 'One new task', '{count} new tasks', { count: added }))
  if (changed > 0) parts.push(plural(changed, 'One task changed', '{count} tasks changed', { count: changed }))
  if (hidden > 0) parts.push(plural(hidden, 'One hidden by the AI', '{n} hidden by the AI'))
  return (
    <div className="new-from-moodle" role="status">
      <p>
        <strong>{t('New from Moodle:')}</strong> <span>{parts.join(' · ')}</span>
      </p>
      {showing ? (
        <button type="button" className="new-from-moodle-show" onClick={onDone}>{t('Show all')}</button>
      ) : (
        <button type="button" className="new-from-moodle-show" onClick={onShow}>{t('Show')}</button>
      )}
      <button type="button" className="new-from-moodle-close" onClick={onDone} aria-label={t('Close')} title={t('Close')}>
        <Icon name="close" />
      </button>
    </div>
  )
}
