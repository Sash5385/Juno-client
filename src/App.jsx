import { Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom'
import { peekRedirectAfterLogin, saveRedirectAfterLogin } from './utils/redirectAfterLogin'

// Неавторизований вхід за глибоким посиланням (напр. пуш ?review=...) — запам'ятати ціль і повернутись після входу
function SaveRedirect({ to }) {
  const location = useLocation()
  if (location.search) saveRedirectAfterLogin(location.pathname, location.search)
  return <Navigate to={to} replace />
}

// /book: рішення «гість чи кабінет» — лише при відкритті (вхід посеред гостьового запису не перериває його)
function GuestRoute({ user, profile, onProfileSaved }) {
  const location = useLocation()
  // демо: /book?guest=1 — показати гостьовий запис (у демо клієнт завжди «увійшов»)
  const [toCabinet] = useState(() => !!(user && profile) && !(DEMO && new URLSearchParams(location.search).has('guest')))
  if (toCabinet) return <Navigate to={'/cabinet' + location.search} replace />
  return <GuestBook onProfileSaved={onProfileSaved} />
}
import { useEffect, useState, lazy, Suspense } from 'react'
import { onAuthStateChanged } from 'firebase/auth'
import { Capacitor } from '@capacitor/core'
import { auth } from './firebase/config'
import {
  getUserProfile, subscribeUserAdminFields, updateUserProfile,
  setCurrentTenant, loadStoredTenant, resolveSlug, getCurrentSlug, getAdminSettings,
} from './firebase/db'
import { startTerms } from './terms'
// Push (firebase/messaging) вантажимо ліниво після входу — не тягнемо його в стартовий файл
const loadPush = () => import('./firebase/push')
import { useAppUpdate } from './hooks/useAppUpdate'
import { useLicense, isLicenseReadOnly, LicenseContext } from './hooks/useLicense'
import { useToast } from './hooks/useToast'
import { consumeBackHandler } from './hooks/useBackButton'
import { DEMO, DEMO_IID, DEMO_SLUG } from './demo/demoMode'

// Сторінки вантажимо ліниво: на старті — лише потрібна, решта окремими файлами (швидший перший показ)
const Auth = lazy(() => import('./pages/Auth'))
const GuestBook = lazy(() => import('./pages/GuestBook'))
const PasskeyOffer = lazy(() => import('./PasskeyOffer')) // лише після входу — не тягнемо WebAuthn у стартовий файл
// Кабінет — найчастіша сторінка (повернення вже залогінених клієнтів): починаємо качати його одразу,
// паралельно з перевіркою входу, а не після неї — без «водоспаду» запитів.
const loadCabinet = () => import('./pages/Cabinet')
const cabinetPreload = loadCabinet()
const Cabinet = lazy(() => cabinetPreload.catch(loadCabinet))
const Landing = lazy(() => import('./pages/Landing'))
const About = lazy(() => import('./pages/About'))
const SalonPage = lazy(() => import('./pages/SalonPage'))
const PageFallback = () => <div style={{display:'flex',justifyContent:'center',padding:'80px 0'}}><div className="spinner"/></div>
import { setCurrency } from './currency'
import { MetalIcon } from './MetalIcon'

// ─── PWA INSTALL PROMPT (пропонуємо зберегти застосунок лише при
// першому вході — раз показали (banner з'явився), більше не пропонуємо,
// незалежно від того, встановив користувач чи закрив). Android/Chrome —
// нативний beforeinstallprompt; iOS Safari його не підтримує, тож для
// iPhone показуємо власну підказку "Поділитися → На екран Домівка".
// У нативному Capacitor-застосунку (вже встановлений) банер не потрібен.
const IOS_UA_RE = /iphone|ipad|ipod/i
const isIOSDevice = () =>
  IOS_UA_RE.test(window.navigator.userAgent) ||
  (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1) // iPadOS під виглядом Mac
const isStandaloneMode = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true

// beforeinstallprompt приходить ОДИН раз одразу після старту — задовго до того, як
// користувач увійде і змонтується підказка після входу. Тому ловимо його глобально.
let _deferredInstall = null
const _installSubs = new Set()
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); _deferredInstall = e; _installSubs.forEach(f => f())
  })
  window.addEventListener('appinstalled', () => {
    _deferredInstall = null
    try { localStorage.setItem('pwa_installed', '1') } catch { /* ignore */ }
    _installSubs.forEach(f => f())
  })
}
function useInstallPrompt() {
  const [, force] = useState(0)
  useEffect(() => {
    const f = () => force(n => n + 1)
    _installSubs.add(f)
    return () => { _installSubs.delete(f) }
  }, [])
  let installed = isStandaloneMode()
  try { if (localStorage.getItem('pwa_installed') === '1') installed = true } catch { /* ignore */ }
  return { deferredPrompt: _deferredInstall, installed }
}

