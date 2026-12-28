// Гостьовий запис: послуга й час без реєстрації. На «Записатись» — підтвердження номера:
// Telegram (бот просить поділитися контактом → вхід tg_{id}, номер із Telegram) або вручну
// (анонімний вхід, номер вводить гість; запис підтверджує майстер — сервер ставить guest:true).
import { useState, useEffect, useRef, useContext } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { signInAnonymously } from 'firebase/auth'
import LangButton from '../i18n/LangButton'
import BookTab from './cabinet/BookTab'
import BookingPaused from './cabinet/BookingPaused'
import { LicenseContext } from '../hooks/useLicense'
import { auth } from '../firebase/config'
import { saveUserProfile, getUserProfile, updateUserProfile } from '../firebase/db'
import { subscribeTelegramBot } from '../firebase/telegram'
import { startTelegramLogin, waitTelegramLogin, telegramLoginUrl, telegramLoginErrorText } from '../firebase/telegramLogin'
import { normalizePhone } from '../utils/format'
import { sendSmsCode, verifySmsCode, resetRecaptcha, renderRecaptcha, getSmsErrorMessage } from '../firebase/auth'
import { MetalIcon } from '../MetalIcon'
import { DEMO } from '../demo/demoMode'
import { saveRedirectAfterLogin } from '../utils/redirectAfterLogin'
import './Cabinet.css'
import './GuestBook.css'

const EMPTY = { upcoming: [], past: [] }

// Профіль гостя: є — беремо, нема — створюємо з імені й номера
async function ensureProfile(u, name, phone) {
  const ex = await getUserProfile(u.uid) // збій читання — помилка на екрані, а не новий профіль поверх наявного
  if (ex?.name) {
    // Гість без підтвердження (анонімний) міг виправити ім'я чи номер після першої спроби — беремо те, що ввів зараз
    const fix = u.isAnonymous ? { name: (name || ex.name).slice(0, 80), phone: (phone || ex.phone || '').slice(0, 32) } : null
    if (fix && (fix.name !== ex.name || fix.phone !== ex.phone)) await updateUserProfile(u.uid, fix)
    return { ...ex, phone: ex.phone || phone, ...fix }
  }
  const data = { name: (name || 'Гість').slice(0, 80), phone: (phone || '').slice(0, 32), studentType: 'school', termsAccepted: true, guest: true, createdAt: Date.now() }
  await saveUserProfile(u.uid, data)
  return data
}

