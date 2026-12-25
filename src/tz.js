// Час салону. Слоти й записи зберігаються за годинником майстра (admin_settings/timeZone; немає — Київ),
// а телефон клієнта може бути в іншому поясі, тому «зараз», «сьогодні» і «вже минуло» рахуємо тут, а не за телефоном.
import { DEMO } from './demo/demoMode'

export const KYIV = 'Europe/Kyiv'
let tz = KYIV
let fmt = null

function makeFmt(id) {
  for (const name of id === KYIV ? [KYIV, 'Europe/Kiev'] : [id]) { // старі браузери знають лише «Kiev»
    try {
      return new Intl.DateTimeFormat('en-US', { timeZone: name, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    } catch { /* наступна назва */ }
  }
  return null
}

export function setTz(value) {
  const next = typeof value === 'string' && value ? value : KYIV
  if (next === tz && fmt) return
  fmt = makeFmt(next)
  tz = fmt ? next : KYIV // невідомий пояс — Київ, як і на сервері
  if (!fmt) fmt = makeFmt(KYIV)
}
export const getTz = () => tz
setTz(KYIV)

const parts = (ms) => Object.fromEntries(fmt.formatToParts(ms).map(p => [p.type, Number(p.value)]))
// Демо-дані побудовані за годинником пристрою; без Intl — теж він
const deviceClock = () => DEMO || !fmt

// «Зараз» на годиннику салону: Date, у якого getHours()/getDate() показують час салону. Лише для порівняння
// з такими ж «настінними» датами (слот = дата + setHours). Мітки часу (Date.now()) з ним не змішувати.
export function salonNow() {
  if (deviceClock()) return new Date()
  const p = parts(Date.now())
  return new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
}
// Дата й час салону → справжня мить (мс UTC)
export function salonMs(date, time) {
  const [y, mo, d] = String(date).split('-').map(Number)
  const [h, m] = String(time || '00:00').split(':').map(Number)
  if (deviceClock()) return new Date(y, mo - 1, d, h, m || 0).getTime()
  const wall = Date.UTC(y, mo - 1, d, h, m || 0)
  if (!Number.isFinite(wall)) return NaN
  const offset = (ms) => { const p = parts(ms); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000 }
  return wall - offset(wall - offset(wall)) // другий прохід — для доби переведення годинника
}
