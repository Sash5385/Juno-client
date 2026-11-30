import LangSwitch from "../i18n/LangSwitch";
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
import './Auth.css'
import { getCountry } from '../phoneCountries'
import CountrySelect from '../CountrySelect'
import { MetalIcon } from '../MetalIcon'
import { auth } from '../firebase/config'
import { passkeysSupported, loginWithPasskey, passkeyErrorText, shouldAutoPasskey } from '../passkeys'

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
  useEffect(() => { getAdminSettings().then(s => { const h = Number(s?.bookCutoffHours); if (Number.isFinite(h) && h >= 0) setCutoffH(h) }).catch(() => {}) }, [])
  const cutWhen = cutoffH == null || cutoffH === 24 ? 'не пізніше ніж за 24 години до початку'
    : cutoffH === 0 ? 'у будь-який час до початку' : `не пізніше ніж за ${cutoffH} год до початку`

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

  // auth mode toggle: 'sms' | 'email-login' | 'email-register'
  const [authMode, setAuthMode] = useState('sms')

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
      setPhoneError('Введи коректний номер')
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
      setCodeError('Введи 6-значний код')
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
    if (!user?.phoneNumber && surveyPhone.trim().length < getCountry(surveyIso).min) { showToast('Введи коректний номер телефону'); return }
    if (!termsAgreed) { showToast('Прийми умови користування'); return }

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
        setGoogleError('Браузер заблокував вікно. Дозволь popup або використай SMS/Email')
      } else {
        setGoogleError('Не вдалось увійти через Google' + (e?.code ? ' (' + e.code + ')' : '') + '. Спробуй SMS або Email')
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
        setGoogleError('Не вдалось увійти через Google' + (e?.code ? ' (' + e.code + ')' : '') + '. Спробуй SMS або Email')
      })
      .finally(() => setGoogleLoading(false))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const getEmailErrorMessage = (code) => {
    switch (code) {
      case 'auth/wrong-password':
      case 'auth/invalid-credential': return 'Невірний email або пароль'
      case 'auth/user-not-found': return 'Акаунт з таким email не знайдено'
      case 'auth/email-already-in-use': return 'Email вже використовується. Спробуй увійти'
      case 'auth/invalid-email': return 'Невірний формат email'
      case 'auth/too-many-requests': return 'Забагато спроб. Спробуй пізніше'
      case 'auth/weak-password': return 'Пароль занадто простий (мінімум 6 символів)'
      default: return 'Помилка. Перевір дані і спробуй ще раз'
    }
  }

  // ─── EMAIL LOGIN ──────────────────────────────────────
  const handleEmailLogin = async () => {
    setPhoneError('')
    if (!email || !password) { setPhoneError('Заповни обидва поля'); return }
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
    if (!email || !password) { setPhoneError('Заповни обидва поля'); return }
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
    if (!resetEmail) { setResetError('Введи email'); return }
    setResetSending(true)
    try {
      await sendPasswordReset(resetEmail)
      setResetDone(true)
    } catch (e) {
      setResetError(e.code === 'auth/user-not-found' ? 'Акаунт з таким email не знайдено' : 'Помилка. Перевір email і спробуй ще раз')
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
      <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',padding:'12px 0'}}>
        <div style={{display:'flex',gap:6}}>
          {step === 'sms'
            ? <button className="back-btn back-btn--metal" aria-label="Назад" onClick={()=>{setStep('phone');resetRecaptcha()}}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><polyline points="15 18 9 12 15 6"/></svg>
              </button>
            : step !== 'survey'
              ? <button className="back-btn back-btn--metal" aria-label="Назад" onClick={() => nav(-1)}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><polyline points="15 18 9 12 15 6"/></svg>
                </button>
              : <button className="back-btn back-btn--metal" onClick={handleChangeAccount} aria-label="Змінити акаунт">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><polyline points="15 18 9 12 15 6"/></svg>
                </button>
          }
          {step !== 'survey' && (
            <button className="back-btn back-btn--metal" aria-label="Вперед" onClick={() => nav(1)}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><polyline points="9 18 15 12 9 6"/></svg>
            </button>
          )}
        </div>
        <div className="step-indicator">
          {[0,1,2].map(i => (
            <div key={i} className={`step-dot ${i===stepNum?'active':i<stepNum?'done':''}`}/>
          ))}
        </div>
        <div style={{display:'flex',gap:6,alignItems:'center'}}>
          <button className="back-btn back-btn--metal" onClick={() => window.location.reload()} aria-label="Оновити" style={{border:'none',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center'}}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="23 4 23 10 17 10"/>
              <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>
            </svg>
          </button>
        </div>
      </div>

      {/* ── PHONE / EMAIL ── */}
      {step === 'phone' && (
        <div className="fade-up" style={{display:'flex',flexDirection:'column'}}>
          <div style={{display:"flex",justifyContent:"flex-end",marginBottom:8}}><LangSwitch/></div>
          <div className="auth-logo-block">
            <div className="auth-logo-icon"><img src={import.meta.env.BASE_URL + 'icon-192.png'} alt="Juno"/></div>
            <div className="auth-logo-name">Juno</div>
          </div>

          {/* Вкладки */}
          <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:6,marginBottom:20,background:'var(--auth-bg, rgba(255,255,255,0.07))',border:'1px solid var(--auth-bd, rgba(255,255,255,0.16))',backdropFilter:'blur(18px)',WebkitBackdropFilter:'blur(18px)',borderRadius:14,padding:4}}>
            {[
              {id:'sms', label:<span style={{display:'inline-flex',alignItems:'center',gap:6}}><MetalIcon name="phone" size={18}/>SMS</span>},
              {id:'email-login', label:<span style={{display:'inline-flex',alignItems:'center',gap:6}}><MetalIcon name="mail" size={18}/>Email</span>},
            ].map(tab => {
              const isActive = tab.id === 'sms' ? authMode === 'sms' : (authMode === 'email-login' || authMode === 'email-register')
              return (
                <button key={tab.id} onClick={()=>{setAuthMode(tab.id);setPhoneError('')}} style={{
                  padding:'9px 0',borderRadius:11,border:'none',cursor:'pointer',fontWeight:700,fontSize:12,
                  background:isActive?'var(--auth-hi, rgba(255,255,255,0.16))':'transparent',
                  color:isActive?'var(--text)':'var(--dim)',
                  boxShadow:'none',transition:'all .15s'
                }}>{tab.label}</button>
              )
            })}
          </div>

          {/* Face ID / відбиток */}
          {passkeysSupported() && !inAppBrowser && (
            <div style={{marginBottom:8}}>
              <button
                onClick={handlePasskeySignIn}
                disabled={pkLoading}
                style={{
                  display:'flex',alignItems:'center',justifyContent:'center',gap:10,
                  width:'100%',padding:'12px 0',borderRadius:14,border:'1px solid var(--auth-bd, rgba(255,255,255,0.18))',
                  background:'var(--auth-bg, rgba(255,255,255,0.09))',backdropFilter:'blur(18px)',WebkitBackdropFilter:'blur(18px)',cursor:'pointer',fontSize:15,fontWeight:600,
                  color:'var(--text)',boxShadow:'none',transition:'all .15s'
                }}
              >
                {pkLoading ? (
                  <span style={{fontSize:14,color:'var(--dim)'}}>Завантаження...</span>
                ) : (<>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 11a7 7 0 0 1 14 0v2"/><path d="M8 11a4 4 0 0 1 8 0v3a10 10 0 0 1-2 6"/><path d="M12 11v4a6 6 0 0 1-1 3"/><path d="M5 14v2a10 10 0 0 0 1 4"/></svg>
                  Увійти за Face ID / відбитком
                </>)}
              </button>
              {pkError && <div className="auth-error" style={{marginTop:8}}>{pkError}</div>}
            </div>
          )}
          {/* Google */}
          {iosStandalone && (
            <div style={{marginBottom:12,padding:'12px 14px',borderRadius:14,border:'1px solid var(--border)',background:'var(--surface)',fontSize:12.5,lineHeight:1.55,color:'var(--dim)'}}>
              <b style={{color:'var(--text)'}}>Вхід через Google недоступний у встановленому застосунку на iPhone</b> (обмеження iOS).
              Увійдіть через <b>Email</b> або <b>SMS</b>. Якщо акаунт створено через Google — на вкладці Email натисніть
              «Забули пароль?», і ви зможете задати пароль для цієї ж пошти.
            </div>
          )}
          {!inAppBrowser && !iosStandalone && (
            <div style={{marginBottom:8}}>
              <button
                onClick={handleGoogleSignIn}
                disabled={googleLoading}
                style={{
                  display:'flex',alignItems:'center',justifyContent:'center',gap:10,
                  width:'100%',padding:'12px 0',borderRadius:14,border:'1px solid var(--auth-bd, rgba(255,255,255,0.18))',
                  background:'var(--auth-bg, rgba(255,255,255,0.09))',backdropFilter:'blur(18px)',WebkitBackdropFilter:'blur(18px)',cursor:'pointer',fontSize:15,fontWeight:600,
                  color:'var(--text)',boxShadow:'none',transition:'all .15s'
                }}
              >
                {googleLoading ? (
                  <span style={{fontSize:14,color:'var(--dim)'}}>Завантаження...</span>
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
              {googleError && <div className="auth-error" style={{marginTop:8}}>{googleError}</div>}
              <div style={{display:'flex',alignItems:'center',gap:10,margin:'14px 0 4px'}}>
                <div style={{flex:1,height:1,background:'var(--border)'}}/>
                <span style={{fontSize:12,color:'var(--dim)'}}>або</span>
                <div style={{flex:1,height:1,background:'var(--border)'}}/>
              </div>
            </div>
          )}

          {authMode === 'sms' ? (<>
            <h1 className="auth-h1">Введи свій <span className="acc">телефон</span></h1>
            <p className="auth-sub">Надішлемо SMS-код для підтвердження.</p>
            {inAppBrowser && (
              <div style={{display:'flex',alignItems:'flex-start',gap:10,marginBottom:12,padding:'12px 14px',borderRadius:14,border:'1px solid var(--border)',borderLeft:'3px solid var(--gold)',background:'var(--surface)',fontSize:12.5,lineHeight:1.55,color:'var(--dim)'}}>
                <span style={{flexShrink:0,display:'inline-flex'}}><MetalIcon name="warn" size={18}/></span>
                <span>Viber-браузер може блокувати SMS. Відкрий у <b style={{color:'var(--text)'}}>Safari</b> або скористайся <b style={{color:'var(--text)'}}>Email</b>.</span>
              </div>
            )}
            <div className="phone-card">
              <CountrySelect className="phone-code" value={phoneIso} onChange={iso=>{setPhoneIso(iso);setPhoneInput(v=>v.slice(0,getCountry(iso).max))}}/>
              <input
                className="phone-input"
                type="tel"
                placeholder="__ ___ ____"
                maxLength={getCountry(phoneIso).max}
                inputMode="numeric"
                value={phoneInput}
                onChange={e=>setPhoneInput(e.target.value.replace(/\D/g,'').slice(0,getCountry(phoneIso).max))}
                autoFocus
              />
            </div>
            <div id="recaptcha-container" style={{marginTop:8}}/>
            {iosDevice && phoneInput.length >= getCountry(phoneIso).min && !captchaSolved && (
              <p style={{fontSize:11,color:'var(--dim)',textAlign:'center',marginTop:4}}>
                Відмітьте reCAPTCHA вище щоб продовжити
              </p>
            )}
            {phoneError && <div className="auth-error">{phoneError}</div>}
            <div style={{marginTop:16}}>
              <button className="btn-primary" onClick={handleSendCode}
                disabled={sending || phoneInput.length < getCountry(phoneIso).min || (iosDevice && !captchaSolved)}>
                {sending ? 'Надсилаємо...' : 'Надіслати код →'}
              </button>
            </div>
          </>) : authMode === 'email-login' ? (
            resetMode ? (<>
              <h1 className="auth-h1">{resetDone ? <>Лист <span className="acc">надіслано</span></> : <>Відновлення <span className="acc">паролю</span></>}</h1>
              {resetDone ? (<>
                <div style={{textAlign:'center',marginTop:24}}>
                  <div style={{marginBottom:16}}><MetalIcon name="mail" size={56}/></div>
                  <p className="auth-sub">Перевір <b>{resetEmail}</b><br/>і перейди за посиланням у листі.</p>
                </div>
                <div style={{marginTop:'auto'}}>
                  <button className="btn-primary" onClick={()=>{setResetMode(false);setResetDone(false);setResetEmail('')}}>
                    Повернутись →
                  </button>
                </div>
              </>) : (<>
                <p className="auth-sub">Вкажи email — надішлемо посилання для зміни паролю.</p>
                <div className="field">
                  <div className="field-label">Email</div>
                  <input className="text-input" type="email" placeholder="you@example.com"
                    value={resetEmail} onChange={e=>setResetEmail(e.target.value)} autoFocus inputMode="email"/>
                </div>
                {resetError && <div className="auth-error">{resetError}</div>}
                <div style={{marginTop:16,display:'flex',flexDirection:'column',gap:10}}>
                  <button className="btn-primary" onClick={handleSendReset} disabled={resetSending||!resetEmail}>
                    {resetSending ? 'Надсилаємо...' : 'Надіслати посилання →'}
                  </button>
                  <button onClick={()=>{setResetMode(false);setResetError('')}} style={{
                    background:'none',border:'none',color:'var(--dim)',fontSize:13,cursor:'pointer',padding:'6px 0'
                  }}>← Назад</button>
                </div>
              </>)}
            </>) : (<>
              <h1 className="auth-h1">Вхід через <span className="acc">Email</span></h1>
              <p className="auth-sub">Введи пошту та пароль від свого акаунту.</p>
              <div className="field">
                <div className="field-label">Email</div>
                <input className="text-input" type="email" placeholder="you@example.com" autoComplete="email"
                  value={email} onChange={e=>setEmail(e.target.value)} autoFocus inputMode="email"/>
              </div>
              <div className="field">
                <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:6}}>
                  <div className="field-label" style={{margin:0}}>Пароль</div>
                  <button onClick={()=>{setResetMode(true);setResetEmail(email);setResetError('');setResetDone(false)}} style={{
                    background:'none',border:'none',color:'var(--link, var(--accent))',fontSize:12,cursor:'pointer',fontWeight:700,padding:0
                  }}>Забули пароль?</button>
                </div>
                <input className="text-input" type="password" placeholder="Ваш пароль"
                  value={password} onChange={e=>setPassword(e.target.value)}
                  onKeyDown={e=>e.key==='Enter'&&handleEmailLogin()}/>
              </div>
              {phoneError && <div className="auth-error">{phoneError}</div>}
              <div style={{marginTop:16,display:'flex',flexDirection:'column',gap:10}}>
                <button className="btn-primary" onClick={handleEmailLogin} disabled={sending||!email||!password}>
                  {sending?'Входимо...':'Увійти →'}
                </button>
                <div style={{display:'flex',alignItems:'center',gap:12,margin:'4px 0'}}>
                  <div style={{flex:1,height:1,background:'var(--border)'}}/>
                  <span style={{fontSize:12,color:'var(--dim)'}}>немає акаунту?</span>
                  <div style={{flex:1,height:1,background:'var(--border)'}}/>
                </div>
                <button onClick={()=>{setAuthMode('email-register');setPhoneError('')}} style={{
                  background:'var(--surf-lo)',border:'2px solid var(--accent)',borderRadius:14,
                  color:'var(--link, var(--accent))',fontWeight:700,cursor:'pointer',fontSize:16,padding:'12px 0',
                  boxShadow:'var(--shadow)',transition:'all .15s'
                }}>Зареєструватись →</button>
              </div>
            </>)
          ) : (<>
            <h1 className="auth-h1">Реєстрація через <span className="acc">Email</span></h1>
            <p className="auth-sub">Введи пошту та придумай пароль.</p>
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
            <div style={{marginTop:16}}>
              <button className="btn-primary" onClick={handleEmailRegister} disabled={sending||!email||!password}>
                {sending?'Реєструємось...':'Зареєструватись →'}
              </button>
            </div>
            <p style={{textAlign:'center',fontSize:13,color:'var(--dim)',marginTop:16}}>
              Вже є акаунт?{' '}
              <button onClick={()=>{setAuthMode('email-login');setPhoneError('')}} style={{
                background:'none',border:'none',color:'var(--link, var(--accent))',fontWeight:700,cursor:'pointer',fontSize:13,padding:0
              }}>Увійти</button>
            </p>
          </>)}
        </div>
      )}

      {/* ── SMS ── */}
      {step === 'sms' && (
        <div className="fade-up" style={{display:'flex',flexDirection:'column'}}>
          <h1 className="auth-h1" style={{marginTop:16}}>Код з <span className="acc">SMS</span></h1>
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
              ? <>Повторно надіслати через <span className="accent">{resendTimer} сек</span></>
              : <button className="resend-link" onClick={handleResend} disabled={sending||resendCaptchaNeeded}>{sending?'Надсилаємо...':'Надіслати ще раз'}</button>
            }
          </div>
          {resendCaptchaNeeded && (
            <div style={{marginTop:12,textAlign:'center'}}>
              <p style={{fontSize:12,color:'var(--dim)',marginBottom:8}}>Підтвердіть для повторного відправлення</p>
              <div id="recaptcha-resend-container" style={{display:'block'}}/>
            </div>
          )}
          {!iosDevice && <div id="recaptcha-resend-container" style={{height:0,overflow:'hidden'}}/>}
          {codeError && <div className="auth-error">{codeError}</div>}
          <div className="bottom-spacer">
            <button className="btn-primary" onClick={handleVerifyCode} disabled={verifying||code.length<6}>
              {verifying?'Перевіряємо...':'Підтвердити →'}
            </button>
          </div>
        </div>
      )}

      {/* ── SURVEY ── */}
      {step === 'survey' && (
        <div className="fade-up" style={{display:'flex',flexDirection:'column'}}>
          <h1 className="auth-h1" style={{marginTop:8}}>Розкажи <span className="acc">про себе</span></h1>
          <p className="auth-sub">{salonOn ? 'Допоможе підібрати послугу' : 'Допоможе підібрати програму навчання'}</p>
          {(user?.email || user?.phoneNumber) && (
            <p className="auth-sub" style={{marginTop:-6}}>
              Ви увійшли як <b>{user.email || user.phoneNumber}</b>.{' '}
              <button onClick={handleChangeAccount} style={{background:'none',border:'none',padding:0,color:'var(--accent)',fontWeight:700,cursor:'pointer',fontSize:'inherit'}}>
                Це не ви? Змінити акаунт
              </button>
            </p>
          )}

          <div className="field">
            <div className="field-label">Імʼя *</div>
            <input className="text-input" type="text" placeholder="Олександр" value={name} onChange={e=>{setName(e.target.value);setSurveyNameError('')}} autoFocus/>
          </div>

          <div className="field">
            <div className="field-label">Прізвище *</div>
            <input className="text-input" type="text" placeholder="Петренко" value={surname} onChange={e=>{setSurname(e.target.value);setSurveyNameError('')}}/>
          </div>
          {surveyNameError && <div className="auth-error" style={{marginTop:-8,marginBottom:8}}>{surveyNameError}</div>}

          {!user?.phoneNumber && (
            <div className="field">
              <div className="field-label">Телефон *</div>
              <div className="phone-card" style={{marginTop:0}}>
                <CountrySelect className="phone-code" value={surveyIso} onChange={iso=>{setSurveyIso(iso);setSurveyPhone(v=>v.slice(0,getCountry(iso).max))}}/>
                <input
                  className="phone-input"
                  type="tel"
                  placeholder="__ ___ ____"
                  maxLength={getCountry(surveyIso).max}
                  inputMode="numeric"
                  value={surveyPhone}
                  onChange={e=>setSurveyPhone(e.target.value.replace(/\D/g,'').slice(0,getCountry(surveyIso).max))}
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
            <div style={{background:'var(--surface)',borderRadius:14,padding:'14px 16px',marginTop:-8,marginBottom:12,boxShadow:'var(--shadow)'}}>
              <div style={{fontSize:12,lineHeight:1.7,color:'var(--dim)',maxHeight:200,overflowY:'auto'}}>
                {TERMS_PARAS.map((x,i)=><p key={i} style={{margin:0,marginTop:x.gap?'1.7em':0}}>{x.cut?`Скасування або перенесення запису можливі ${cutWhen}.`:x.t}</p>)}
              </div>
              <button className="btn-primary" style={{marginTop:12}} onClick={()=>{setTermsAgreed(true);setTermsOpen(false)}}>
                Погоджуюсь ✓
              </button>
            </div>
          )}

          <div className="bottom-spacer">
            <button className="btn-primary" onClick={handleSubmitSurvey} disabled={savingProfile||!termsAgreed||!name.trim()||!surname.trim()}>
              {savingProfile?'Зберігаємо...':'Завершити реєстрацію →'}
            </button>
          </div>
        </div>
      )}
      {ToastEl}
    </div>
  )
}
