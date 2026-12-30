import { useUpdateHold } from '../hooks/useAppUpdate'
import LangButton from "../i18n/LangButton";
import { useState, useEffect, useRef } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { sendSmsCode, verifySmsCode, resetRecaptcha, getSmsErrorMessage, renderRecaptcha, isIOSDevice, isInAppBrowser } from '../firebase/auth'
import { signInWithEmail, signUpWithEmail, sendPasswordReset, signInWithGoogle, getGoogleRedirectResult, signOut } from '../firebase/auth-email'
import { saveUserProfile, getUserProfile, sendWelcomeIfEnabled, getAdminSettings } from '../firebase/db'
import { useSalonMode } from '../hooks/useSalonMode'
import { useTheme } from '../hooks/useTheme'
import { useToast } from '../hooks/useToast'
import { normalizePhone, formatPhone } from '../utils/format'
import { consumeRedirectAfterLogin } from '../utils/redirectAfterLogin'
import './Landing.css'
import './Auth.css'
import { getCountry, localDigits } from '../phoneCountries'
import CountrySelect from '../CountrySelect'
import { MetalIcon } from '../MetalIcon'
import { auth } from '../firebase/config'
import { passkeysSupported, loginWithPasskey, passkeyErrorText, shouldAutoPasskey } from '../passkeys'
import { subscribeTelegramBot } from '../firebase/telegram'
import { startTelegramLogin, waitTelegramLogin, telegramLoginUrl, telegramLoginErrorText } from '../firebase/telegramLogin'
import { hoursAcc } from '../utils/units.js'
import { LEGAL_READY } from '../legal.js'

const iosDevice = isIOSDevice()
const inAppBrowser = isInAppBrowser()
// iPhone, застосунок запущено з екрана Домой: вхід через Google тут неможливий — iOS відкриває
// сторінку Google в окремому вікні Safari з власним сховищем, і результат входу ніколи не
// повертається в застосунок (користувача "викидає" назад на головну). Показуємо Email/SMS.
const iosStandalone = iosDevice && (window.navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches)

// Умови — окремі абзаци (кожен — один текстовий вузол, щоб i18n перекладав їх по одному); gap — відступ перед розділом
const TERMS_PARAS = [
  { t: 'Умови відвідування записів' },
  { t: '1. Скасування та перенесення:', gap: true },
  { cut: true },
  { t: 'У разі неявки клієнта на запис без попередження, запис підлягає компенсації в повному обсязі.' },
  { t: 'Оплата здійснюється по завершенню запису готівкою або переказом на картку.' },
  { t: '2. Запізнення:', gap: true },
  { t: 'У разі запізнення клієнта час запису не продовжується.' },
  { t: '3. Стан клієнта:', gap: true },
  { t: "До запису не допускаються клієнти в стані алкогольного або наркотичного сп'яніння." },
  { t: '4. Документи:', gap: true },
  { t: "Клієнт зобов'язаний мати при собі документ, що посвідчує особу (за потреби)." },
  { t: '5. Відповідальність та безпека:', gap: true },
  { t: "Клієнт зобов'язаний дотримуватися вказівок майстра та правил безпеки." },
  { t: 'Майстер має право припинити запис у разі створення загрози безпеці.' },
  { t: '6. Форс-мажорні обставини:', gap: true },
  { t: 'У разі форс-мажорних обставин запис може бути перенесено за домовленістю сторін.' },
  { t: '7. Згода з умовами:', gap: true },
  { t: 'Запис означає повну згоду з даними умовами.' },
]

