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
