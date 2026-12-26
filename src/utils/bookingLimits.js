// Обмеження майстра (Налаштування → Обмеження) — спільні для нового запису й перенесення.
import { parseYMD, formatDateYMD } from './date.js'

// Перерва на обід саме цього дня: виняток дати → тижневий графік → загальне налаштування
export function lunchForDate(settings, date) {
  const base = { lunchEnabled: settings.lunchEnabled, lunchStart: settings.lunchStart || 12, lunchEnd: settings.lunchEnd || 13 }
  if (!date) return base
  const dateStr = formatDateYMD(date)
  const ov = (settings.dateOverrides || []).find(o => o.date === dateStr)
  if (ov && ov.type !== 'closed') return { lunchEnabled: ov.lunchEnabled ?? settings.lunchEnabled, lunchStart: ov.lunchStart ?? settings.lunchStart ?? 12, lunchEnd: ov.lunchEnd ?? settings.lunchEnd ?? 13 }
  const ws = (settings.weekSchedule || [])[(date.getDay() + 6) % 7]
  if (ws) return { lunchEnabled: ws.lunchEnabled ?? true, lunchStart: ws.lunchStart ?? 12, lunchEnd: ws.lunchEnd ?? 13 }
  return base
}

// Неробочий день (обіду немає, але вручну відкриті слоти діють)
export function isOffDay(settings, date) {
  const dateStr = formatDateYMD(date)
  const ov = (settings.dateOverrides || []).find(o => o.date === dateStr)
  if (ov) return ov.type === 'closed'
  return (settings.weekSchedule || [])[(date.getDay() + 6) % 7]?.enabled === false
}

// «Пауза між записами клієнта»: запис, до якого від dateStr менше ніж minDays днів (0 — без обмеження), або null
export function tooCloseBooking(bookings, dateStr, minDays, exceptId = null) {
  const n = Number(minDays) || 0
  if (n <= 0) return null
  const day = parseYMD(dateStr)
  return (bookings || []).find(b => b && b.id !== exceptId && b.date && b.status !== 'cancelled' && b.status !== 'noshow'
    && Math.abs(Math.round((parseYMD(b.date) - day) / 86400000)) < n) || null
}

const toMin = (t) => { const [h, m] = String(t || '0:0').split(':').map(Number); return h * 60 + (m || 0) }

// «Липкий час» (вимкнено за замовчуванням): вільний слот пропонуємо лише впритул до зайнятих, до обіду або на початку дня.
// Повертає функцію (початок, тривалість у хв) → чи можна пропонувати. slots — усі слоти дня.
export function stickyChecker(settings, slots, date) {
  if (!settings.stickyTimeEnabled) return () => true
  const mode = settings.stickyTime || 'both'
  const all = Object.values(slots || {}).filter(s => s && s.time)
  const starts = all.map(s => toMin(s.time))
  // Кінець зайнятого слота: його тривалість, інакше — початок наступного слота сітки (але не далі години)
  const taken = all.filter(s => s.available === false).map(s => {
    const start = toMin(s.time)
    const next = starts.filter(t => t > start && t < start + 60)
    return { start, end: s.durMin ? start + s.durMin : next.length ? Math.min(...next) : start + 60 }
  })
  const dayStart = starts.length ? Math.min(...starts) : null
  const { lunchEnabled, lunchStart, lunchEnd } = lunchForDate(settings, date)
  return (start, dur) => !taken.length || start === dayStart
    || (lunchEnabled && mode !== 'before' && start === lunchEnd * 60)
    || (lunchEnabled && mode !== 'after' && start + dur === lunchStart * 60)
    || taken.some(iv => (mode !== 'after' && start + dur === iv.start) || (mode !== 'before' && start === iv.end))
}

// Ціна послуги на дату запису: заплановану зміну (nextPrice з дати nextPriceFrom) задає майстер в «Послугах»
export function servicePriceOn(svc, dateStr) {
  if (!svc) return 0
  if (svc.nextPrice != null && svc.nextPriceFrom && dateStr && dateStr >= svc.nextPriceFrom) return svc.nextPrice
  return svc.price || 0
}
