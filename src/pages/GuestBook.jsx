// Гостьовий запис: послуга й час без реєстрації. На «Записатись» — підтвердження номера:
// Telegram (бот просить поділитися контактом → вхід tg_{id}, номер із Telegram) або вручну
// (анонімний вхід, номер вводить гість; запис підтверджує майстер — сервер ставить guest:true).
import { useState, useEffect, useRef } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { signInAnonymously } from 'firebase/auth'
import LangButton from '../i18n/LangButton'
import BookTab from './cabinet/BookTab'
import { auth } from '../firebase/config'
import { saveUserProfile, getUserProfile } from '../firebase/db'
import { subscribeTelegramBot } from '../firebase/telegram'
import { startTelegramLogin, waitTelegramLogin, telegramLoginUrl, telegramLoginErrorText } from '../firebase/telegramLogin'
import { normalizePhone } from '../utils/format'
import { MetalIcon } from '../MetalIcon'
import { DEMO } from '../demo/demoMode'
import { saveRedirectAfterLogin } from '../utils/redirectAfterLogin'
import './Cabinet.css'
import './GuestBook.css'

const EMPTY = { upcoming: [], past: [] }

// Профіль гостя: є — беремо, нема — створюємо з імені й номера
async function ensureProfile(u, name, phone) {
  const ex = await getUserProfile(u.uid).catch(() => null)
  if (ex?.name) return { ...ex, phone: ex.phone || phone }
  const data = { name: (name || 'Гість').slice(0, 80), phone: (phone || '').slice(0, 32), studentType: 'school', termsAccepted: true, guest: true, createdAt: Date.now() }
  await saveUserProfile(u.uid, data)
  return data
}

