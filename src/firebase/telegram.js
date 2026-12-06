import { ref, set, remove, onValue } from 'firebase/database'
import { db } from './config'
import { iRef, getCurrentIid } from './db'

// Telegram-бот (сервер: functions/telegram.js в репо адмінки).
// tg_bot/username — публічне ім'я бота; немає → бот не налаштований, картку не показуємо.
export function subscribeTelegramBot(cb) {
  return onValue(ref(db, 'tg_bot/username'), s => cb(s.val() || null), () => cb(null))
}

// Підключення клієнта: { chatId, at } або null
export function subscribeTelegramLink(uid, cb) {
  return onValue(iRef(`users/${uid}/telegram`), s => cb(s.val() || null), () => cb(null))
}

export function newTelegramCode() {
  const a = new Uint8Array(16)
  crypto.getRandomValues(a)
  return Array.from(a, b => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[b % 62]).join('') + Date.now().toString(36)
}

// Разовий код прив'язки (сервер видаляє його після /start; живе 1 год)
export function saveTelegramCode(uid, code) {
  return set(ref(db, `tg_codes/${code}`), { iid: getCurrentIid(), uid, at: Date.now() })
}

export function unlinkTelegram(uid) {
  return remove(iRef(`users/${uid}/telegram`))
}
