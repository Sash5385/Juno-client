import { getTz, salonMs } from '../tz.js'

function fmt(date, time, durationHours) {
  const [y, mo, d] = date.split('-')
  const [h, m] = time.split(':').map(Number)
  const startStr = `${y}${mo}${d}T${String(h).padStart(2,'0')}${String(m || 0).padStart(2,'0')}00`
  const endMin = h * 60 + (m || 0) + durationHours * 60
  // Кінець може припасти на наступну добу (23:30 + 1 год)
  const endStr = new Date(Date.UTC(+y, +mo - 1, +d, 0, Math.round(endMin))).toISOString().slice(0, 19).replace(/[-:]/g, '')
  return { startStr, endStr }
}

export function googleCalendarLink(booking) {
  const { date, time, durationHours = 1, serviceName } = booking
  const { startStr, endStr } = fmt(date, time, durationHours)
  // eventedit відкриває форму нової події з уже заповненими полями (і в браузері, і в застосунку Google
  // Календар); старий render?action=TEMPLATE на телефонах часто губить заповнені поля. ctz — щоб час
  // не «з'їхав» через часовий пояс. Подія зберігається після натискання «Зберегти» в самому Google Календарі.
  const params = new URLSearchParams({
    text: serviceName || 'Запис',
    dates: `${startStr}/${endStr}`,
    details: 'Juno — запис з майстром',
    ctz: getTz(),
  })
  return `https://calendar.google.com/calendar/r/eventedit?${params}`
}

export function downloadICS(booking) {
  const { date, time, durationHours = 1, serviceName, id } = booking
  const start = salonMs(date, time)
  const utc = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const esc = (s) => String(s).replace(/([\\;,])/g, '\\$1').replace(/\r?\n/g, '\\n') // кома чи крапка з комою в назві ламала файл
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Juno//Juno//UK',
    'BEGIN:VEVENT',
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}`,
    // Час — в UTC (Z): календар сам покаже його за поясом телефону. TZID без блоку VTIMEZONE
    // багато календарів відкидають або зсувають, а «плаваючий» час зсувався б у клієнта з іншого поясу.
    `DTSTART:${utc(start)}`,
    `DTEND:${utc(start + durationHours * 3600000)}`,
    `SUMMARY:${esc(serviceName || 'Запис')}`,
    'DESCRIPTION:Juno — запис з майстром',
    `UID:${id || date + time.replace(':', '')}@drivepad`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n')
  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `juno-${date}.ics`
  a.click()
  URL.revokeObjectURL(url)
}

// ─── Підписка на календар ─────────────────────────────────────────
// Календар телефону сам перечитує посилання, тож нові/перенесені/скасовані записи оновлюються автоматично.
const FEED = 'https://europe-west1-juno-booking.cloudfunctions.net/calendarFeed'

// Новий секрет: 32 випадкові байти → base64url (43 символи)
export function newCalToken() {
  const b = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export const calendarFeedUrl = (iid, uid, token) => `${FEED}?i=${encodeURIComponent(iid)}&u=${encodeURIComponent(uid)}&t=${token}`
// webcal:// — iPhone/Mac одразу пропонують «Підписатись»; Google Календар підписується за cid
export const webcalUrl = (url) => url.replace(/^https:/, 'webcal:')
export const googleSubscribeUrl = (url) => `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcalUrl(url))}`