export default function GuestBook({ onProfileSaved }) {
  const nav = useNavigate()
  const loc = useLocation()
  const qp = new URLSearchParams(loc.search)
  const notifParams = qp.get('date') ? { date: qp.get('date'), time: qp.get('time'), master: qp.get('master') } : null
  const [ask, setAsk] = useState(null) // { resolve } — відкрите вікно підтвердження
  const [tgBot, setTgBot] = useState(null)
  const [tgWait, setTgWait] = useState(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const run = useRef(0)
  const trap = useRef(null) // поле-пастка: людина його не бачить, бот заповнює
  const openedAt = useRef(0)
  useEffect(() => DEMO ? setTgBot('juno_demo_bot') : subscribeTelegramBot(setTgBot), [])

  const guestAuth = () => new Promise((resolve) => { setErr(''); openedAt.current = Date.now(); setAsk({ resolve }) })
  const finish = (r) => { run.current++; ask?.resolve(r); setAsk(null); setTgWait(null); setBusy(false) }

  const viaTelegram = async () => {
    setErr(''); setBusy(true)
    const id = ++run.current
    const stale = () => id !== run.current
    try {
      if (DEMO) { // демо: бот «підтверджує» за мить, вхід — демо-клієнт
        setTgWait({ bot: 'juno_demo_bot', code: 'demo' }); setBusy(false)
        await new Promise(r => setTimeout(r, 1500))
        if (stale()) return
        return finish({ user: auth.currentUser, profile: { name: auth.currentUser.displayName, phone: auth.currentUser.phoneNumber } })
      }
      const w = await startTelegramLogin({ contact: true })
      if (stale()) return
      setTgWait(w); setBusy(false)
      const { name: tgName, phone: tgPhone } = await waitTelegramLogin(w.code, stale)
      const profile = await ensureProfile(auth.currentUser, tgName, tgPhone)
      finish({ user: auth.currentUser, profile })
    } catch (e) {
      if (!stale()) { setErr(telegramLoginErrorText(e)); setBusy(false); setTgWait(null) }
    }
  }

  const viaPhone = async () => {
    // Антибот: заповнена пастка або «миттєва» відправка (<1,5 с після відкриття) — мовчки не записуємо
    if (trap.current?.value || Date.now() - openedAt.current < 1500) { setErr('Не вдалося записатись. Спробуйте ще раз'); return }
    const ph = normalizePhone(phone)
    if (name.trim().length < 2) { setErr('Введіть ваше ім\'я'); return }
    if (!ph) { setErr('Введіть коректний номер телефону'); return }
    setErr(''); setBusy(true)
    try {
      if (DEMO) return finish({ user: auth.currentUser, profile: { name: name.trim(), phone: ph } })
      if (!auth.currentUser) await signInAnonymously(auth)
      const profile = await ensureProfile(auth.currentUser, name.trim(), ph)
      finish({ user: auth.currentUser, profile })
    } catch (e) {
      console.error(e)
      setBusy(false)
      setErr(e?.code === 'auth/admin-restricted-operation' || e?.code === 'auth/operation-not-allowed'
        ? 'Запис без Telegram зараз недоступний. Підтвердіть через Telegram або увійдіть'
        : 'Не вдалося записатись. Спробуйте ще раз')
    }
  }

  const done = async () => { if (onProfileSaved) await onProfileSaved(); nav('/cabinet/bookings', { replace: true }) }

  return (
    <div className="cabinet-page guest-page">
      <header className="cab-topbar">
        <div className="cab-nav-group">
          <button className="cab-icon-btn" onClick={() => nav(-1)} aria-label="Назад">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <LangButton className="cab-icon-btn" />
        </div>
        <div className="cab-title">Запис</div>
        <div className="cab-actions">
          <button className="cab-icon-btn" onClick={() => { saveRedirectAfterLogin('/cabinet', loc.search); nav('/auth') }} aria-label="Увійти"><MetalIcon name="user" size={20}/></button>
        </div>
      </header>
      <main className="cab-content">
        <div className="fade-up cab-page">
          <BookTab user={null} profile={null} bookingsData={EMPTY} notifParams={notifParams} guestAuth={guestAuth} onGuestDone={done} />
        </div>
      </main>

      {ask && (
        <div className="dialog-backdrop show" onClick={e => e.target.classList.contains('dialog-backdrop') && !busy && finish(null)}>
          <div className="dialog guest-dialog">
            <button type="button" className="dialog-close" aria-label="Закрити" onClick={() => finish(null)}>✕</button>
            <div className="dialog-handle"></div>
            <div className="dialog-title">Підтвердіть запис</div>
            <div className="dialog-sub">Без реєстрації — номер бачить лише майстер</div>
            {tgBot && (tgWait ? (
              <div className="guest-tg">
                <button className="fg-btn fg-btn--primary" onClick={() => window.open(telegramLoginUrl(tgWait.bot, tgWait.code), '_blank', 'noopener')}>
                  <span style={{display:'inline-flex',alignItems:'center',gap:8}}><MetalIcon name="share" size={18}/>Відкрити Telegram</span>
                </button>
                <div className="guest-note">У боті натисніть «Поділитися номером» — запис створиться сам</div>
              </div>
            ) : (
              <button className="fg-btn fg-btn--primary" onClick={viaTelegram} disabled={busy}>
                <span style={{display:'inline-flex',alignItems:'center',gap:8}}><MetalIcon name="share" size={18}/>Підтвердити в Telegram</span>
              </button>
            ))}
            {tgBot && <div className="guest-or">або</div>}
            <input className="fg-input" value={name} onChange={e => setName(e.target.value)} placeholder="Ваше ім'я" maxLength={60} autoComplete="name"/>
            <input className="fg-input" value={phone} onChange={e => setPhone(e.target.value)} placeholder="+380 __ ___ __ __" inputMode="tel" autoComplete="tel" maxLength={20}/>
            <input ref={trap} name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" style={{position:"absolute",left:"-9999px",width:1,height:1,opacity:0}}/>
            <button className={`fg-btn${tgBot ? '' : ' fg-btn--primary'}`} onClick={viaPhone} disabled={busy}>Записатись за номером</button>
            <div className="guest-note">Запис за номером підтвердить майстер</div>
            {err && <div className="guest-err">{err}</div>}
          </div>
        </div>
      )}
    </div>
  )
}
