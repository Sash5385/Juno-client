// firebase-messaging-sw.js
// Кладеться в /public/ — Firebase повинен мати доступ за URL /firebase-messaging-sw.js

importScripts('https://www.gstatic.com/firebasejs/13.5.1/firebase-app-compat.js')
importScripts('https://www.gstatic.com/firebasejs/13.5.1/firebase-messaging-compat.js')

// База застосунку виводиться з розташування SW (працює і на '/', і під '/junoclient/').
const BASE = new URL('./', self.location).pathname

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', () => self.clients.claim())

firebase.initializeApp({
  apiKey: "AIzaSyDu4tWzXFZWWlaJGuhlibDKz1U96Uk3Q74",
  authDomain: "juno-booking.firebaseapp.com",
  databaseURL: "https://juno-booking-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "juno-booking",
  storageBucket: "juno-booking.firebasestorage.app",
  messagingSenderId: "852885730629",
  appId: "1:852885730629:web:9a8f34b87d2538541cba2c"
})

const messaging = firebase.messaging()

messaging.onBackgroundMessage((payload) => {
  // Раніше тут була перевірка "чи є видима вкладка" з раннім return — але
  // Firebase SDK і так сам розводить foreground (onMessage) і фонові
  // (onBackgroundMessage) повідомлення; ця додаткова перевірка based on
  // client.visibilityState на Android/PWA часто застаріла (вкладка у фоні,
  // а visibilityState ще "visible"), і сповіщення тихо не показувалось
  // узагалі — ні тут, ні у foreground-обробнику (бо JS вкладки не активний).
  // Data-only push (без top-level/webpush "notification") — payload.notification
  // тут завжди undefined, тому title/body й досі бралися з нього ніколи не
  // існуючого поля, і фонове сповіщення завжди показувалось порожнім.
  const title = payload.data?.title || 'Juno'
  const url = payload.data?.url || self.location.origin + BASE + 'cabinet'
  const options = {
    body: payload.data?.body || '',
    icon: BASE + 'icon-192.png',
    badge: BASE + 'badge-dp.png', // монохромний «DP» для шторки сповіщень
    // Унікальний tag — з тим самим сталим tag кожне наступне повідомлення
    // (напр. друге в чаті поспіль) тихо замінює попереднє сповіщення без
    // нового звуку/вібрації на деяких Android/Chrome.
    tag: payload.data?.tag || ('drivepad-notif-' + Date.now()),
    requireInteraction: true,
    vibrate: [200, 100, 200],
    data: { url, ...(payload.data || {}) },
  }
  self.registration.showNotification(title, options)
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const data = e.notification.data || {}
  const target = data.url || self.location.origin + BASE + 'cabinet'
  const fullUrl = target.startsWith('http') ? target : (self.location.origin + BASE + target.replace(/^\//, ''))
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.startsWith(self.location.origin + BASE) && 'focus' in c) {
          c.focus()
          // Вкладкою керує інший service worker (sw.js) — тоді navigate недоступний, просимо перейти сам застосунок
          return c.navigate(fullUrl).catch(() => c.postMessage({ type: 'dp-open', url: fullUrl }))
        }
      }
      if (clients.openWindow) return clients.openWindow(fullUrl)
    })
  )
})
