import { initializeApp } from 'firebase/app'
import { getAuth, connectAuthEmulator } from 'firebase/auth'
import { getDatabase, goOffline, connectDatabaseEmulator } from 'firebase/database'
import { DEMO, DEMO_USER } from '../demo/demoMode'
import { detectLang } from '../i18n'

// Беремо з .env (Vite автоматично підставляє import.meta.env.VITE_*)
// Якщо .env немає — fallback на дефолти (треба підставити вручну)
// iPhone (Safari/ярлик) блокує сховище між різними доменами: вхід через Google робить
// редірект на juno-booking.firebaseapp.com і назад на juno-booking-client.web.app, а результат
// входу лишається в "чужому" сховищі — користувач повертається невійшовшим. Firebase Hosting
// віддає /__/auth/handler на КОЖНОМУ домені сайту, тож на iOS робимо authDomain тим самим,
// що й у сайту (same-origin). Потрібно один раз додати
// https://juno-booking-client.web.app/__/auth/handler в Authorized redirect URIs OAuth-клієнта
// (Google Cloud Console → Credentials). На інших платформах — як раніше.
function defaultAuthDomain() {
  const fallback = 'juno-booking.firebaseapp.com'
  try {
    const ua = navigator.userAgent
    const ios = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    const host = window.location.host
    if (ios && /\.(web\.app|firebaseapp\.com)$|(^|\.)aldemi\.com\.ua$/.test(host)) return host
  } catch { /* ignore */ }
  return fallback
}

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || "AIzaSyDu4tWzXFZWWlaJGuhlibDKz1U96Uk3Q74",
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || defaultAuthDomain(),
  databaseURL: import.meta.env.VITE_FIREBASE_DATABASE_URL || "https://juno-booking-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || "juno-booking",
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || "juno-booking.firebasestorage.app",
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || "852885730629",
  appId: import.meta.env.VITE_FIREBASE_APP_ID || "1:852885730629:web:9a8f34b87d2538541cba2c"
}

// Під підшляхом (спільний origin з адмінкою) — іменований app, щоб Auth-сховище не збігалося.
export const app = import.meta.env.BASE_URL === '/' ? initializeApp(firebaseConfig) : initializeApp(firebaseConfig, 'juno-client')
// Демо (?demo=1): фейковий вхід клієнта без звернень до Firebase Auth/бази.
const demoAuth = {
  currentUser: { ...DEMO_USER, getIdToken: async () => 'demo' },
  onAuthStateChanged(cb) { setTimeout(() => cb(demoAuth.currentUser), 0); return () => {} },
  signOut: async () => {},
}
export const auth = DEMO ? demoAuth : getAuth(app)
if (!DEMO) auth.languageCode = detectLang() // листи й SMS Firebase — мовою інтерфейсу
export const db = getDatabase(app)
if (DEMO) goOffline(db) // демо: жодних з'єднань зі справжньою базою
// Лише для e2e-тестів (збірка з VITE_EMULATOR=1): локальні емулятори Firebase замість справжніх Auth/бази
if (import.meta.env.VITE_EMULATOR === '1' && !DEMO) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true })
  connectDatabaseEmulator(db, '127.0.0.1', 9000)
}
// App Check (захист бази/функцій від запитів не з нашого застосунку). Ключ сайту reCAPTCHA Enterprise — публічний
// (Firebase Console → App Check → Fraud Defense). Режим у консолі — лише моніторинг, доки не ввімкнуто Enforce.
// Ключ сайту публічний (як apiKey). Без App Check: e2e на емуляторах і Android (у WebView домен не проходить перевірку).
const APPCHECK_KEY = import.meta.env.VITE_EMULATOR === '1' || (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.()) ? ''
  : (import.meta.env.VITE_APPCHECK_KEY || '6LeHfUcuAAAAAFiSJlq-tMIHYcaYqMogapvsF4kC');
if (APPCHECK_KEY && !DEMO) {
  import("firebase/app-check").then(({ initializeAppCheck, ReCaptchaEnterpriseProvider }) => {
    try { initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(APPCHECK_KEY), isTokenAutoRefreshEnabled: true }); }
    catch (e) { console.warn("AppCheck:", e?.message); }
  }).catch(() => {});
}