// Підказка "Встановити на головний екран" ПІСЛЯ ВХОДУ. Показується автоматично
// (через пару секунд після входу), якщо застосунок ще не встановлений. "Пізніше"
// відкладає підказку на 7 днів; встановлений застосунок більше не турбуємо.
// iPhone: нативного діалогу немає — показуємо кроки "Поділитися → На екран Домой".
const INSTALL_SNOOZE_KEY = 'pwa_install_snooze_until'
function InstallPrompt({ active }) {
  const { deferredPrompt, installed } = useInstallPrompt()
  const ios = isIOSDevice()
  const [open, setOpen] = useState(false)
  const [hidden, setHidden] = useState(false)
  let snoozed = false
  try { snoozed = Number(localStorage.getItem(INSTALL_SNOOZE_KEY) || 0) > Date.now() } catch { /* ignore */ }
  const eligible = active && !hidden && !snoozed && !installed && !Capacitor.isNativePlatform() && (!!deferredPrompt || ios)

  useEffect(() => {
    if (!eligible) { setOpen(false); return }
    const t = setTimeout(() => setOpen(true), 2500)
    return () => clearTimeout(t)
  }, [eligible])

  if (!eligible || !open) return null

  const snooze = (days) => {
    try { localStorage.setItem(INSTALL_SNOOZE_KEY, String(Date.now() + days * 86400000)) } catch { /* ignore */ }
    setHidden(true)
  }
  const install = async () => {
    if (!deferredPrompt) return
    deferredPrompt.prompt()
    const choice = await deferredPrompt.userChoice.catch(() => null)
    if (choice?.outcome === 'accepted') {
      try { localStorage.setItem('pwa_installed', '1') } catch { /* ignore */ }
      setHidden(true)
    } else snooze(7)
  }

  return (
    <div style={{
      position:'fixed', left:12, right:12, bottom:'calc(env(safe-area-inset-bottom,0px) + 100px)', zIndex:210, maxWidth:460, marginInline:'auto',
      background:'var(--surface)', border:'1px solid var(--border)', borderRadius:18, padding:'14px 16px',
      boxShadow:'0 12px 36px rgba(0,0,0,0.5)', maxHeight:'calc(100dvh - 170px)', overflowY:'auto',
    }}>
      <div style={{display:'flex', alignItems:'center', gap:10}}>
        <img src={import.meta.env.BASE_URL + 'icon-192.png'} alt="" style={{width:40, height:40, borderRadius:10, flexShrink:0}} />
        <div style={{flex:1, minWidth:0}}>
          <div style={{fontSize:14, fontWeight:800, color:'var(--text)'}}>Додайте Juno на головний екран</div>
          <div style={{fontSize:12, color:'var(--dim)', marginTop:2}}>Запис в один дотик і сповіщення про запис</div>
        </div>
      </div>
      {ios && !deferredPrompt && (
        <ol style={{margin:'12px 0 0', paddingLeft:20, fontSize:12.5, lineHeight:1.6, color:'var(--text)'}}>
          <li>Натисніть <b>«Поділитися»</b> <span style={{fontSize:15}}>⬆︎</span> внизу Safari</li>
          <li>Оберіть <b>«На екран Домой»</b></li>
          <li>Натисніть <b>«Додати»</b> та відкрийте Juno з екрана. Увійдіть там ще раз — вхід з Safari на iPhone не переноситься</li>
        </ol>
      )}
      <div style={{display:'flex', gap:8, marginTop:12}}>
        {deferredPrompt && (
          <button onClick={install} style={{
            flex:'1 1 0', padding:'10px 14px', borderRadius:12, border:'none', cursor:'pointer',
            fontSize:13, fontWeight:800, color:'var(--on-accent, #fff)',
            background:'linear-gradient(145deg,var(--acc-hi),var(--accent))',
          }}>Встановити</button>
        )}
        <button onClick={() => snooze(ios && !deferredPrompt ? 30 : 7)} style={{
          flex:'1 1 0', padding:'10px 14px', borderRadius:12, border:'1px solid var(--border)', cursor:'pointer',
          fontSize:13, fontWeight:700, color:'var(--dim)', background:'transparent', whiteSpace:'nowrap',
        }}>{ios && !deferredPrompt ? 'Зрозуміло' : 'Пізніше'}</button>
      </div>
    </div>
  )
}

