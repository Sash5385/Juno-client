import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App.jsx'
import ErrorBoundary from './ErrorBoundary.jsx'
import { initErrorReporter } from './errorReporter.js'
import { initWatchdog } from './watchdog.js'
import { initI18n } from './i18n/index.js'
import { startLangSync } from './i18n/syncLang.js'
import { applyUiScale, readScale } from './hooks/useTheme'
import './styles/tokens.css'
import './styles/global.css'
import './styles/palettes.css'
import './styles/fog.css'

initErrorReporter()
// Мертві кліки й сторож критичних дій → журнал «Помилки» (src/watchdog.js)
initWatchdog({ toastStyle: { background: 'var(--surface)', color: 'var(--accent)', borderLeft: '3px solid var(--accent)', boxShadow: 'var(--shadow)' } })
initI18n()
startLangSync()
applyUiScale(readScale()) // масштаб інтерфейсу (Профіль → Розмір інтерфейсу) — до першого рендеру

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    {/* useTransitions=false: переходи одразу, як у React Router 6. Інакше після входу загальний <Navigate to="/cabinet"> перебиває перехід на обраний слот */}
    <BrowserRouter useTransitions={false} basename={import.meta.env.BASE_URL.replace(/\/$/, '') || undefined}>
      <ErrorBoundary><App /></ErrorBoundary>
    </BrowserRouter>
  </React.StrictMode>,
)

// Esc закриває верхнє вікно — так само, як дотик до затемненого фону
window.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return
  // після власних обробників вікон: підтвердження чи фото поверх закриваються самі (preventDefault)
  setTimeout(() => {
    if (e.defaultPrevented) return
    const b = [...document.querySelectorAll('.dialog-backdrop.show')].pop()
    if (b) b.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
})
