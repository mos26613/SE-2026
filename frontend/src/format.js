import { dateFormatter, t } from './i18n'

// Moodle deadlines are Israel time; show them that way wherever the browser is, in the app's
// language (Bug AB#626): "Thu, 17 Dec 2026, 23:10" or "יום ה׳, 17 בדצמ׳ 2026, 23:10".
const DEADLINE = {
  timeZone: 'Asia/Jerusalem',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
}

export function formatDeadline(isoDate) {
  if (!isoDate) return t('No deadline')
  const date = new Date(isoDate)
  return Number.isNaN(date.getTime()) ? t('No deadline') : dateFormatter(DEADLINE).format(date)
}