export default function Auth({ user, profile, onProfileSaved }) {
  useTheme() // завжди темна тема; перемикача немає
  const { showToast, ToastEl } = useToast()
  const nav = useNavigate()
  const loc = useLocation()
  const salonOn = useSalonMode()
  // Умови скасування беруть реальну політику майстра (bookCutoffHours); поки не завантажилась — типові 24 години
  const [cutoffH, setCutoffH] = useState(null)
  useEffect(() => { getAdminSettings().then(s => { const h = Number(s?.bookCutoffHours ?? 2); if (Number.isFinite(h) && h >= 0) setCutoffH(h) }).catch(() => {}) }, [])
  const cutWhen = cutoffH == null || cutoffH === 24 ? 'не пізніше ніж за 24 години до початку'
    : cutoffH === 0 ? 'у будь-який час до початку' : `не пізніше ніж за ${hoursAcc(cutoffH)} до початку`

  // Токен запрошення від майстра (?invite=...) — зберігаємо в sessionStorage, бо крок
  // SMS/reCAPTCHA іноді перезавантажує сторінку і параметр першого рендеру був би втрачений.
  useEffect(() => {
    const t = new URLSearchParams(loc.search).get('invite')
    if (t) { try { sessionStorage.setItem('dp_invite_token', t) } catch { /* ignore */ } }
  }, [loc.search])

  // step: 'phone' | 'sms' | 'survey'
  const [step, setStep] = useState(user && !profile ? 'survey' : 'phone')
  
  // email step
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')

  // phone step
  const [phoneInput, setPhoneInput] = useState('')
  const [phoneIso, setPhoneIso] = useState('UA')
  const [phone, setPhone] = useState('')
  const [phoneError, setPhoneError] = useState('')
  const [sending, setSending] = useState(false)

  // sms step
  const [code, setCode] = useState('')
  const [codeError, setCodeError] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [resendTimer, setResendTimer] = useState(45)
  const codeInputRef = useRef(null)

  // iOS reCAPTCHA state
  const [captchaSolved, setCaptchaSolved] = useState(false)
  const [resendCaptchaNeeded, setResendCaptchaNeeded] = useState(false)

  // auth mode: 'email-login' | 'email-register' | 'sms' (SMS — запасний спосіб, за посиланням під формою)
  const [authMode, setAuthMode] = useState('email-login')

  // google
  const [googleLoading, setGoogleLoading] = useState(false)
  const [googleError, setGoogleError] = useState('')

  // forgot password
  const [resetMode, setResetMode] = useState(false)
  const [resetEmail, setResetEmail] = useState('')
  const [resetSending, setResetSending] = useState(false)
  const [resetDone, setResetDone] = useState(false)
  const [resetError, setResetError] = useState('')

  // survey step
  const [name, setName] = useState('')
  const [surname, setSurname] = useState('')
  const [surveyNameError, setSurveyNameError] = useState('')
  const [surveyPhone, setSurveyPhone] = useState('')
  const [surveyIso, setSurveyIso] = useState('UA')
  const [studentType, setStudentType] = useState('school')
  const [termsAgreed, setTermsAgreed] = useState(false)
  const [savingProfile, setSavingProfile] = useState(false)

  useEffect(() => {
    if (user && !profile) setStep('survey')
  }, [user, profile])

  useEffect(() => {
    if (step === 'phone' && authMode === 'sms') {
      setCaptchaSolved(false)
      const onSolved = iosDevice ? () => setCaptchaSolved(true) : null
      const onExpired = iosDevice ? () => {
        setCaptchaSolved(false)
        setTimeout(() => renderRecaptcha('recaptcha-container', onSolved, onExpired).catch(e => {
          console.error('[reCAPTCHA expire re-init]', e)
          if (iosDevice) setPhoneError(getSmsErrorMessage(e.code))
        }), 100)
      } : null
      renderRecaptcha('recaptcha-container', onSolved, onExpired).catch(e => {
        console.error('[reCAPTCHA init]', e)
        if (iosDevice) setPhoneError(getSmsErrorMessage(e.code))
      })
    }
  }, [step, authMode])

  useEffect(() => {
    if (step === 'sms' && resendTimer > 0) {
      const t = setInterval(() => setResendTimer(p => p - 1), 1000)
      return () => clearInterval(t)
    }
  }, [step, resendTimer])

  useEffect(() => {
    if (step === 'sms' && codeInputRef.current) codeInputRef.current.focus()
  }, [step])

  useEffect(() => {
    if (!resendCaptchaNeeded || !iosDevice) return
    const captchaPhone = phone
    renderRecaptcha('recaptcha-resend-container', async () => {
      setSending(true)
      try {
        await sendSmsCode(captchaPhone, 'recaptcha-resend-container')
        setResendTimer(45)
        setCode('')
      } catch (e) {
        setCodeError(getSmsErrorMessage(e.code))
      } finally {
        setResendCaptchaNeeded(false)
        setSending(false)
      }
    }).catch(e => {
      console.error('[reCAPTCHA resend]', e)
      setCodeError(getSmsErrorMessage(e.code))
      setResendCaptchaNeeded(false)
    })
  }, [resendCaptchaNeeded])

  // ─── PHONE ───────────────────────────────────────────
  const handleSendCode = async () => {
    setPhoneError('')
    const normalized = normalizePhone(getCountry(phoneIso).code + phoneInput)
    if (!normalized) {
      setPhoneError('Введіть коректний номер')
      return
    }
    setSending(true)
    try {
      await sendSmsCode(normalized)
      setPhone(normalized)
      setStep('sms')
      setResendTimer(45)
    } catch (e) {
      console.error(e)
      setPhoneError(getSmsErrorMessage(e.code))
      await resetRecaptcha()
      const onSolved = iosDevice ? () => setCaptchaSolved(true) : null
      renderRecaptcha('recaptcha-container', onSolved, null).catch(() => {})
    } finally {
      setSending(false)
    }
  }

  // ─── SMS ─────────────────────────────────────────────
  const handleVerifyCode = async () => {
    setCodeError('')
    if (code.length !== 6) {
      setCodeError('Введіть 6-значний код')
      return
    }
    setVerifying(true)
    try {
      const u = await verifySmsCode(code)
      const existing = await getUserProfile(u.uid)
      if (existing) {
        if (onProfileSaved) await onProfileSaved()
        nav(consumeRedirectAfterLogin())
      } else {
        setStep('survey')
      }
    } catch (e) {
      console.error(e)
      setCodeError('Невірний код')
    } finally {
      setVerifying(false)
    }
  }

  const handleResend = async () => {
    setCodeError('')
    await resetRecaptcha()

    if (iosDevice) {
      setResendCaptchaNeeded(true)
      return
    }

    setSending(true)
    try {
      await sendSmsCode(phone, 'recaptcha-resend-container')
      setResendTimer(45)
      setCode('')
    } catch (e) {
      setCodeError(getSmsErrorMessage(e.code))
    } finally {
      setSending(false)
    }
  }

  // ─── SURVEY ──────────────────────────────────────────
  const handleSubmitSurvey = async () => {
    if (!name.trim() || !surname.trim()) { setSurveyNameError('Введіть ваше ПІБ'); return }
    setSurveyNameError('')
    if (!user?.phoneNumber && surveyPhone.trim().length < getCountry(surveyIso).min) { showToast('Введіть коректний номер телефону'); return }
    if (!termsAgreed) { showToast('Прийміть умови користування'); return }

    setSavingProfile(true)
    try {
      const uid = user?.uid
      if (!uid) throw new Error('Користувач не авторизований')

      const data = {
        name: `${name.trim()} ${surname.trim()}`,
        phone: user.phoneNumber || `${getCountry(surveyIso).code}${surveyPhone.trim()}`,
        studentType,
        termsAccepted: true,
        createdAt: Date.now()
      }
      // Анкету могли показати, поки профіль ще не прочитався: наявний профіль не перезаписуємо
      const ex = await getUserProfile(uid)
      if (ex?.name) {
        if (onProfileSaved) await onProfileSaved()
        nav(consumeRedirectAfterLogin())
        return
      }
      let inviteToken = ''
      try { inviteToken = sessionStorage.getItem('dp_invite_token') || '' } catch { /* ignore */ }
      if (inviteToken) data.inviteToken = inviteToken

      await saveUserProfile(uid, data)
      try { sessionStorage.removeItem('dp_invite_token') } catch { /* ignore */ }
      sendWelcomeIfEnabled(uid).catch(() => {})
      if (onProfileSaved) await onProfileSaved()
      nav(consumeRedirectAfterLogin())
    } catch (e) {
      console.error(e)
      showToast('Не вдалось зберегти профіль')
    } finally {
      setSavingProfile(false)
    }
  }

  // ─── GOOGLE ──────────────────────────────────────────
  const completeGoogleSignIn = async (u) => {
    const existing = await getUserProfile(u.uid)
    if (existing) {
      if (onProfileSaved) await onProfileSaved()
      nav(consumeRedirectAfterLogin())
    } else {
      setStep('survey')
    }
  }

  // ─── FACE ID / ВІДБИТОК (passkey) ─────────────────────
  const [pkLoading, setPkLoading] = useState(false)
  const [pkError, setPkError] = useState('')
  const handlePasskeySignIn = async () => {
    setPkError('')
    setPkLoading(true)
    try {
      await loginWithPasskey()
      await completeGoogleSignIn(auth.currentUser)
    } catch (e) {
      const m = passkeyErrorText(e)
      if (m) setPkError(m)
    } finally {
      setPkLoading(false)
    }
  }
  // Face ID увімкнено на цьому пристрої: одразу пропонуємо при відкритті екрана входу (відмова — тиха)
  useEffect(() => { if (!user && shouldAutoPasskey()) handlePasskeySignIn() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ─── TELEGRAM ────────────────────────────────────────
  // Кнопка є, лише коли бот налаштований (tg_bot/username). Відкриваємо бота, клієнт підтверджує вхід кнопкою
  // в чаті, а екран тим часом опитує сервер і входить за отриманим токеном.
  const [tgBot, setTgBot] = useState(null)
  useEffect(() => subscribeTelegramBot(setTgBot), [])
  const [tgLoading, setTgLoading] = useState(false)
  const [tgWait, setTgWait] = useState(null) // { bot, code } — чекаємо підтвердження в боті
  const [tgError, setTgError] = useState('')
  useUpdateHold(step === 'sms' || step === 'survey' || !!tgWait) // чекаємо код чи анкету — не перезавантажуємо
  const tgRun = useRef(0)
  useEffect(() => () => { tgRun.current++ }, [])
  const openTelegram = (w) => window.open(telegramLoginUrl(w.bot, w.code), '_blank', 'noopener')
  const handleTelegramSignIn = async () => {
    setTgError('')
    setTgLoading(true)
    const run = ++tgRun.current
    const stale = () => run !== tgRun.current
    try {
      const w = await startTelegramLogin()
      if (stale()) return
      setTgWait(w)
      setTgLoading(false)
      const { name: tgName } = await waitTelegramLogin(w.code, stale)
      if (tgName) {
        const [first, ...rest] = tgName.trim().split(/\s+/)
        setName(v => v || first || '')
        setSurname(v => v || rest.join(' '))
      }
      await completeGoogleSignIn(auth.currentUser)
    } catch (e) {
      console.error(e)
      if (!stale()) setTgError(telegramLoginErrorText(e))
    } finally {
      if (!stale()) { setTgLoading(false); setTgWait(null) }
    }
  }
  const cancelTelegram = () => { tgRun.current++; setTgWait(null); setTgLoading(false) }

  const handleGoogleSignIn = async () => {
    setGoogleError('')
    setGoogleLoading(true)
    try {
      const u = await signInWithGoogle()
      if (!u) return // signInWithRedirect — сторінка вже переходить на Google
      await completeGoogleSignIn(u)
    } catch (e) {
      console.error(e)
      if (e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request') return
      if (e.code === 'auth/popup-blocked') {
        setGoogleError('Браузер заблокував вікно. Дозвольте popup або скористайтеся SMS/Email')
      } else {
        setGoogleError('Не вдалось увійти через Google' + (e?.code ? ' (' + e.code + ')' : '') + '. Спробуйте SMS або Email')
      }
    } finally {
      setGoogleLoading(false)
    }
  }

  // Повернення з signInWithRedirect (мобільні браузери, де popup недоступний).
  useEffect(() => {
    getGoogleRedirectResult()
      .then(u => { if (u) { setGoogleLoading(true); return completeGoogleSignIn(u) } })
      .catch(e => {
        console.error(e)
        setGoogleError('Не вдалось увійти через Google' + (e?.code ? ' (' + e.code + ')' : '') + '. Спробуйте SMS або Email')
      })
      .finally(() => setGoogleLoading(false))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const getEmailErrorMessage = (code) => {
    switch (code) {
      case 'auth/wrong-password':
      case 'auth/invalid-credential': return 'Невірний email або пароль'
      case 'auth/user-not-found': return 'Акаунт з таким email не знайдено'
      case 'auth/email-already-in-use': return 'Email вже використовується. Спробуйте увійти'
      case 'auth/invalid-email': return 'Невірний формат email'
      case 'auth/too-many-requests': return 'Забагато спроб. Спробуйте пізніше'
      case 'auth/weak-password': return 'Пароль занадто простий (мінімум 6 символів)'
      default: return 'Помилка. Перевірте дані і спробуйте ще раз'
    }
  }

  // ─── EMAIL LOGIN ──────────────────────────────────────
  const handleEmailLogin = async () => {
    setPhoneError('')
    if (!email || !password) { setPhoneError('Заповніть обидва поля'); return }
    setSending(true)
    try {
      const u = await signInWithEmail(email, password)
      const existing = await getUserProfile(u.uid)
      if (existing) {
        if (onProfileSaved) await onProfileSaved()
        nav(consumeRedirectAfterLogin())
      } else {
        setStep('survey')
      }
    } catch (e) {
      console.error(e)
      setPhoneError(getEmailErrorMessage(e.code))
    } finally {
      setSending(false)
    }
  }

  // ─── EMAIL REGISTER ──────────────────────────────────────
  const handleEmailRegister = async () => {
    setPhoneError('')
    if (!email || !password) { setPhoneError('Заповніть обидва поля'); return }
    if (password.length < 6) { setPhoneError('Пароль мінімум 6 символів'); return }
    setSending(true)
    try {
      const u = await signUpWithEmail(email, password)
      setStep('survey')
    } catch (e) {
      console.error(e)
      setPhoneError(getEmailErrorMessage(e.code))
    } finally {
      setSending(false)
    }
  }

  const handleSendReset = async () => {
    setResetError('')
    if (!resetEmail) { setResetError('Введіть email'); return }
    setResetSending(true)
    try {
      await sendPasswordReset(resetEmail)
      setResetDone(true)
    } catch (e) {
      setResetError(e.code === 'auth/user-not-found' ? 'Акаунт з таким email не знайдено' : 'Помилка. Перевірте email і спробуйте ще раз')
    } finally {
      setResetSending(false)
    }
  }

  const [termsOpen, setTermsOpen] = useState(false)

  // Обрали не той акаунт (пошту/телефон) — виходимо й повертаємось на вибір способу входу
  const handleChangeAccount = async () => {
    try { await signOut() } catch (e) { console.error(e) }
    setEmail(''); setPassword(''); setPhoneError(''); setGoogleError('')
    setStep('phone')
  }

  const stepNum = step === 'phone' ? 0 : step === 'sms' ? 1 : 2

  return (
    <div className="auth-page">

      {/* TOP BAR */}
      <header className="pub-bar">
        <div className="pub-bar-row">
          <div className="pub-bar-l">
            {step === 'sms'
              ? <button className="pub-ico" aria-label="Назад" onClick={()=>{setStep('phone');resetRecaptcha()}}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><polyline points="15 18 9 12 15 6"/></svg>
                </button>
              : step !== 'survey'
                ? <button className="pub-ico" aria-label="Назад" onClick={() => nav(-1)}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><polyline points="15 18 9 12 15 6"/></svg>
                  </button>
                : <button className="pub-ico" onClick={handleChangeAccount} aria-label="Змінити акаунт">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><polyline points="15 18 9 12 15 6"/></svg>
                  </button>
            }
            {step !== 'survey' && (
              <button className="pub-ico" aria-label="Вперед" onClick={() => nav(1)}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><polyline points="9 18 15 12 9 6"/></svg>
              </button>
            )}
          </div>
          <div className="step-indicator">
            {[0,1,2].map(i => (
              <div key={i} className={`step-dot ${i===stepNum?'active':i<stepNum?'done':''}`}/>
            ))}
          </div>
          <div className="pub-bar-r">
            <LangButton className="pub-ico" />
            <button className="pub-ico" onClick={() => window.location.reload()} aria-label="Оновити">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="23 4 23 10 17 10"/>
                <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>
              </svg>
            </button>
          </div>
        </div>
      </header>

      <div className="fg-page pub-body">

      {/* ── PHONE / EMAIL ── */}
      {step === 'phone' && (
        <div className="fade-up auth-step">
          <div className="auth-logo-block">
            <div className="auth-logo-icon"><img src={import.meta.env.BASE_URL + 'icon-192.png'} alt="Juno"/></div>
            <div className="auth-logo-name">Juno</div>
          </div>

          {/* Face ID / відбиток */}
          {passkeysSupported() && !inAppBrowser && (
            <div className="auth-step">
              <button
                className="fg-btn"
                onClick={handlePasskeySignIn}
                disabled={pkLoading}
              >
                {pkLoading ? (
                  <span className="fg-muted">Завантаження...</span>
                ) : (<>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 11a7 7 0 0 1 14 0v2"/><path d="M8 11a4 4 0 0 1 8 0v3a10 10 0 0 1-2 6"/><path d="M12 11v4a6 6 0 0 1-1 3"/><path d="M5 14v2a10 10 0 0 0 1 4"/></svg>
                  Увійти за Face ID / відбитком
                </>)}
              </button>
              {pkError && <div className="auth-error">{pkError}</div>}
            </div>
          )}
          {/* Google */}
          {iosStandalone && (
            <div className="auth-note">
              <b>Вхід через Google недоступний у встановленому застосунку на iPhone</b> (обмеження iOS).
              Увійдіть через <b>Email</b> або <b>SMS</b>. Якщо акаунт створено через Google — у вході через Email натисніть
              «Забули пароль?», і ви зможете задати пароль для цієї ж пошти.
            </div>
          )}
          {!inAppBrowser && !iosStandalone && (
            <div className="auth-step">
              <button
                className="fg-btn"
                onClick={handleGoogleSignIn}
                disabled={googleLoading}
              >
                {googleLoading ? (
                  <span className="fg-muted">Завантаження...</span>
                ) : (<>
                  <svg width="20" height="20" viewBox="0 0 48 48">
                    <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.2l6.7-6.7C35.7 2.5 30.2 0 24 0 14.7 0 6.7 5.5 2.8 13.5l7.8 6.1C12.5 13.2 17.8 9.5 24 9.5z"/>
                    <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v8.5h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8C43.7 37.3 46.5 31.3 46.5 24.5z"/>
                    <path fill="#FBBC05" d="M10.6 28.4A14.9 14.9 0 0 1 9.5 24c0-1.5.3-3 .7-4.4l-7.8-6.1A23.9 23.9 0 0 0 0 24c0 3.9.9 7.5 2.6 10.8l7.8-6.1-.1-.3z"/>
                    <path fill="#34A853" d="M24 48c6.2 0 11.4-2 15.2-5.5l-7.5-5.8c-2 1.4-4.6 2.2-7.7 2.2-6.2 0-11.5-3.7-13.4-9.1l-7.8 6.1C6.7 42.5 14.7 48 24 48z"/>
                  </svg>
                  Увійти через Google
                </>)}
              </button>
              {googleError && <div className="auth-error">{googleError}</div>}
            </div>
          )}
          {/* Telegram */}
          {tgBot && (
            <div className="auth-step">
              {tgWait ? (<>
                <button className="fg-btn fg-btn--primary" onClick={() => openTelegram(tgWait)}>
                  <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#29A9EB"/><path fill="#fff" d="M5.4 11.8l11.1-4.3c.5-.2 1 .1.8.9l-1.9 8.9c-.1.6-.5.8-1 .5l-2.9-2.1-1.4 1.3c-.2.2-.3.3-.6.3l.2-2.9 5.4-4.9c.2-.2 0-.3-.3-.1l-6.7 4.2-2.9-.9c-.6-.2-.6-.6.2-.9z"/></svg>
                  Відкрити Telegram
                </button>
                {tgWait.pin && (
                  <div style={{ textAlign: 'center', margin: '4px 0 2px' }}>
                    <div className="auth-sub" style={{ margin: 0 }}>Ваше число для входу</div>
                    <div style={{ fontSize: 40, fontWeight: 700, letterSpacing: 4, lineHeight: 1.2 }}>{tgWait.pin}</div>
                  </div>
                )}
                <p className="auth-sub">У боті оберіть це число. Чекаємо на підтвердження…</p>
                <button className="auth-link auth-link--dim" onClick={cancelTelegram}>Скасувати</button>
              </>) : (
                <button className="fg-btn" onClick={handleTelegramSignIn} disabled={tgLoading}>
                  {tgLoading ? (
                    <span className="fg-muted">Завантаження...</span>
                  ) : (<>
                    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#29A9EB"/><path fill="#fff" d="M5.4 11.8l11.1-4.3c.5-.2 1 .1.8.9l-1.9 8.9c-.1.6-.5.8-1 .5l-2.9-2.1-1.4 1.3c-.2.2-.3.3-.6.3l.2-2.9 5.4-4.9c.2-.2 0-.3-.3-.1l-6.7 4.2-2.9-.9c-.6-.2-.6-.6.2-.9z"/></svg>
                    Увійти через Telegram
                  </>)}
                </button>
              )}
              {tgError && <div className="auth-error">{tgError}</div>}
            </div>
          )}
          {((!inAppBrowser && !iosStandalone) || tgBot) && <div className="auth-or">або</div>}

          {authMode === 'sms' ? (<>
            <h1 className="auth-h1">Введіть свій <span className="acc">телефон</span></h1>
            <p className="auth-sub">Надішлемо SMS-код для підтвердження.</p>
            {inAppBrowser && (
              <div className="auth-note auth-note--warn">
                <span><MetalIcon name="warn" size={18}/></span>
                <span>Viber-браузер може блокувати SMS. Відкрийте у <b>Safari</b> або скористайтеся <b>Email</b>.</span>
              </div>
            )}
            <div className="phone-card">
              <CountrySelect className="phone-code" value={phoneIso} onChange={iso=>{setPhoneIso(iso);setPhoneInput(v=>v.slice(0,getCountry(iso).max))}}/>
              <input
                className="phone-input"
                type="tel"
                placeholder="__ ___ ____"
                inputMode="numeric"
                value={phoneInput}
                onChange={e=>setPhoneInput(localDigits(e.target.value, getCountry(phoneIso)))}
                autoFocus
              />
            </div>
            <div id="recaptcha-container"/>
            {iosDevice && phoneInput.length >= getCountry(phoneIso).min && !captchaSolved && (
              <p className="auth-sub">
                Відмітьте reCAPTCHA вище щоб продовжити
              </p>
            )}
            {phoneError && <div className="auth-error">{phoneError}</div>}
            <div>
              <button className="fg-btn fg-btn--primary" onClick={handleSendCode}
                disabled={sending || phoneInput.length < getCountry(phoneIso).min || (iosDevice && !captchaSolved)}>
                {sending ? 'Надсилаємо...' : 'Надіслати код →'}
              </button>
            </div>
          </>) : authMode === 'email-login' ? (
            resetMode ? (<>
              <h1 className="auth-h1">{resetDone ? <>Лист <span className="acc">надіслано</span></> : <>Відновлення <span className="acc">паролю</span></>}</h1>
              {resetDone ? (<>
                <div className="auth-step pub-center">
                  <MetalIcon name="mail" size={56}/>
                  <p className="auth-sub">Перевірте <b>{resetEmail}</b><br/>і перейдіть за посиланням у листі.</p>
                </div>
                <div>
                  <button className="fg-btn fg-btn--primary" onClick={()=>{setResetMode(false);setResetDone(false);setResetEmail('')}}>
                    Повернутись →
                  </button>
                </div>
              </>) : (<>
                <p className="auth-sub">Вкажіть email — надішлемо посилання для зміни паролю.</p>
                <div className="field">
                  <div className="field-label">Email</div>
                  <input className="text-input" type="email" placeholder="you@example.com"
                    value={resetEmail} onChange={e=>setResetEmail(e.target.value)} autoFocus inputMode="email"/>
                </div>
                {resetError && <div className="auth-error">{resetError}</div>}
                <div className="auth-step">
                  <button className="fg-btn fg-btn--primary" onClick={handleSendReset} disabled={resetSending||!resetEmail}>
                    {resetSending ? 'Надсилаємо...' : 'Надіслати посилання →'}
                  </button>
                  <button className="auth-link auth-link--dim" style={{height:'var(--ctl-h)'}} onClick={()=>{setResetMode(false);setResetError('')}}>← Назад</button>
                </div>
              </>)}
            </>) : (<>
              <h1 className="auth-h1">Вхід через <span className="acc">Email</span></h1>
              <p className="auth-sub">Введіть пошту та пароль від свого акаунту.</p>
              <div className="field">
                <div className="field-label">Email</div>
                <input className="text-input" type="email" placeholder="you@example.com" autoComplete="email"
                  value={email} onChange={e=>setEmail(e.target.value)} autoFocus inputMode="email"/>
              </div>
              <div className="field">
                <div className="field-label-row">
                  <div className="field-label">Пароль</div>
                  <button className="auth-link" onClick={()=>{setResetMode(true);setResetEmail(email);setResetError('');setResetDone(false)}}>Забули пароль?</button>
                </div>
                <input className="text-input" type="password" placeholder="Ваш пароль"
                  value={password} onChange={e=>setPassword(e.target.value)}
                  onKeyDown={e=>e.key==='Enter'&&handleEmailLogin()}/>
              </div>
              {phoneError && <div className="auth-error">{phoneError}</div>}
              <div className="auth-step">
                <button className="fg-btn fg-btn--primary" onClick={handleEmailLogin} disabled={sending||!email||!password}>
                  {sending?'Входимо...':'Увійти →'}
                </button>
                <div className="auth-or">немає акаунту?</div>
                <button className="fg-btn" onClick={()=>{setAuthMode('email-register');setPhoneError('')}}>Зареєструватись →</button>
              </div>
            </>)
          ) : (<>
            <h1 className="auth-h1">Реєстрація через <span className="acc">Email</span></h1>
            <p className="auth-sub">Введіть пошту та придумайте пароль.</p>
            <div className="field">
              <div className="field-label">Email</div>
              <input className="text-input" type="email" placeholder="you@example.com"
                value={email} onChange={e=>setEmail(e.target.value)} autoFocus inputMode="email"/>
            </div>
            <div className="field">
              <div className="field-label">Пароль</div>
              <input className="text-input" type="password" placeholder="Мінімум 6 символів"
                value={password} onChange={e=>setPassword(e.target.value)}
                onKeyDown={e=>e.key==='Enter'&&handleEmailRegister()}/>
            </div>
            {phoneError && <div className="auth-error">{phoneError}</div>}
            <div>
              <button className="fg-btn fg-btn--primary" onClick={handleEmailRegister} disabled={sending||!email||!password}>
                {sending?'Реєструємось...':'Зареєструватись →'}
              </button>
            </div>
            <p className="auth-foot">
              Вже є акаунт?{' '}
              <button className="auth-link" onClick={()=>{setAuthMode('email-login');setPhoneError('')}}>Увійти</button>
            </p>
          </>)}
          {/* SMS — запасний спосіб входу */}
          {!resetMode && (
            <p className="auth-foot">
              {authMode === 'sms'
                ? <button className="auth-link" onClick={()=>{setAuthMode('email-login');setPhoneError('')}}>← Увійти через Email</button>
                : <button className="auth-link auth-link--dim" onClick={()=>{setAuthMode('sms');setPhoneError('')}}>Увійти через SMS</button>}
            </p>
          )}
        </div>
      )}

      {/* ── SMS ── */}
      {step === 'sms' && (
        <div className="fade-up auth-step">
          <h1 className="auth-h1">Код з <span className="acc">SMS</span></h1>
          <p className="auth-sub">Надіслали на {formatPhone(phone)}</p>
          <div className="code-grid" onClick={()=>codeInputRef.current?.focus()}>
            {Array(6).fill(null).map((_,i)=>(
              <div key={i} className={`code-cell${i<code.length?' filled':''}${i===code.length?' active':''}`}>
                {code[i]||''}
              </div>
            ))}
          </div>
          <input
            ref={codeInputRef}
            className="code-input-hidden"
            type="tel"
            maxLength={6}
            inputMode="numeric"
            value={code}
            onChange={e=>setCode(e.target.value.replace(/\D/g,'').slice(0,6))}
            autoFocus
          />
          <div className="timer-row">
            {resendTimer>0
              ? <>Повторно надіслати через <span className="accent">{`${resendTimer} с`}</span></>
              : <button className="resend-link" onClick={handleResend} disabled={sending||resendCaptchaNeeded}>{sending?'Надсилаємо...':'Надіслати ще раз'}</button>
            }
          </div>
          {resendCaptchaNeeded && (
            <div className="auth-step pub-center">
              <p className="auth-sub">Підтвердіть для повторного відправлення</p>
              <div id="recaptcha-resend-container" style={{display:'block'}}/>
            </div>
          )}
          {!iosDevice && <div id="recaptcha-resend-container" style={{height:0,overflow:'hidden'}}/>}
          {codeError && <div className="auth-error">{codeError}</div>}
          <div>
            <button className="fg-btn fg-btn--primary" onClick={handleVerifyCode} disabled={verifying||code.length<6}>
              {verifying?'Перевіряємо...':'Підтвердити →'}
            </button>
          </div>
        </div>
      )}

      {/* ── SURVEY ── */}
      {step === 'survey' && (
        <div className="fade-up auth-step">
          <h1 className="auth-h1">Розкажи <span className="acc">про себе</span></h1>
          <p className="auth-sub">{salonOn ? 'Допоможе підібрати послугу' : 'Щоб майстер знав, як до вас звертатись'}</p>
          {(user?.email || user?.phoneNumber) && (
            <p className="auth-sub">
              Ви увійшли як <b>{user.email || user.phoneNumber}</b>.{' '}
              <button className="auth-link" onClick={handleChangeAccount}>
                Це не ви? Змінити акаунт
              </button>
            </p>
          )}

          <div className="field">
            <div className="field-label">Імʼя *</div>
            <input className="text-input" type="text" placeholder="Олександр" value={name} maxLength={40} onChange={e=>{setName(e.target.value);setSurveyNameError('')}} autoFocus/>
          </div>

          <div className="field">
            <div className="field-label">Прізвище *</div>
            <input className="text-input" type="text" placeholder="Петренко" value={surname} maxLength={39} onChange={e=>{setSurname(e.target.value);setSurveyNameError('')}}/>
          </div>
          {surveyNameError && <div className="auth-error">{surveyNameError}</div>}

          {!user?.phoneNumber && (
            <div className="field">
              <div className="field-label">Телефон *</div>
              <div className="phone-card">
                <CountrySelect className="phone-code" value={surveyIso} onChange={iso=>{setSurveyIso(iso);setSurveyPhone(v=>v.slice(0,getCountry(iso).max))}}/>
                <input
                  className="phone-input"
                  type="tel"
                  placeholder="__ ___ ____"
                  inputMode="numeric"
                  value={surveyPhone}
                  onChange={e=>setSurveyPhone(localDigits(e.target.value, getCountry(surveyIso)))}
                />
              </div>
            </div>
          )}

          <button className={`terms-survey-btn${termsAgreed?' agreed':''}`} onClick={()=>termsAgreed?setTermsAgreed(false):setTermsOpen(v=>!v)}>
            <div className="terms-survey-ico">{termsAgreed?'✓':<MetalIcon name="clipboard" size={28}/>}</div>
            <div className="terms-survey-text">
              <div className="lbl">{termsAgreed?'Прийнято':'Обовʼязково'}</div>
              <div>{termsAgreed?'Умови прийнято':'Переглянути умови'}</div>
            </div>
          </button>

          {termsOpen && !termsAgreed && (
            <div className="fg-card">
              <div className="terms-box">
                {TERMS_PARAS.map((x,i)=><p key={i} style={{marginTop:x.gap?'1.2em':0}}>{x.cut?`Скасування або перенесення запису можливі ${cutWhen}.`:x.t}</p>)}
                {LEGAL_READY && <p style={{marginTop:'1.2em'}}>Погоджуючись, ви також даєте згоду на обробку персональних даних відповідно до <a href={import.meta.env.BASE_URL + 'legal/privacy.html'} target="_blank" rel="noopener noreferrer" style={{color:'inherit',textDecoration:'underline'}}>Політики конфіденційності</a>.</p>}
              </div>
              <button className="fg-btn fg-btn--primary" onClick={()=>{setTermsAgreed(true);setTermsOpen(false)}}>
                Погоджуюсь ✓
              </button>
            </div>
          )}

          <div>
            <button className="fg-btn fg-btn--primary" onClick={handleSubmitSurvey} disabled={savingProfile||!termsAgreed||!name.trim()||!surname.trim()}>
              {savingProfile?'Зберігаємо...':'Завершити реєстрацію →'}
            </button>
          </div>
        </div>
      )}
      </div>
      {ToastEl}
    </div>
  )
}
