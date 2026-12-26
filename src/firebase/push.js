import { deleteToken, getMessaging, getToken, onMessage } from 'firebase/messaging'
import { remove, set } from 'firebase/database'
import { app } from './config'
import { iRef } from './db'
import { DEMO } from '../demo/demoMode'

// VAPID-ключ навмисно НЕ задаємо: раніше тут стояв ключ проєкту ID4, а DrivePad працює на
// іншому проєкті (drivepad-86fe1) — Firebase відхиляв getToken, токени клієнтів не
// зберігались. Без vapidKey SDK бере ключ за замовчуванням, який працює для будь-якого проєкту.

let messaging = null

// Стабільний id цього браузера/пристрою — щоб токени з різних пристроїв
// (ПК і телефон одного клієнта) не перезаписували один одного в БД.
function getDeviceId() {
  const KEY = 'id4_device_id'
  try {
    let id = localStorage.getItem(KEY)
    if (!id) {
      id = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10)
      localStorage.setItem(KEY, id)
    }
    return id
  } catch {
    return 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10)
  }
}

export async function getFirebaseSwReg() {
  if (!('serviceWorker' in navigator)) return undefined
  const regs = await navigator.serviceWorker.getRegistrations()
  // Use a unique scope to avoid conflict with VitePWA's sw.js (both default to scope /)
  // Without a unique scope, Firebase SW stays in "waiting" and push events go to VitePWA SW
  const existing = regs.find(r => r.scope?.includes('firebase-push'))
  if (existing) return existing
  return navigator.serviceWorker.register(import.meta.env.BASE_URL + 'firebase-messaging-sw.js', { scope: import.meta.env.BASE_URL + 'firebase-push/' })
}

export function initMessaging() {
  if (DEMO) return null // демо: без push і запиту дозволу на сповіщення
  if (!('Notification' in window)) {
    console.warn('Браузер не підтримує сповіщення')
    return null
  }
  if (!messaging) {
    messaging = getMessaging(app)
  }
  return messaging
}

export async function requestNotificationPermission(uid) {
  const msg = initMessaging()
  if (!msg) return null

  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return null

  try {
    const swReg = await getFirebaseSwReg()
    const token = await getToken(msg, { ...(swReg ? { serviceWorkerRegistration: swReg } : {}) })
    if (token && uid) {
      const deviceId = getDeviceId()
      await set(iRef(`users/${uid}/fcmTokens/${deviceId}`), token)
      await set(iRef(`studentTokens/${uid}/${deviceId}`), token)
    }
    return token
  } catch (e) {
    console.error('FCM token error:', e)
    return null
  }
}

// Вихід з акаунта: цей пристрій більше не отримує сповіщень клієнта (наступним тут може увійти інша людина)
export async function dropPushToken(uid) {
  if (DEMO || !uid || !('Notification' in window) || Notification.permission !== 'granted') return
  const deviceId = getDeviceId()
  await Promise.allSettled([
    remove(iRef(`users/${uid}/fcmTokens/${deviceId}`)),
    remove(iRef(`studentTokens/${uid}/${deviceId}`)),
    deleteToken(initMessaging()),
  ])
}

export function onForegroundMessage(callback) {
  const msg = initMessaging()
  if (!msg) return () => {}
  return onMessage(msg, callback)
}
