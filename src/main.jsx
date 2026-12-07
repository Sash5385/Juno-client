import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App.jsx'
import ErrorBoundary from './ErrorBoundary.jsx'
import { initErrorReporter } from './errorReporter.js'
import { initI18n } from './i18n/index.js'
import { startLangSync } from './i18n/syncLang.js'
import { applyUiScale, readScale } from './hooks/useTheme'
import './styles/tokens.css'
import './styles/global.css'
import './styles/palettes.css'
import './styles/fog.css'

initErrorReporter()
initI18n()
startLangSync()
applyUiScale(readScale()) // масштаб інтерфейсу (Профіль → Розмір інтерфейсу) — до першого рендеру

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '') || undefined}>
      <ErrorBoundary><App /></ErrorBoundary>
    </BrowserRouter>
  </React.StrictMode>,
)
