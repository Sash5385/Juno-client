// Публічна сторінка "Що таке Juno" — показується на голій адресі
// (drivepad-client.web.app без /i/{slug}), коли ще ніхто не переходив за
// посиланням-запрошенням конкретного майстра. На відміну від екрана
// "недійсне посилання" (App.jsx: коли slug був, але не резолвнувся), тут
// відвідувач просто вперше на домені — потрібен опис сервісу як такого
// (напр. для перевірки мерчанта платіжними системами LiqPay/Monobank).
import { useState } from 'react'
import { APP_VERSION } from '../version.js'
import './Landing.css'
import LangSwitch from '../i18n/LangSwitch'

// Витягує slug з введеного коду або повного посилання (…/i/{slug}, …?i={slug}, {slug})
function parseSlug(input) {
  const t = (input || '').trim()
  if (!t) return ''
  const m = t.match(/\/i\/([^/?#\s]+)/) || t.match(/[?&]i=([^&#\s]+)/)
  const raw = m ? m[1] : t.replace(/^\/+|\/+$/g, '')
  try { return decodeURIComponent(raw) } catch { return raw } // «100%» чи обрізане посилання
}

export default function About() {
  const [code, setCode] = useState('')
  const slug = parseSlug(code)
  return (
    <div className="pub-screen">
      <div className="fg-page pub-body" style={{ paddingTop: 'calc(var(--sp-8) + env(safe-area-inset-top, 0px))' }}>
        <div className="pub-hero">
          <img src={import.meta.env.BASE_URL + 'icon-192.png'} alt="Juno" />
          <h1 className="fg-title">Juno</h1>
          <div className="fg-muted" style={{ color: 'var(--accent)', fontWeight: 'var(--fw-bold)' }}>Онлайн-запис до майстра</div>
        </div>

        {/* Ярлик на екрані Домой (iPhone) має власне сховище і може відкритись без
            посилання майстра — тут його можна ввести вручну один раз. */}
        <div className="fg-card">
          <div className="fg-label">Маєте посилання від майстра?</div>
          <input
            className="fg-input"
            value={code}
            onChange={e => setCode(e.target.value)}
            placeholder="Вставте посилання або код"
            autoCapitalize="none" autoCorrect="off" spellCheck={false}
          />
          <button
            className="fg-btn fg-btn--primary"
            disabled={!slug}
            onClick={() => {
              const salon = code.match(/\/s\/([a-z0-9-]{3,40})(?:[/?#\s]|$)/) // посилання спільної сторінки салону
              window.location.href = import.meta.env.BASE_URL + (salon ? 's/' + salon[1] : 'i/' + encodeURIComponent(slug))
            }}
          >Відкрити</button>
        </div>

        <p className="fg-muted" style={{ margin: 0 }}>
          Juno — сервіс онлайн-запису для майстрів і салонів.
          Кожен майстер отримує власний кабінет для ведення розкладу та персональне
          посилання, яке роздає своїм клієнтам — клієнти записуються самостійно,
          без дзвінків і листування.
        </p>

        <div className="fg-card">
          <div className="fg-label">Як це працює</div>
          <div className="pub-steps">
            {[
              'Майстер веде розклад вільних і зайнятих годин у своєму кабінеті',
              'Клієнт переходить за персональним посиланням і бачить вільні місця',
              'Запис, перенос і скасування запису — прямо в застосунку, без дзвінків',
              'Клієнт і майстер отримують автоматичні нагадування про запис',
            ].map((step, i) => (
              <div key={i} className="pub-step">
                <div className="pub-step-n">{i + 1}</div>
                <div className="fg-text">{step}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="footer-lang"><LangSwitch style={{ minHeight: 36, padding: "6px 10px", fontSize: 13, maxWidth: 160 }} /></div>
        <div className="pub-foot">© {new Date().getFullYear()} Juno</div>
        <div className="pub-foot" style={{ paddingTop: 0 }}>
          {APP_VERSION} · {(window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true) ? 'ярлик' : 'браузер'} · {window.location.pathname}{window.location.search}
        </div>
      </div>
    </div>
  )
}