export default function GuestBook({ onProfileSaved }) {
  const nav = useNavigate()
  const { readOnly } = useContext(LicenseContext)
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
  const [smsSent, setSmsSent] = useState(false) // код SMS надіслано — чекаємо введення
  const [code, setCode] = useState('')
  const run = useRef(0)
  const trap = useRef(null) // поле-пастка: людина його не бачить, бот заповнює
  const openedAt = useRef(0)
  useEffect(() => DEMO ? setTgBot('juno_demo_bot') : subscribeTelegramBot(setTgBot), [])

  const guestAuth = () => new Promise((resolve) => { setErr(''); openedAt.current = Date.now(); setAsk({ resolve }) })
  const finish = (r) => { run.current++; ask?.resolve(r); setAsk(null); setTgWait(null); setBusy(false); setSmsSent(false); setCode(''); if (!DEMO) resetRecaptcha() }
  // reCAPTCHA для SMS (на iPhone — видима галочка, інакше невидима)
  useEffect(() => { if (ask && !DEMO) renderRecaptcha('guest-recaptcha').catch(() => {}) }, [ask])

  const viaTelegram = async () => {
    setErr(''); setBusy(true)
    const id = ++run.current
    const stale = () => id !== run.current
    try {
      if (DEMO) { // демо: бот «підтверджує» за мить, вхід — демо-клієнт
        setTgWait({ bot: 'juno_demo_bot', code: 'demo', pin: '42' }); setBusy(false)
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

  // Перевірка полів + антибот (заповнена пастка або «миттєва» відправка <1,5 с після відкриття)
  const checkFields = () => {
    if (trap.current?.value || Date.now() - openedAt.current < 1500) { setErr('Не вдалося записатись. Спробуйте ще раз'); return null }
    const ph = normalizePhone(phone)
    if (name.trim().length < 2) { setErr('Введіть ваше ім\'я'); return null }
    if (!ph) { setErr('Введіть коректний номер телефону'); return null }
    return ph
  }

  // SMS: код на номер → вхід за номером (номер підтверджено — майстру підтверджувати не треба)
  const sendSms = async () => {
    const ph = checkFields(); if (!ph) return
    setErr(''); setBusy(true)
    try {
      if (!DEMO) await sendSmsCode(ph, 'guest-recaptcha')
      setSmsSent(true)
    } catch (e) {
      console.error(e); setErr(getSmsErrorMessage(e?.code))
      resetRecaptcha().then(() => renderRecaptcha('guest-recaptcha')).catch(() => {})
    } finally { setBusy(false) }
  }
  const confirmSms = async () => {
    if (!/^\d{6}$/.test(code.trim())) { setErr('Введіть 6 цифр із SMS'); return }
    setErr(''); setBusy(true)
    try {
      const ph = normalizePhone(phone)
      if (DEMO) return finish({ user: auth.currentUser, profile: { name: name.trim(), phone: ph } })
      const u = await verifySmsCode(code.trim())
      const profile = await ensureProfile(u, name.trim(), u.phoneNumber || ph)
      finish({ user: u, profile })
    } catch (e) {
      console.error(e); setBusy(false)
      setErr(e?.code === 'auth/invalid-verification-code' ? 'Невірний код. Перевірте SMS' : e?.code === 'auth/code-expired' ? 'Код застарів. Надішліть ще раз' : 'Не вдалося підтвердити код. Спробуйте ще раз')
    }
  }

  const viaPhone = async () => {
    const ph = checkFields(); if (!ph) return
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
          <button className="cab-icon-btn" onClick={() => { saveRedirectAfterLogin('/cabinet', loc.search); nav('/auth') }} aria-label="Увійти"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/></svg></button>
        </div>
      </header>
      <main className="cab-content">
        <div className="fade-up cab-page">
          {readOnly ? <BookingPaused/> : <BookTab user={null} profile={null} bookingsData={EMPTY} notifParams={notifParams} guestAuth={guestAuth} onGuestDone={done} />}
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
                {tgWait.pin && (
                  <div style={{ textAlign: 'center', margin: '4px 0 2px' }}>
                    <div className="guest-note" style={{ margin: 0 }}>Ваше число для підтвердження</div>
                    <div style={{ fontSize: 40, fontWeight: 700, letterSpacing: 4, lineHeight: 1.2 }}>{tgWait.pin}</div>
                  </div>
                )}
                <div className="guest-note">У боті оберіть це число, потім натисніть «Поділитися номером» — запис створиться сам</div>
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
            {smsSent ? (<>
              <input className="fg-input guest-code" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="Код із SMS" inputMode="numeric" autoComplete="one-time-code" maxLength={6}/>
              <button className={`fg-btn${tgBot ? '' : ' fg-btn--primary'}`} onClick={confirmSms} disabled={busy}>Підтвердити код</button>
              <button className="auth-link auth-link--dim guest-link" onClick={() => { setSmsSent(false); setCode('') }} disabled={busy}>Змінити номер</button>
            </>) : (
              <button className={`fg-btn${tgBot ? '' : ' fg-btn--primary'}`} onClick={sendSms} disabled={busy}>Отримати код SMS</button>
            )}
            <div id="guest-recaptcha" className="guest-captcha"/>
            <button className="auth-link auth-link--dim guest-link" onClick={viaPhone} disabled={busy}>Без коду — запис підтвердить майстер</button>
            {err && <div className="guest-err">{err}</div>}
          </div>
        </div>
      )}
    </div>
  )
}
