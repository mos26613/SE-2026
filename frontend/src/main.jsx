import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import { loadLanguage, preferredLanguage, setLanguage } from './i18n'
import './styles.css'
import './theme.css' // the look (colours, cards, buttons), after the layout rules

// The language comes first (Bug AB#626), so the first screen is already in it: for Hebrew its texts
// are downloaded before the render. If that fails, the app opens in English.
const language = preferredLanguage()
loadLanguage(language)
  .catch(() => {})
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
