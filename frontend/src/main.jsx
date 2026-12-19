import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import './styles.css'
import './theme.css' // the look (colours, cards, buttons), after the layout rules
import { applyTheme, followSystemTheme, storedTheme } from './theme/colorScheme'

// Light or dark mode (US 4.1.5): index.html already set it before the first paint; this keeps it right
// and follows the device while the choice is System.
applyTheme(storedTheme())
followSystemTheme(storedTheme)

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
)
