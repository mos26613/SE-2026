import { useState } from 'react'
import Icon from './Icon'
import { saveTheme, storedTheme } from '../theme/colorScheme'

const OPTIONS = [
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'dark', label: 'Dark', icon: 'moon' },
  { value: 'system', label: 'System', icon: 'monitor' },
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
    <div className="theme-switch" role="group" aria-label="Colour theme">
      {OPTIONS.map((o) => (
        <button
          key={o.value}
          type="button"
          className="theme-option"
          aria-pressed={choice === o.value}
          title={`${o.label} theme`}
          onClick={() => choose(o.value)}
        >
          <Icon name={o.icon} />
          <span className="visually-hidden">{o.label}</span>
        </button>
      ))}
    </div>
  )
}
