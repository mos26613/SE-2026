import { useState } from 'react'
import { loadLanguage, setLanguage, useLanguage } from '../i18n'
import Icon from './Icon'

// The other language, as its speakers write it, and what the button does (Bug AB#626).
const OTHER = {
  en: { lang: 'he', name: 'עברית', title: 'Show the app in Hebrew' },
  he: { lang: 'en', name: 'English', title: 'הצגת האפליקציה באנגלית' },
}

/**
 * The language button at the top of every page (Bug AB#626): in English it offers עברית, in Hebrew it
 * offers English. One press switches the whole app and its direction (right to left in Hebrew), and the
 * choice is remembered in this browser. The name is written in its own language (lang), so a screen
 * reader says it right.
 */
export default function LanguageToggle({ className = '' }) {
  const lang = useLanguage()
  const [busy, setBusy] = useState(false)
  const other = OTHER[lang]

  async function toggle() {
    setBusy(true)
    try {
      await loadLanguage(other.lang)
      setLanguage(other.lang)
    } catch {
      // The Hebrew texts could not be downloaded (offline): stay in this language; the button still works later.
    } finally {
      setBusy(false)
    }
  }

  return (
    <button
      type="button"
      className={`lang-toggle ${className}`.trim()}
      onClick={toggle}
      disabled={busy}
      title={other.title}
    >
      <Icon name="globe" />
      <span lang={other.lang} dir={other.lang === 'he' ? 'rtl' : 'ltr'}>{other.name}</span>
    </button>
  )
}
