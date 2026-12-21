import { useState } from 'react'
import Icon from './Icon'
import { t } from '../i18n'
import { saveTheme, storedTheme } from '../theme/colorScheme'

export const THEME_OPTIONS = [
  { value: 'light', label: 'Light', title: 'Light theme', icon: 'sun' },
  { value: 'dark', label: 'Dark', title: 'Dark theme', icon: 'moon' },
  { value: 'system', label: 'System', title: 'System theme', icon: 'monitor' },
]

/**
 * Light / Dark / System (User Story 4.1.5, AB#628): three small icon buttons in the dashboard's top corner.
 * Each says its name to screen readers and in its tooltip; the chosen one is pressed. The choice applies at
 * once and is remembered on this device (theme/colorScheme.js).
 */
export default function ThemeSwitch() {
  const [choice, setChoice] = useState(storedTheme)

  function choose(value) {
    setChoice(value)
    saveTheme(value)
  }

  return (
    <div className="theme-switch" role="group" aria-label={t('Colour theme')}>
      {THEME_OPTIONS.map((o) => (
        <button
          key={o.value}
          type="button"
          className="theme-option"
          aria-pressed={choice === o.value}
          title={t(o.title)}
          onClick={() => choose(o.value)}
        >
          <Icon name={o.icon} />
          <span className="visually-hidden">{t(o.label)}</span>
        </button>
      ))}
    </div>
  )
}