export default function App() {
  const navigate = useNavigate()
  const location = useLocation()
  const { ToastEl } = useToast()
  const [user, setUser] = useState(null)
  const [profile, setProfile] = useState(null)
  const [loading, setLoading] = useState(true)
  // undefined = ще визначаємо, null = посилання-майстра нема, string = iid
  const [tenantIid, setTenantIid] = useState(undefined)
  // true лише коли в URL БУВ /i/{slug}, але він не резолвнувся (справді
  // "недійсне посилання") — на відміну від голого заходу на домен без
  // жодного slug узагалі, де показуємо About() замість помилки.
  const [tenantResolveFailed, setTenantResolveFailed] = useState(false)
  const [, setCurV] = useState(0) // перемальовує ціни після завантаження валюти майстра
  const license = useLicense(tenantIid)
  const { needRefresh, updateServiceWorker, isUpdating } = useAppUpdate()
  // Банер оновлення висить над навігацією: поки він є, прокрутка отримує додатковий нижній відступ (див. global.css)
  useEffect(() => {
    document.body.classList.toggle('has-update-banner', !!needRefresh)
    return () => document.body.classList.remove('has-update-banner')
  }, [needRefresh])

  // Визначаємо, до якого майстра підключений цей студент — застосунок
  // мультитенантний, спільний для студентів РІЗНИХ майстрів. Джерело:
  // посилання-запрошення /i/{slug} (одноразово прив'язує пристрій до
  // майстра) або збережений з попереднього візиту iid.
  useEffect(() => {
    if (DEMO) { // ?demo=1: вигаданий майстер; /i/{slug} (перехід зі сторінки демо-салону) → кабінет того ж демо-майстра
      setCurrentTenant(DEMO_IID, DEMO_SLUG); setTenantIid(DEMO_IID)
      const dm = location.pathname.match(/^\/i\/[^/]+/)
      if (dm) navigate((location.pathname.slice(dm[0].length) || '/') + location.search + location.hash, { replace: true })
      return
    }
    // Slug береться з /i/{slug} АБО з ?i={slug}: параметр ми самі лишаємо в адресі
    // (див. ефект нижче), щоб ярлик "На екран Домой" (iOS зберігає ПОТОЧНУ адресу
    // сторінки, а сховище PWA на iPhone ізольоване від Safari) відкривався вже
    // прив'язаним до свого майстра, а не на голому домені.
    const m = location.pathname.match(/^\/i\/([^/]+)/)
    const qSlug = new URLSearchParams(location.search).get('i')
    const rawSlug = m ? m[1] : qSlug
    if (rawSlug) {
      const slug = decodeURIComponent(rawSlug)
      const withSlug = (search, s) => {
        const p = new URLSearchParams(search)
        if (s) p.set('i', s); else p.delete('i')
        const str = p.toString()
        return str ? '?' + str : ''
      }
      // Немає мережі — це ще не «недійсне посилання»: беремо збереженого майстра або пробуємо знову
      const tryResolve = async () => {
        for (let wait = 1000; ; wait = Math.min(wait * 2, 10000)) {
          try { return await resolveSlug(slug) } catch (e) {
            const st = loadStoredTenant()
            if (st && st.slug === slug) return st.iid
            if (/permission/i.test(String(e?.code || e?.message || ''))) throw e
            await new Promise(r => setTimeout(r, wait))
          }
        }
      }
      tryResolve().then(iid => {
        const rest = m ? (location.pathname.slice(m[0].length) || '/') : location.pathname
        if (iid) {
          setCurrentTenant(iid, slug)
          setTenantIid(iid)
          navigate(rest + withSlug(location.search, slug) + location.hash, { replace: true })
          return
        }
        // slug із ?i= застарів, але є збережений майстер — працюємо з ним
        const stored = !m ? loadStoredTenant() : null
        if (stored) {
          setTenantIid(stored.iid)
          navigate(rest + withSlug(location.search, stored.slug) + location.hash, { replace: true })
          return
        }
        setTenantIid(null)
        setTenantResolveFailed(true)
        navigate(rest + withSlug(location.search, null) + location.hash, { replace: true })
      }).catch(() => { setTenantIid(null); setTenantResolveFailed(true) })
      return
    }
    const stored = loadStoredTenant()
    setTenantIid(stored ? stored.iid : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Персональний манифест: /i/{slug}/manifest.webmanifest (firebase.json віддає один
  // файл, а start_url "./" резолвиться відносно цієї адреси). iPhone (iOS 16.4+) бере
  // адресу запуску ярлика з манифесту, а не зі сторінки — зі статичним start_url "/"
  // ярлик завжди відкривався на голому домені без майстра.
  // Напрямок послуг майстра (admin_settings/direction): підміняє «майстер/клієнт/запис» у тексті
  useEffect(() => {
    if (!tenantIid) return
    getAdminSettings().then(s => { startTerms(s?.direction); setCurrency(s?.currency); setCurV(v => v + 1) }).catch(() => {})
  }, [tenantIid])

  useEffect(() => {
    if (!tenantIid) return
    const slug = getCurrentSlug()
    if (!slug) return
    const link = document.querySelector('link[rel="manifest"]')
    const href = `${import.meta.env.BASE_URL}i/${encodeURIComponent(slug)}/manifest.webmanifest`
    if (link) link.setAttribute('href', href)
    else {
      const l = document.createElement('link')
      l.rel = 'manifest'; l.href = href
      document.head.appendChild(l)
    }
  }, [tenantIid])

  // Тримаємо ?i={slug} в адресі на КОЖНІЙ сторінці: інакше після першої ж
  // навігації адреса стає без майстра, і ярлик, доданий на екран Домой
  // (iPhone), відкривається як "спільний сайт" без прив'язки до клієнта/майстра.
  useEffect(() => {
    if (!tenantIid) return
    const slug = getCurrentSlug()
    if (!slug) return
    const p = new URLSearchParams(location.search)
    if (p.get('i') === slug) return
    // <Navigate> щойно вже перейшов далі, а цей рендер ще зі старою адресою: не повертаємо назад (інакше — порожній екран);
    // ефект спрацює знову на новій адресі
    const base = import.meta.env.BASE_URL.replace(/\/$/, '')
    if ((window.location.pathname.slice(base.length) || '/') !== location.pathname) return
    p.set('i', slug)
    navigate({ pathname: location.pathname, search: '?' + p.toString(), hash: location.hash }, { replace: true, state: location.state })
  }, [tenantIid, location.pathname, location.search])

  // Знижка/ціна/VIP, які майстер змінив, поки клієнт у застосунку, підтягуються наживо (без перезаходу)
  useEffect(() => {
    if (!user?.uid || !profile) return
    return subscribeUserAdminFields(user.uid, fields => setProfile(p => (p ? { ...p, ...fields } : p)))
  }, [user?.uid, !!profile])

  useEffect(() => {
    if (tenantIid === undefined) return // ще визначаємо майстра
    if (!tenantIid) { setLoading(false); return } // посилання-майстра нема
    const unsub = onAuthStateChanged(auth, async (u) => {
      // user і profile ставимо разом, коли профіль прочитано: інакше наявному клієнту на повільній мережі показувалась анкета нового
      if (u) {
        // Збій мережі — повторюємо, доки не прочитаємо (раніше лишався вічний індикатор завантаження)
        let p
        for (let wait = 1500; ; wait = Math.min(wait * 2, 15000)) {
          try { p = await getUserProfile(u.uid); break } catch { await new Promise(r => setTimeout(r, wait)) }
          if (auth.currentUser?.uid !== u.uid) return
        }
        setProfile(p)
        setUser(u)
        // Зберігаємо реферальний код якщо є ?ref= в URL
        // Лише коли анкета вже є: інакше створили б порожній профіль і майстер отримав би «Новий клієнт» без імені й номера
        if (p?.name && !p.referredBy) {
          const refParam = new URLSearchParams(window.location.search).get('ref')
          if (refParam && refParam !== u.uid) {
            updateUserProfile(u.uid, { referredBy: refParam }).catch(() => {})
          }
        }
      } else {
        setProfile(null)
        setUser(null)
      }
      setLoading(false)
    })
    return unsub
  }, [tenantIid])

  // Сповіщення — лише коли анкету заповнено (токен до анкети створював вузол клієнта без імені й телефону)
  const hasName = !!profile?.name
  useEffect(() => {
    if (!user?.uid || !hasName) return
    loadPush().then(m => m.requestNotificationPermission(user.uid)).catch(() => {})
  }, [user?.uid, hasName])

  // Натиснули на push, а вікно вже відкрите: сторінкою керує інший service worker, тож він просить перейти сам застосунок
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    const onMsg = (e) => {
      const url = e.data?.type === 'dp-open' && typeof e.data.url === 'string' ? e.data.url : ''
      if (url.startsWith(window.location.origin + import.meta.env.BASE_URL)) window.location.assign(url)
    }
    navigator.serviceWorker.addEventListener('message', onMsg)
    return () => navigator.serviceWorker.removeEventListener('message', onMsg)
  }, [])

  useEffect(() => {
    if (!user) return
    let unsub = null, cancelled = false
    loadPush().then(({ onForegroundMessage, getFirebaseSwReg }) => { if (cancelled) return; unsub = onForegroundMessage((payload) => {
      // Data-only push — payload.notification тут завжди undefined, тому
      // title/body бралися з нього ніколи не існуючого поля.
      const title = payload.data?.title || 'Juno'
      const body = payload.data?.body || ''
      const url = payload.data?.url || '/'
      if (Notification.permission !== 'granted') return
      if ('serviceWorker' in navigator) {
        getFirebaseSwReg().then(reg => {
          if (!reg) return
          reg.showNotification(title, {
            body,
            icon: import.meta.env.BASE_URL + 'icon-192.png',
            badge: import.meta.env.BASE_URL + 'badge-dp.png',
            // Унікальний tag — інакше друге повідомлення поспіль тихо замінює перше.
            tag: payload.data?.tag || ('drivepad-notif-' + Date.now()),
            requireInteraction: true,
            data: { url },
          })
        }).catch(() => {
          new Notification(title, { body, icon: import.meta.env.BASE_URL + 'icon-192.png' })
        })
      } else {
        new Notification(title, { body, icon: import.meta.env.BASE_URL + 'icon-192.png' })
      }
    }) }).catch(() => {})
    return () => { cancelled = true; if (typeof unsub === 'function') unsub() }
  }, [user])

  // Апаратна кнопка "назад" (Android): спершу закриває відкриту модалку/шторку,
  // потім робить крок назад по історії застосунку, і лише як останній варіант
  // згортає застосунок (а не закриває його повністю)
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return
    let handle, off = false
    import('@capacitor/app').then(({ App: CapacitorApp }) => CapacitorApp.addListener('backButton', ({ canGoBack }) => {
      if (consumeBackHandler()) return
      if (canGoBack) {
        navigate(-1)
      } else {
        CapacitorApp.minimizeApp().catch(() => CapacitorApp.exitApp())
      }
    })).then(h => { if (off) h.remove(); else handle = h }).catch(() => {})
    return () => { off = true; handle?.remove() }
  }, [navigate])

  const reloadProfile = async () => {
    if (!auth.currentUser) return
    const p = await getUserProfile(auth.currentUser.uid)
    setProfile(p)
  }

  // Публічна сторінка салону /s/{slug} — не залежить від майстра й входу
  const salonMatch = location.pathname.match(/^\/s\/([a-z0-9-]{3,40})\/?$/)
  if (salonMatch) return <Suspense fallback={<PageFallback/>}><SalonPage slug={salonMatch[1]} /></Suspense>

  if (loading) {
    return (
      <div style={{
        display:'flex', alignItems:'center', justifyContent:'center',
        minHeight:'100vh', background:'var(--bg)',
        paddingTop:'env(safe-area-inset-top, 0px)', paddingBottom:'env(safe-area-inset-bottom, 0px)'
      }}>
        <div className="spinner" />
      </div>
    )
  }

  if (!tenantIid) {
    if (!tenantResolveFailed) {
      return (
        <>
        <Suspense fallback={<PageFallback/>}><About/></Suspense>
        </>
      )
    }
    return (
      <>
      <div style={{
        display:'flex', alignItems:'center', justifyContent:'center',
        minHeight:'100vh', background:'var(--bg)', padding:20, textAlign:'center',
        paddingTop:'calc(20px + env(safe-area-inset-top, 0px))', paddingBottom:'calc(20px + env(safe-area-inset-bottom, 0px))'
      }}>
        <div>
          <div style={{ marginBottom:12 }}><MetalIcon name="link" size={48}/></div>
          <p>Це посилання недійсне або застаріле.</p>
          <p>Зверніться до вашого майстра за коректним посиланням для запису.</p>
        </div>
      </div>
      </>
    )
  }

  const licenseReadOnly = isLicenseReadOnly(license)

  return (
    <LicenseContext.Provider value={{ readOnly: licenseReadOnly }}>
    <>
    {user && profile && <Suspense fallback={null}><PasskeyOffer/></Suspense>}
    <Suspense fallback={<PageFallback/>}>
    <Routes>
      {/* Лендінг — тільки для не авторизованих */}
      <Route path="/" element={
        user && profile
          ? <Navigate to="/cabinet" replace />
          : <Landing user={user} profile={profile} />
      } />

      {/* Старий публічний розклад (типи «Стандарт/Індивідуальний» замість послуг майстра) — тепер одразу вхід і вкладка «Запис» */}
      <Route path="/schedule" element={<Navigate to={user && profile ? '/cabinet' : '/auth'} replace />} />

      {/* Авторизація */}
      <Route path="/auth" element={
        user && profile
          ? <Navigate to={peekRedirectAfterLogin()} replace />
          : <Auth user={user} profile={profile} onProfileSaved={reloadProfile} />
      } />

      {/* Гостьовий запис без реєстрації (вже з профілем — одразу кабінет) */}
      <Route path="/book" element={<GuestRoute user={user} profile={profile} onProfileSaved={reloadProfile} />} />

      {/* Лендінг для авторизованих — перегляд без виходу */}
      <Route path="/home" element={<Landing user={user} profile={profile} />} />

      {/* Кабінет */}
      <Route path="/cabinet/*" element={
        user && profile
          ? <Cabinet user={user} profile={profile} onProfileUpdate={reloadProfile} />
          : <SaveRedirect to="/" />
      } />

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Suspense>
    {needRefresh && (
      <div className={`update-banner${isUpdating ? ' update-banner--loading' : ''}`} onClick={updateServiceWorker}>
        {isUpdating
          ? <><span className="update-spinner" /> Оновлення...</>
          : <>Доступне оновлення — натисніть, щоб оновити</>
        }
      </div>
    )}
    {ToastEl}
    <InstallPrompt active={!!(user && profile)}/>
    </>
    </LicenseContext.Provider>
  )
}
