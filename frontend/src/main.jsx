import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import { loadLanguage, preferredLanguage, setLanguage } from './i18n'
import './styles.css'
import './theme.css' // the look (colours, cards, buttons), after the layout rules
import { isCompact } from './compact/useCompact'
import { applyTheme, followSystemTheme, storedTheme } from './theme/colorScheme'

// Light or dark mode (US 4.1.5): index.html already set it before the first paint; this keeps it right
// and follows the device while the choice is System.
applyTheme(storedTheme())
followSystemTheme(storedTheme)

// The language comes first (Bug AB#626), so the first screen is already in it: for Hebrew its texts
// are downloaded before the render. If that fails, the app opens in English.
const language = preferredLanguage()
// The phone and tablet layout (US 4.1.7) is a chunk of its own too, ready before the first render on those screens.
const layout = isCompact() ? import('./compact/CompactShell') : null
Promise.allSettled([loadLanguage(language), layout])
  .finally(() => {
    setLanguage(language, { remember: false })
    createRoot(document.getElementById('root')).render(
      <StrictMode>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </StrictMode>,
    )
  })
