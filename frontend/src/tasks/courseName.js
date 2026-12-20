// The course name to show (Bug AB#622). Moodle at JCT names a course "<number>.<semester>.<year> - <name>",
// for example "151131.2.5787 - קומפיילרים ומתרגמים". The student knows the course by its name, so
// screens show only the part after the code. Filters, sorting and search keep the full name.

import { t } from '../i18n'

const CODE_PREFIX = /^\s*\d+(?:\.\d+)*\s*[-–]\s*/

/** "151131.2.5787 - קומפיילרים ומתרגמים" → "קומפיילרים ומתרגמים". Other names are returned trimmed. */
export function displayCourseName(name) {
  const text = (name ?? '').trim()
  if (text === 'No course') return t('No course') // the app's own name for tasks without one (Bug AB#626)
  const short = text.replace(CODE_PREFIX, '').trim()
  return short || text
}
