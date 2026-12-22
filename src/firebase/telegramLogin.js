// Вхід клієнта через Telegram. Сервер — Cloud Function `telegramLogin` (functions/telegram.js в репо адмінки):
// start → разовий код, ім'я бота і число pin; клієнт показує pin і відкриває t.me/{bot}?start=login_{code}, у боті обирають це число;
// poll → { pending } або { token } — custom token Firebase для uid tg_{id Telegram}.
import { signInWithCustomToken } from 'firebase/auth'
import { auth } from './config'

const API = 'https://europe-west1-juno-booking.cloudfunctions.net/telegramLogin'
const WAIT_MS = 10 * 60 * 1000 // код на сервері живе 10 хв
const STEP_MS = 2000

const fail = (code) => Object.assign(new Error(code), { code })

async function call(body) {
  let resp
  try { resp = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) }
  catch { throw fail('network') }
  let j = {}
  try { j = await resp.json() } catch { /* порожня відповідь */ }
  if (resp.status === 410) throw fail('expired')
  if (!resp.ok) throw fail(j.error === 'iam' ? 'iam' : 'server')
  return j
}

// { code, bot, pin } — pin показуємо на екрані, у боті людина обирає це число
// contact: true — гостьовий запис: після числа бот просить поділитися номером, poll віддає його разом із токеном
export const startTelegramLogin = (opts = {}) => call({ action: 'start', ...(opts.contact ? { contact: true } : {}) })
export const telegramLoginUrl = (bot, code) => `https://t.me/${bot}?start=login_${code}`

// Чекаємо підтвердження в боті й входимо. cancelled() — користувач скасував або пішов з екрана.
export async function waitTelegramLogin(code, cancelled) {
  const until = Date.now() + WAIT_MS
  while (Date.now() < until) {
    await new Promise(r => setTimeout(r, STEP_MS))
    if (cancelled()) throw fail('cancelled')
    let j
    try { j = await call({ action: 'poll', code }) }
    catch (e) { if (e.code === 'network') continue; throw e }
    if (cancelled()) throw fail('cancelled')
    if (j.token) {
      await signInWithCustomToken(auth, j.token)
      return { name: j.name || '', phone: j.phone || '' }
    }
  }
  throw fail('expired')
}

export function telegramLoginErrorText(e) {
  if (e?.code === 'cancelled') return ''
  if (e?.code === 'expired') return 'Час на підтвердження минув. Спробуйте ще раз'
  if (e?.code === 'network') return 'Немає зв\'язку з сервером. Перевірте інтернет і спробуйте ще раз.'
  return 'Не вдалось увійти через Telegram. Спробуйте інший спосіб'
}
