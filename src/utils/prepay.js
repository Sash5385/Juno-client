// Передоплата 50% (дзеркало functions/src/prepay.js адмінки — строк і сума мають збігатися з сервером)
const HOUR = 3600000, MIN = 60000
export const PREPAY_LINK_RE = /^https:\/\/\S{4,}$/

export function prepayAmount(price) {
  const p = Number(price) || 0
  if (p <= 0) return 0
  return p >= 200 ? Math.round(p * 0.5 / 10) * 10 : Math.max(1, Math.round(p * 0.5))
}

// >24 год до візиту — 2 год (не пізніше ніж за 12 год); 3–24 год — 30 хв (не пізніше ніж за 2 год); <3 год — 10 хв
export function payDueAt(createdAt, visitMs) {
  const lead = visitMs - createdAt
  if (lead > 24 * HOUR) return Math.min(createdAt + 2 * HOUR, visitMs - 12 * HOUR)
  if (lead >= 3 * HOUR) return Math.min(createdAt + 30 * MIN, visitMs - 2 * HOUR)
  return createdAt + 10 * MIN
}

export const prepayOn = (st) => !!(st?.prepayEnabled && PREPAY_LINK_RE.test(st?.prepayLink || ''))

// «до 14:30» або «до 14:30, 21.12» (інший день)
export function dueLabel(ms) {
  const d = new Date(ms), p = (n) => String(n).padStart(2, '0')
  const sameDay = d.toDateString() === new Date().toDateString()
  return `${p(d.getHours())}:${p(d.getMinutes())}${sameDay ? '' : `, ${p(d.getDate())}.${p(d.getMonth() + 1)}`}`
}
