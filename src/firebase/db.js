import {
  ref, get, set, update, push, onValue, off, remove, increment, onDisconnect, runTransaction,
  query, orderByKey, startAt, endAt, serverTimestamp
} from 'firebase/database'
import { db, auth } from './config'
import { DEMO } from '../demo/demoMode'
import { salonMs, salonNow, setTz } from '../tz'
import { blockRangeUpdates, restoreRangeUpdates, slotExists } from '../utils/slotRules'
import { seatPath } from '../groups'
import { unabbrev } from '../utils/units.js'
import { tr } from '../i18n'
import { watchAction, guardAction } from '../watchdog.js'

// ─── МУЛЬТИТЕНАНТНІСТЬ ──────────────────────────────────────────────
// Один застосунок обслуговує студентів БАГАТЬОХ майстрів — кожен
// майстер це instructors/{iid} в базі (iid = його Firebase Auth uid).
// Поточний iid визначається один раз при заході (посилання /i/{slug} або
// збережений з попереднього візиту) і зберігається тут на весь сеанс.
const IID_KEY = 'dp_tenant_iid'
const SLUG_KEY = 'dp_tenant_slug'
let _iid = null
let _slug = null

const TENANT_COOKIE = 'dp_tenant'

// Дублюємо майстра в cookie: iPhone при додаванні на екран Домой копіює cookie
// Safari у сховище ярлика (localStorage НЕ копіюється) — так ярлик відкривається вже
// прив'язаним до майстра, навіть якщо адреса запуску втратила /i/{slug}.
function writeTenantCookie(iid, slug) {
  try {
    if (iid) document.cookie = `${TENANT_COOKIE}=${encodeURIComponent(iid + '|' + (slug || ''))}; max-age=31536000; path=/; SameSite=Lax`
    else document.cookie = `${TENANT_COOKIE}=; max-age=0; path=/`
  } catch { /* ignore */ }
}
function readTenantCookie() {
  try {
    const m = document.cookie.match(new RegExp('(?:^|; )' + TENANT_COOKIE + '=([^;]*)'))
    if (!m) return null
    const [iid, slug] = decodeURIComponent(m[1]).split('|')
    return iid ? { iid, slug: slug || null } : null
  } catch { return null }
}

export function setCurrentTenant(iid, slug) {
  _iid = iid || null
  _slug = slug || null
  if (DEMO) return // демо: не прив'язуємо пристрій до вигаданого майстра
  try {
    if (_iid) localStorage.setItem(IID_KEY, _iid); else localStorage.removeItem(IID_KEY)
    if (_slug) localStorage.setItem(SLUG_KEY, _slug); else localStorage.removeItem(SLUG_KEY)
  } catch { /* ignore */ }
  writeTenantCookie(_iid, _slug)
}

export function loadStoredTenant() {
  try {
    const iid = localStorage.getItem(IID_KEY)
    const slug = localStorage.getItem(SLUG_KEY)
    if (iid) { _iid = iid; _slug = slug || null; writeTenantCookie(_iid, _slug); return { iid, slug } }
  } catch { /* ignore */ }
  const c = readTenantCookie()
  if (c) {
    _iid = c.iid; _slug = c.slug
    try { localStorage.setItem(IID_KEY, c.iid); if (c.slug) localStorage.setItem(SLUG_KEY, c.slug) } catch { /* ignore */ }
    return c
  }
  return null
}

export function getCurrentIid() { return _iid }
export function getCurrentSlug() { return _slug }

// Резолвить посилання-запрошення майстра (/i/{slug}) в його iid.
// Читання публічне (slugs/.read: true в database.rules.json) — не потребує авторизації.
export async function resolveSlug(slug) {
  const snap = await get(ref(db, `slugs/${slug}`))
  return snap.exists() ? snap.val()?.iid || null : null
}

// ─── САЛОН: календар майстра ─────────────────────────────
// Простір-салон має кількох майстрів. Слоти власника — instructors/{iid}/timeslots (як завжди), слоти іншого майстра —
// timeslots_m/{masterId}. Клієнт обирає майстра на сторінці запису (setClientMaster), запис отримує masterId (для власника — без поля).
let _master = null
export const setClientMaster = (id) => { _master = id && id !== _iid ? id : null }
export const getClientMaster = () => _master
// Ключ черги: власник — «YYYY-MM-DD_HH:MM», календар майстра — «{masterId}~YYYY-MM-DD_HH:MM»
export const qKey = (date, time, m = _master) => `${m && m !== _iid ? m + '~' : ''}${date}_${time}`
export function parseQKey(key) {
  const s = String(key || '')
  const i = s.indexOf('~')
  const master = i > 0 ? s.slice(0, i) : null
  const rest = i > 0 ? s.slice(i + 1) : s
  const j = rest.indexOf('_')
  return { master, date: rest.slice(0, j), time: rest.slice(j + 1) }
}
export const slotsRoot = (m = _master) => (m && m !== _iid ? `timeslots_m/${m}` : 'timeslots')

// Публічний список майстрів салону: [{ id, name, color, owner }] (власник першим). Порожній — акаунт «Один майстер».
// Власні графік і ціни майстра салону (master_settings/{mid}); немає запису → null (діють налаштування салону)
export function subscribeMasterSettings(mid, callback) {
  const r = iRef(`master_settings/${mid}`)
  const handler = onValue(r, snap => callback(snap.val() || null), () => callback(null))
  return () => off(r, 'value', handler)
}

// Портфоліо майстра салону: master_settings/{mid}/works/{id} = { url, ts } → URL, нові першими
export async function getMasterWorks(mid) {
  try {
    const v = (await get(iRef(`master_settings/${mid}/works`))).val() || {}
    return Object.values(v).filter(w => w && w.url).sort((a, b) => (b.ts || 0) - (a.ts || 0)).map(w => w.url)
  } catch { return [] }
}

export function subscribeMasters(callback) {
  const r = iRef('masters')
  const handler = onValue(r, snap => {
    const v = snap.val() || {}
    callback(Object.entries(v).filter(([, m]) => m && m.name).map(([id, m]) => ({ id, name: String(m.name), color: m.color || '#60a5fa', owner: !!m.owner }))
      .sort((a, b) => Number(b.owner) - Number(a.owner) || a.name.localeCompare(b.name)))
  }, () => callback([]))
  return () => off(r, 'value', handler)
}

export const iRef = (path) => ref(db, _iid ? `instructors/${_iid}${path ? '/' + path : ''}` : '/__no_tenant__')

// ─── ACCESS CONTROL ─────────────────────────────────────
// Заблокований адміном клієнт не бачить явного повідомлення про блок —
// замість цього розклад виглядає повністю зайнятим, а приєднання до черги
// мовчки нічого не записує. Прапорець виставляється в getUserProfile()
// (викликається завжди тільки для поточного залогіненого користувача).
let _blocked = false
function maskSlotsIfBlocked(slotsObj) {
  if (!_blocked || !slotsObj) return slotsObj
  const out = {}
  Object.entries(slotsObj).forEach(([k, s]) => { out[k] = { ...s, available: false } })
  return out
}

// в”Ђв”Ђв”Ђ USERS в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ
export async function getUserProfile(uid) {
  const snap = await get(iRef(`users/${uid}`))
  if (!snap.exists()) { _blocked = false; return null }
  const data = snap.val()
  _blocked = !!data.blocked
  // Вузол може існувати й до анкети (push-токен, дані з картки майстра) — без профілю людина ще не зареєстрована
  if (!data.profile) return null
  return { ...data.profile, isVip: data.isVip || false, discount: data.discount || 0, customPrice: data.customPrice ?? null, noIntervalLimit: data.noIntervalLimit === true, lessonBalance: data.lessonBalance || 0 }
}

// Поля, які змінює майстер (знижка, індивідуальна ціна, VIP, блок…): getUserProfile читає їх лише при вході,
// тож клієнт з уже відкритим застосунком не бачив нової знижки. Ця підписка оновлює їх наживо.
export function subscribeUserAdminFields(uid, callback) {
  const r = iRef(`users/${uid}`)
  const handler = onValue(r, snap => {
    const data = snap.val()
    if (!data) return
    _blocked = !!data.blocked
    callback({ isVip: data.isVip || false, discount: data.discount || 0, customPrice: data.customPrice ?? null, noIntervalLimit: data.noIntervalLimit === true, lessonBalance: data.lessonBalance || 0 })
  }, () => {})
  return () => off(r, 'value', handler)
}

export async function saveUserProfile(uid, profile) {
  await set(iRef(`users/${uid}/profile`), {
    ...profile,
    updatedAt: Date.now()
  })
}

// Секрет посилання-підписки на календар (серверна функція calendarFeed віддає за ним .ics). null — посилання відкликано.
export async function getCalToken(uid) {
  const snap = await get(iRef(`users/${uid}/calToken`))
  return snap.exists() ? snap.val() : null
}
export async function setCalToken(uid, token) {
  const r = iRef(`users/${uid}/calToken`)
  await guardAction(token ? 'Календар: увімкнути' : 'Календар: відкликати', set(r, token || null),
    async () => ((await get(r)).val() || null) === (token || null) || 'посилання не збережено')
}

// Без мережі запис у базу не завершується ніколи — через 12 с кажемо про це, а не крутимо «Збереження…»
export async function updateUserProfile(uid, patch) {
  let t
  const late = new Promise((_, no) => { t = setTimeout(() => no(new Error('Немає зв\'язку з сервером. Перевірте інтернет і спробуйте ще раз.')), 12000) })
  try { await Promise.race([update(iRef(`users/${uid}/profile`), patch), late]) } finally { clearTimeout(t) }
}

// в”Ђв”Ђв”Ђ TIMESLOTS в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ
export async function getSlotsForDate(date) {
  // date Сѓ С„РѕСЂРјР°С‚С– YYYY-MM-DD
  const snap = await get(iRef(`${slotsRoot()}/${date}`))
  return maskSlotsIfBlocked(snap.exists() ? snap.val() : {})
}

// Найближчі вільні слоти для тизера на лендингу — публічний запит,
// без прив'язки до конкретного клієнта (маскування заблокованих тут не
// потрібне: незалогінений відвідувач ще не має _blocked).
export async function getUpcomingFreeSlots(limit = 6) {
  await get(iRef('admin_settings/timeZone')).then(s => setTz(s.val())).catch(() => {}) // «сьогодні» — за часом салону
  // Показуємо лише те, на що справді можна записатись: не ближче за «не пізніше ніж за N годин» і в межах відкритого календаря
  const lim = async (k, def) => { try { const v = (await get(iRef(`admin_settings/${k}`))).val(); return v == null ? def : Number(v) || 0 } catch { return def } }
  const [cutoffH, openDays] = await Promise.all([lim('bookCutoffHours', 2), lim('schoolCalendarOpenDays', 14)])
  const now = salonNow()
  const todayYMD = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  // Лише дати від сьогодні (ключі YYYY-MM-DD), а не слоти за всю історію
  const snap = await get(query(iRef('timeslots'), orderByKey(), startAt(todayYMD)))
  if (!snap.exists()) return []
  const all = snap.val()
  const last = new Date(now); last.setDate(last.getDate() + openDays)
  const lastYMD = `${last.getFullYear()}-${String(last.getMonth() + 1).padStart(2, '0')}-${String(last.getDate()).padStart(2, '0')}`

  const result = []
  for (const date of Object.keys(all).filter(d => d >= todayYMD && d <= lastYMD).sort()) {
    const slotsObj = all[date]
    if (!slotsObj) continue
    const times = Object.entries(slotsObj)
      .filter(([key, s]) => /^slot\d{4}$/.test(key) && s && s.available !== false && !s.adminBlocked && !s.vipOnly && !s.privateOnly && !s.personal && !offeredToOther(s, auth.currentUser?.uid))
      .map(([key]) => `${key.slice(4, 6)}:${key.slice(6, 8)}`)
      .filter(time => salonMs(date, time) > Date.now() + cutoffH * 3600000)
      .sort()
    for (const time of times) {
      result.push({ date, time })
      if (result.length >= limit) return result
    }
  }
  return result
}

// Слоти «лише VIP» / «лише індивідуальні» рахуємо тільки тому, хто їх бачить; притриманий для іншого з черги — зайнятий
function classifyDay(slotsObj, { vip = false, priv = false } = {}) {
  if (!slotsObj) return null
  const slots = Object.values(slotsObj).filter(s => s && s.time && !s.adminBlocked && (!s.vipOnly || vip) && (!s.privateOnly || priv))
  if (slots.length === 0) return null
  const uid = auth.currentUser?.uid
  const free  = slots.filter(s => s.available !== false && !offeredToOther(s, uid)).length
  const taken = slots.length - free
  if (taken === 0) return 'free'
  if (free  === 0) return 'full'
  return 'partial'
}

export function subscribeMonthAvailability(year, month, callback, who) {
  const prefix = `${year}-${String(month + 1).padStart(2, '0')}-`
  // Лише дати цього місяця (ключі YYYY-MM-DD), а не всі слоти за всю історію
  const r = query(iRef(slotsRoot()), orderByKey(), startAt(prefix), endAt(prefix + '\uf8ff'))
  const handler = onValue(r, snap => {
    const all = snap.val() || {}
    const result = {}
    Object.entries(all).forEach(([date, slotsObj]) => {
      if (date.startsWith(prefix)) result[date] = classifyDay(maskSlotsIfBlocked(slotsObj), who)
    })
    callback(result)
  })
  return () => off(r, 'value', handler)
}

// Слот запропоновано з черги іншому клієнту, і його 30 хвилин ще йдуть — для решти слот зайнятий
const offeredToOther = (slot, uid) => {
  const offers = slot?.offeredTo && typeof slot.offeredTo === 'object' ? slot.offeredTo : {}
  return !offers[uid] && Object.values(offers).some(o => (o?.until || 0) > Date.now())
}
const maskOffered = (slots) => {
  const uid = auth.currentUser?.uid
  return Object.fromEntries(Object.entries(slots).map(([k, s]) => [k, offeredToOther(s, uid) ? { ...s, available: false } : s]))
}

export function subscribeSlotsForDate(date, callback) {
  const r = iRef(`${slotsRoot()}/${date}`)
  const handler = onValue(r, snap => {
    callback(maskSlotsIfBlocked(maskOffered(snap.exists() ? snap.val() : {})))
  })
  return () => off(r, 'value', handler)
}

// в”Ђв”Ђв”Ђ BOOKINGS в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ
export function subscribeMyBookings(uid, _phone, callback) {
  const r = iRef(`bookings/${uid}`)
  // Записи, старші за рік, сервер щоночі переносить у bookings_archive — для історії читаємо їх один раз (без живої підписки)
  let live = null, arch = {}, dead = false
  const emit = () => { if (live !== null && !dead) callback(Object.entries({ ...arch, ...live }).map(([id, b]) => ({ id, ...b, ...(live[id] ? {} : { archived: true }) }))) }
  get(iRef(`bookings_archive/${uid}`)).then(s => { arch = s.val() || {}; emit() }).catch(() => {})
  const handler = onValue(r, snap => { live = snap.val() || {}; emit() })
  return () => { dead = true; off(r, 'value', handler) }
}

// Ключ нового запису наперед (груповий запис: місце в групі займається до створення запису)
export function newBookingId(uid) {
  return push(iRef(`bookings/${uid}`)).key
}

export async function createBooking(uid, booking) {
  if (_blocked) throw new Error('Не вдалося виконати запис, спробуйте пізніше')
  const r = booking.id ? iRef(`bookings/${uid}/${booking.id}`) : push(iRef(`bookings/${uid}`))
  const clean = Object.fromEntries(Object.entries(booking).filter(([,v]) => v !== undefined))
  // Сторож: після запису перевіряємо в базі, що запис є і його час зайнятий (src/watchdog.js)
  await guardAction(booking.rescheduledFrom ? 'Перенесення запису' : 'Запис', set(r, {
    ...clean,
    id: r.key,
    status: 'pending',
    createdAt: Date.now()
  }), () => verifyBooked(uid, r.key, booking), { details: `${booking.date} ${booking.time}${booking.masterId ? ' · майстер ' + booking.masterId : ''}` })
  return r.key
}

// Запис є, не скасований, на свій час; для звичайного (не групового) — стартовий слот зайнятий
async function verifyBooked(uid, id, b) {
  const s = (await get(iRef(`bookings/${uid}/${id}`))).val()
  if (!s) return 'запису немає'
  if (s.status === 'cancelled') return 'запис скасований'
  if (s.date !== b.date || s.time !== b.time) return `інший час: ${s.date} ${s.time}`
  if (!b.groupKey && b.date && b.time) {
    const slot = (await get(iRef(`${slotsRoot(b.masterId || null)}/${b.date}/slot${b.time.replace(':', '')}`))).val()
    if (!slot || slot.available !== false) return `слот ${b.time} не зайнятий`
  }
  return true
}

export async function confirmAttendance(uid, bookingId) {
  const r = iRef(`bookings/${uid}/${bookingId}`)
  await guardAction('Підтвердження присутності', update(r, { studentConfirmed: true }),
    async () => (await get(r)).val()?.studentConfirmed === true || 'позначки немає')
}

export async function rateBooking(uid, bookingId, rating) {
  await update(iRef(`bookings/${uid}/${bookingId}`), { rating })
}

// Відгук до свого запису: reviews/{uid}/{bookingId}. Майстер — із запису (masterId), тож відгук іде саме йому.
// Публікується одразу; майстер може сховати (status:"hidden") — тоді клієнт його вже не змінює (правила БД).
export async function saveReview(uid, booking, rating, text, studentName) {
  const v = { rating, createdAt: Date.now(), status: 'approved' }
  const tx = (text || '').trim().slice(0, 1000)
  if (tx) v.text = tx
  if (studentName) v.studentName = String(studentName).slice(0, 80)
  if (booking.serviceName) v.serviceName = String(booking.serviceName).slice(0, 120)
  if (booking.masterId) v.masterId = booking.masterId
  await set(iRef(`reviews/${uid}/${booking.id}`), v)
  await update(iRef(`bookings/${uid}/${booking.id}`), { rating }).catch(() => {})
}

export function subscribeMyReviews(uid, cb) {
  const r = iRef(`reviews/${uid}`)
  const h = onValue(r, snap => cb(snap.val() || {}), () => cb({}))
  return () => off(r, 'value', h)
}

export async function saveStudentNote(uid, bookingId, note) {
  await update(iRef(`bookings/${uid}/${bookingId}`), { studentNote: note || null })
}

export async function cancelBooking(uid, bookingId, { isReschedule = false } = {}) {
  const w = watchAction(isReschedule ? 'Перенесення (скасування старого запису)' : 'Скасування запису', bookingId)
  try {
    await cancelBookingRaw(uid, bookingId, isReschedule)
  } catch (e) { w.cancel(); throw e }
  // Сторож: запис скасований, а його стартовий слот уже не за цим клієнтом
  w.ok(async () => {
    const b = (await get(iRef(`bookings/${uid}/${bookingId}`))).val()
    if (!b) return true
    if (b.status !== 'cancelled') return `статус ${b.status}`
    if (isReschedule || b.groupKey || !b.date || !b.time) return true
    const slot = (await get(iRef(`${slotsRoot(b.masterId || null)}/${b.date}/slot${b.time.replace(':', '')}`))).val()
    return slot?.bookedBy === uid ? `слот ${b.date} ${b.time} не звільнено` : true
  })
}

async function cancelBookingRaw(uid, bookingId, isReschedule) {
  const snap = await get(iRef(`bookings/${uid}/${bookingId}`))
  const booking = snap.val()
  if (!booking) return
  // Уже скасовано (майстром чи сервером), поки клієнт тиснув кнопку: слоти звільнив сервер, правила перезапис не пустять
  if (booking.status === 'cancelled' && booking.cancelledBy !== (isReschedule ? 'reschedule' : 'student')) return

  await update(iRef(`bookings/${uid}/${bookingId}`), {
    status: 'cancelled',
    cancelledAt: Date.now(),
    cancelledBy: isReschedule ? 'reschedule' : 'student',
  })

  // Повертаємо день до стану ДО запису: phantom видаляємо, справжні слоти
  // відновлюємо, відсутні не створюємо (єдині правила — utils/slotRules.js).
  // Груповий запис слотів не чіпає: їх звільняє сервер, коли піде останній учасник групи.
  if (booking.date && booking.time && !booking.groupKey) {
    const [h, m] = booking.time.split(':').map(Number)
    const startMin = h * 60 + m
    const durMin = Math.round((booking.durationHours || 1) * 60) + Math.max(0, Math.min(120, Number(booking.bufferMin) || 0))
    const root = slotsRoot(booking.masterId || null)
    const daySnap = await get(iRef(`${root}/${booking.date}`))
    // Лише слоти, які зайняв цей клієнт (bookedBy): чужі правила БД не дозволять змінити, а один відхилений шлях
    // скасував би весь пакетний update. Решту (перерва, слоти без bookedBy) звільняє сервер (onBookingChanged).
    const day = Object.fromEntries(Object.entries(daySnap.val() || {}).filter(([, n]) => n && n.bookedBy === uid))
    const updates = restoreRangeUpdates(day, `${root}/${booking.date}/`, startMin, durMin, { extra: { bookedBy: null } })
    // Слоти звільняє і сервер (onBookingChanged); якщо правила не пускають (слот зайнятий без bookedBy
    // зі старої версії) — скасування запису вже збережено, тож це не помилка для клієнта.
    if (Object.keys(updates).length) await update(iRef(""), updates).catch(() => {})
  }
}

// в”Ђв”Ђв”Ђ QUEUE (Р»РёСЃС‚ РѕС‡С–РєСѓРІР°РЅРЅСЏ) в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ
export async function joinQueue(uid, date, time, studentType, durationHours = 1, name = '', phone = '', svc = {}) {
  if (_blocked) throw new Error('Не вдалося приєднатись до черги, спробуйте пізніше')
  const slotKey = qKey(date, time)
  const er = iRef(`queue/${slotKey}/entries/${uid}`)
  await guardAction('Черга: стати', set(er, {
    uid,
    studentType,
    durationHours,
    name,
    phone,
    // Послуга з початкового запиту — щоб запис із черги мав назву, ціну й перерву
    ...(svc.serviceId ? { serviceId: svc.serviceId } : {}),
    ...(svc.serviceName ? { serviceName: svc.serviceName } : {}),
    ...(svc.price > 0 ? { price: svc.price } : {}),
    ...(svc.bufferMin > 0 ? { bufferMin: svc.bufferMin } : {}),
    addedAt: serverTimestamp(), // годинник телефона може поспішати — місце в черзі рахує сервер
    status: 'waiting'
  }), async () => (await get(er)).exists() || 'запису в черзі немає', { details: slotKey })
}

export async function claimReservedSlot(date, time, uid, master = _master) {
  const slotKey = qKey(date, time, master)
  const slotId = `slot${time.replace(':', '')}`
  const root = slotsRoot(master)
  const updates = {}
  updates[`queue/${slotKey}/entries/${uid}/status`] = 'booked'
  updates[`${root}/${date}/${slotId}/offeredTo/${uid}`] = null
  updates[`${root}/${date}/${slotId}/reservedFor`] = null
  updates[`${root}/${date}/${slotId}/reservedUntil`] = null
  await update(iRef(""), updates)
}

// master — майстер самого запису черги (null — власник); не передано — поточний обраний
export async function leaveQueue(uid, date, time, master = _master) {
  const slotKey = qKey(date, time, master)
  const er = iRef(`queue/${slotKey}/entries/${uid}`)
  await guardAction('Черга: вийти', remove(er), async () => !(await get(er)).exists() || 'досі в черзі', { details: slotKey })
}

// Стан черги на слот для клієнта: { count — скільки чекають, mine — я в черзі (waiting/offered), position — моє місце }.
// Усю чергу (імена, телефони) читає лише майстер; клієнту сервер віддає queueStats (onQueueEntryChanged).
// Демо працює без сервера — там рахуємо з самої черги, як раніше.
export function subscribeQueueInfo(date, time, uid, callback) {
  const slotKey = qKey(date, time)
  if (DEMO) {
    const r = iRef(`queue/${slotKey}/entries`)
    const handler = onValue(r, snap => {
      const entries = Object.values(snap.val() || {})
      const sorted = [...entries].sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0))
      const myIdx = sorted.findIndex(e => e.uid === uid && (e.status === 'waiting' || e.status === 'offered'))
      callback({ count: entries.filter(e => e.status === 'waiting').length, mine: myIdx >= 0, position: myIdx + 1 })
    })
    return () => off(r, 'value', handler)
  }
  const st = { count: 0, mine: false, position: 0 }
  const emit = () => callback({ ...st })
  const subs = []
  const sub = (path, fn) => { const r = iRef(path); const h = onValue(r, snap => { fn(snap.val()); emit() }, () => {}); subs.push(() => off(r, 'value', h)) }
  sub(`queueStats/${slotKey}/n`, v => { st.count = Number(v) || 0 })
  if (uid) {
    sub(`queueStats/${slotKey}/pos/${uid}`, v => { st.position = Number(v) || 0 })
    sub(`queue/${slotKey}/entries/${uid}/status`, v => { st.mine = v === 'waiting' || v === 'offered' })
  }
  return () => subs.forEach(u => u())
}

// в”Ђв”Ђв”Ђ HELPERS в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ
export function getConfirmedSchoolHours(bookings) {
  return bookings
    .filter(b => b.serviceType === 'school' && (b.status === 'confirmed' || b.status === 'completed') && new Date(b.date) < new Date())
    .reduce((sum, b) => sum + (b.durationHours || 1), 0)
}

export function getCompletedHours(bookings) {
  return bookings
    .filter(b => b.status === 'confirmed' && new Date(b.date) < new Date())
    .reduce((sum, b) => sum + (b.durationHours || 1), 0)
}

// ─── ГРУПОВІ ЗАПИСИ ──────────────────────────────────────────────
// Місця групи: groupSeats/{date}/{HHMM} (майстер салону — {HHMM}~{masterId}) = { serviceId, capacity, count, seats: { bookingId: uid } }
export function subscribeGroupSeats(date, callback) {
  const r = iRef(`groupSeats/${date}`)
  const handler = onValue(r, snap => callback(snap.val() || {}), () => callback({}))
  return () => off(r, 'value', handler)
}

// Атомарно займає місце в групі (або створює групу). false — місць немає / у цей час інша група.
export async function joinGroupSeat(date, time, serviceId, capacity, bookingId, uid, master = _master) {
  if (_blocked) return false
  const r = iRef(seatPath(date, time, master && master !== _iid ? master : null))
  // До наявної групи додаємось точково (count +1, last, своє місце) — увесь вузол правила бази змінювати не дають,
  // щоб не можна було стерти чужі місця. Хтось випередив (count уже інший) — запис відхилено, перечитуємо й пробуємо ще.
  for (let i = 0; i < 6; i++) {
    const cur = (await get(r)).val()
    if (!cur) {
      const res = await runTransaction(r, c => (c ? undefined : { serviceId, capacity, count: 1, seats: { [bookingId]: uid } })).catch(() => null)
      if (res?.committed) return true
      continue
    }
    if (cur.seats?.[bookingId] === uid) return true
    if (cur.serviceId !== serviceId) return false
    const count = Number(cur.count) || 0
    if (count >= (Number(cur.capacity) || 0)) return false
    try {
      await update(r, { count: count + 1, last: bookingId, [`seats/${bookingId}`]: uid })
      return true
    } catch { await new Promise(ok => setTimeout(ok, 60 + Math.random() * 200)) }
  }
  return false
}

// ─── TIMESLOTS ───────────────────────────────────────────────────
// Атомарно займає ВЕСЬ діапазон бронювання (кожні intervalMin хвилин,
// включно з проміжними "фантомними" слотами всередині години), а не
// лише стартовий слот. Раніше атомарно захоплювався тільки старт, а
// решта діапазону позначалась недоступною вже ПІСЛЯ createBooking()
// звичайним update() (markSlotsUnavailable) — у цьому вікні інший
// клієнт міг встигнути атомарно застовпити проміжний/наступний слот під
// власний запис, і обидва записи проходили одночасно на ту саму годину.
// Якщо хоч один слот у діапазоні вже зайнятий — звільняє всі раніше
// захоплені в цій же спробі й повертає false.
// bufferMin — перерва після запису: слоти за записом теж займаються, але «м'яко»: лише наявні, не закриті майстром
// і не зарезервовані для іншого. Якщо такий слот уже зайнятий записом — діапазон не береться (перерва потрібна).
// Сторож лише на «завис»: false (слот зайняли) — звичайна відповідь, її показує інтерфейс
export function claimSlot(date, startTime, durationHours = 1, intervalMin = 30, bufferMin = 0, master = _master) {
  return guardAction('Займаємо час', claimSlotRaw(date, startTime, durationHours, intervalMin, bufferMin, master), () => true, { details: `${date} ${startTime}` })
}
async function claimSlotRaw(date, startTime, durationHours, intervalMin, bufferMin, master) {
  if (_blocked) return false
  const uid = auth.currentUser?.uid || null
  const [h, m] = startTime.split(':').map(Number)
  const startMin = h * 60 + m
  const mainEnd = startMin + durationHours * 60
  const endMin = mainEnd + (bufferMin > 0 ? bufferMin : 0)
  const claimedIds = []
  const root = slotsRoot(master) // фіксуємо корінь на час спроби: майстра можуть переключити посеред claim
  // Позиції: крок сітки (дрібніший за 10 хв не потрібен — інакше на годину запису було б 60 звернень) і зайняті слоти
  // всередині запису, навіть якщо вони не збігаються з кроком (10:15 при кроці 30) — інакше запис наклався б на чужий.
  // Вільні слоти поза кроком закриває сервер (onBookingChanged).
  const step = intervalMin >= 10 ? intervalMin : 30
  const mins = new Set()
  for (let min = startMin; min < endMin; min += step) mins.add(min)
  const dayNow = await get(iRef(`${root}/${date}`)).then(s => s.val() || {}).catch(() => ({}))
  for (const [id, node] of Object.entries(dayNow)) {
    const mm = /^slot(\d{2})(\d{2})$/.exec(id)
    const min = mm ? Number(mm[1]) * 60 + Number(mm[2]) : -1
    if (min < startMin || min >= endMin || !slotExists(node)) continue
    if (node.available === false) mins.add(min)
  }
  const release = () => releaseSlots(root, date, claimedIds, uid)
  for (const min of [...mins].sort((a, b) => a - b)) {
    const slotH = String(Math.floor(min / 60)).padStart(2, '0')
    const slotM = String(min % 60).padStart(2, '0')
    const slotId = `slot${slotH}${slotM}`
    const slotRef = iRef(`${root}/${date}/${slotId}`)
    const soft = min >= mainEnd // позиція перерви
    let skipSoft = false
    let result
    try {
      result = await runTransaction(slotRef, current => {
        skipSoft = false
        if (soft) {
          // Перерву беремо лише на наявні слоти: закритий майстром або зарезервований для іншого — пропускаємо.
          // current === null може означати лише «ще не в кеші»: повертаємо null, щоб SDK звірив із сервером і повторив
          // виклик зі справжнім значенням (якщо слота справді немає — запис null відхилять правила, це ловить catch нижче).
          if (!current) return current
          const reservedForOther = current.reservedFor && current.reservedFor !== uid && (current.reservedUntil || 0) > Date.now()
          if (current.adminBlocked || reservedForOther || offeredToOther(current, uid)) { skipSoft = true; return undefined }
        }
        if (current && (current.available === false || offeredToOther(current, uid))) {
          return undefined // вже зайнятий — скасувати транзакцію
        }
        // Документа не було (current === null) — він існує лише під цей запис: phantom,
        // щоб скасування видалило його, а не лишило окремим вільним слотом.
        // bookedBy — хто зайняв: правила бази дозволяють звільнити/змінити зайнятий слот лише йому
        return { ...(current || {}), ...(current ? {} : { phantom: true }), available: false, time: `${slotH}:${slotM}`, bookedBy: uid }
      })
    } catch (e) {
      if (soft) continue // перерва необов'язкова: слот, який не вдалося взяти, просто пропускаємо
      await release() // обрив зв'язку посеред спроби — не лишаємо зайнятий час без запису
      throw e
    }
    if (soft && skipSoft) continue
    if (!result.committed) {
      await release()
      return false
    }
    claimedIds.push(slotId)
  }
  return true
}

// Відпускає слоти, які щойно зайняв цей клієнт (phantom — видаляє)
const releaseSlots = (root, date, ids, uid) => Promise.all(ids.map(id =>
  runTransaction(iRef(`${root}/${date}/${id}`), current => {
    if (!current) return current
    if (uid && current.bookedBy !== uid) return undefined
    return current.phantom ? null : { ...current, available: true, bookedBy: null }
  }).catch(() => {})))

// Час зайняли, а запис створити не вдалося (немає місця в групі, збій, відмова правил) — звільняємо весь діапазон.
export async function releaseClaim(date, startTime, durationHours = 1, bufferMin = 0, master = _master) {
  const uid = auth.currentUser?.uid
  if (!uid) return
  const root = slotsRoot(master)
  const [h, m] = startTime.split(':').map(Number)
  const from = h * 60 + m, to = from + durationHours * 60 + (bufferMin > 0 ? bufferMin : 0)
  const day = await get(iRef(`${root}/${date}`)).then(s => s.val() || {}).catch(() => ({}))
  await releaseSlots(root, date, Object.keys(day).filter(id => {
    const mm = /^slot(\d{2})(\d{2})$/.exec(id)
    const min = mm ? Number(mm[1]) * 60 + Number(mm[2]) : -1
    return min >= from && min < to && day[id]?.available === false && day[id].bookedBy === uid
  }), uid)
}

// Позначає недоступними слоти діапазону БЕЗ атомарного захоплення —
// лише для випадку, коли перший слот діапазону вже гарантовано
// заброньований одержувачем через чергу (offeredTo/reservedFor
// блокує інших від початку), тож гонки за нього немає.
export async function markSlotsUnavailable(date, startTime, durationHours, intervalMin = 30, master = _master) {
  const [h, m] = startTime.split(':').map(Number)
  const startMin = h * 60 + m
  const daySnap = await get(iRef(`${slotsRoot(master)}/${date}`))
  const updates = blockRangeUpdates(daySnap.val() || {}, `${slotsRoot(master)}/${date}/`, startMin, durationHours * 60, { step: intervalMin, extra: { bookedBy: auth.currentUser?.uid || null } })
  await update(iRef(""), updates)
}

// ─── VIEWING (live presence on slot) ─────────────────────────────
export async function setViewingSlot(date, time, uid, master = _master) {
  const slotId = `slot${time.replace(':', '')}`
  const r = iRef(`${slotsRoot(master)}/${date}/${slotId}/viewing/${uid}`)
  await set(r, Date.now())
  onDisconnect(r).remove()
}

export async function clearViewingSlot(date, time, uid, master = _master) {
  const slotId = `slot${time.replace(':', '')}`
  await remove(iRef(`${slotsRoot(master)}/${date}/${slotId}/viewing/${uid}`))
}

// ─── QUEUE OFFERS ────────────────────────────────────────────────
export function subscribeQueueOffers(uid, callback) {
  const r = iRef(`users/${uid}/queueOffers`)
  const handler = onValue(r, snap => callback(snap.val() || {}))
  return () => off(r, 'value', handler)
}

export async function clearQueueOffer(uid, slotKey) {
  await remove(iRef(`users/${uid}/queueOffers/${slotKey}`))
}

export async function claimQueueOffer(uid, slotKey, offer, profile) {
  const { master } = parseQKey(slotKey) // запрошення з календаря майстра — бронюємо саме там
  const entrySnap = await get(iRef(`queue/${slotKey}/entries/${uid}`))
  const entry = entrySnap.val()
  if (!entry || !(salonMs(offer.date, offer.time) > Date.now())) {
    await clearQueueOffer(uid, slotKey).catch(() => {})
    throw new Error(entry ? 'Цей час уже минув' : 'Пропозиція вже недійсна')
  }
  const durationHours = entry.durationHours || 1
  // Запрошених може бути кілька (режим «Розсилка») — час дістається першому, хто його зайняв
  const step = Number((await get(iRef('admin_settings/interval')).catch(() => null))?.val()) || 30
  if (!(await claimSlot(offer.date, offer.time, durationHours, step, entry.bufferMin || 0, master))) {
    await clearQueueOffer(uid, slotKey).catch(() => {})
    // Не встиг — лишаємо в черзі: коли час знову звільниться, його покличуть
    await update(iRef(`queue/${slotKey}/entries/${uid}`), { status: 'waiting', offeredAt: null }).catch(() => {})
    throw new Error('Цей слот щойно зайняли. Оберіть інший час.')
  }
  try { await createBooking(uid, {
    date: offer.date,
    time: offer.time,
    serviceType: entry.studentType,
    ...(entry.serviceId ? { serviceId: entry.serviceId } : {}),
    ...(entry.serviceName ? { serviceName: entry.serviceName } : {}),
    ...(entry.price > 0 ? { price: entry.price } : {}),
    ...(entry.bufferMin > 0 ? { bufferMin: entry.bufferMin } : {}),
    durationHours,
    ...(master ? { masterId: master } : {}),
    studentName: entry.name || profile?.name || '',
    phone: entry.phone || profile?.phone || '',
  }) } catch (e) {
    await releaseClaim(offer.date, offer.time, durationHours, entry.bufferMin || 0, master).catch(() => {})
    throw e
  }
  // Запис уже є — збій прибирання запрошення не має виглядати як невдалий запис
  await claimReservedSlot(offer.date, offer.time, uid, master).catch(() => {})
  await clearQueueOffer(uid, slotKey).catch(() => {})
}

// Мої черги: userQueue/{uid}/{slotKey} — копію веде сервер (onQueueEntryChanged); демо — з самої черги
export function subscribeUserQueue(uid, callback) {
  const r = iRef(DEMO ? 'queue' : `userQueue/${uid}`)
  const handler = onValue(r, snap => {
    const data = snap.val() || {}
    const slots = []
    Object.entries(data).forEach(([slotKey, v]) => {
      const entry = DEMO ? v?.entries?.[uid] : v
      if (!entry || typeof entry !== 'object') return
      const { master, date, time } = parseQKey(slotKey)
      slots.push({ slotKey, date, time, master, ...entry })
    })
    slots.sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date)
      return a.time.localeCompare(b.time)
    })
    callback(slots)
  }, () => callback([]))
  return () => off(r, 'value', handler)
}

export async function declineQueueOffer(uid, slotKey, date, time) {
  const slotId = `slot${time.replace(':', '')}`
  const { master } = parseQKey(slotKey)
  await update(iRef(""), {
    [`queue/${slotKey}/entries/${uid}`]: null,
    [`${slotsRoot(master)}/${date}/${slotId}/offeredTo/${uid}`]: null,
    [`users/${uid}/queueOffers/${slotKey}`]: null,
  })
}

// ─── ADMIN SETTINGS ──────────────────────────────────────────────
export async function getAdminSettings() {
  const snap = await get(iRef('admin_settings'))
  setTz(snap.val()?.timeZone)
  return snap.exists() ? snap.val() : { lunchEnabled: false, lunchStart: 12, lunchEnd: 13, workStart: 9, workEnd: 18, interval: 30 }
}

// Анкета клієнта (форму задає майстер у admin_settings/intake): відповіді лежать у users/{uid}/intake
export async function getMyIntake(uid) {
  const snap = await get(iRef(`users/${uid}/intake`))
  return snap.exists() ? snap.val() : null
}

export async function saveMyIntake(uid, items) {
  await set(iRef(`users/${uid}/intake`), { at: Date.now(), items })
}

// Пакети (абонементи) клієнта: users/{uid}/packages — додає майстер, списує сервер; клієнт лише читає
export async function getMyPackages(uid) {
  const snap = await get(iRef(`users/${uid}/packages`))
  return snap.exists() ? snap.val() : null
}

export async function getAdminServices() {
  const snap = await get(iRef('admin_data/services'))
  if (!snap.exists()) return []
  const val = snap.val()
  const arr = Array.isArray(val) ? val : Object.values(val)
  // старі назви зі скороченнями показуємо повністю («1 год» → «1 година»)
  return arr.filter(s => s && s.active && !s.archived).map(s => ({ ...s, name: unabbrev(s.name), ...(Array.isArray(s.addons) ? { addons: s.addons.map(a => (a ? { ...a, name: unabbrev(a.name) } : a)) } : {}) }))
}

// ─── REVIEWS (публічні, для лендингу) ──────────────────────────────
// Те саме дерево reviews/{uid}/{id}, що читає адмінка (id4drive-settings.jsx
// toggleReviewHidden) — сюди ж вона пише status:"hidden" для схованих.
export async function getApprovedReviews(max = 12) {
  const snap = await get(iRef('reviews'))
  if (!snap.exists()) return []
  const data = snap.val()
  const list = []
  Object.entries(data).forEach(([uid, userReviews]) => {
    Object.entries(userReviews || {}).forEach(([id, v]) => {
      if (v && v.status !== 'hidden') list.push({ id, uid, ...v })
    })
  })
  list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
  return list.slice(0, max)
}

// ─── CHAT ────────────────────────────────────────────────────────
// Тред «Салон» (власник) — chats/{uid}; окремий тред із майстром салону — chats_m/{mid}/{uid} (mid не заданий → «Салон»).
const chatPath = (uid, mid) => mid ? `chats_m/${mid}/${uid}` : `chats/${uid}`
const metaPath = (uid, mid) => mid ? `chatMeta_m/${mid}/${uid}` : `chatMeta/${uid}`

export function subscribeStudentChat(uid, callback, mid) {
  const r = iRef(chatPath(uid, mid))
  // clearedKey — останнє повідомлення на момент «Очистити чат»: його й старші ховаємо лише в клієнта, у майстра вони лишаються.
  // Ключі push упорядковані за часом сервера, тож неточний годинник телефона не заважає.
  const c = iRef(`${metaPath(uid, mid)}/clearedKey`)
  let data = null, cleared = null
  const emit = () => {
    if (data === null || cleared === null) return
    callback(Object.entries(data)
      .map(([id, m]) => ({ ...m, id }))
      .filter(m => !cleared || m.id > cleared)
      .sort((a, b) => (a.ts || 0) - (b.ts || 0)))
  }
  const handler = onValue(r, snap => { data = snap.val() || {}; emit() })
  const hc = onValue(c, snap => { cleared = snap.val() || ''; emit() }, () => { cleared = ''; emit() })
  return () => { off(r, 'value', handler); off(c, 'value', hc) }
}

export async function sendStudentMessage(uid, text, mid) {
  const time = new Date().toLocaleTimeString('uk', { hour: '2-digit', minute: '2-digit' })
  await push(iRef(chatPath(uid, mid)), {
    from: 'student',
    text,
    time,
    ts: Date.now(),
  })
  await update(iRef(metaPath(uid, mid)), {
    unreadForAdmin: increment(1),
    lastMsg: text,
    lastTs: Date.now(),
  })
}

export async function markDirectChatRead(uid, mid) {
  await set(iRef(`${metaPath(uid, mid)}/unreadForStudent`), 0)
}

export async function clearStudentChat(uid, mid) {
  const last = Object.keys((await get(iRef(chatPath(uid, mid)))).val() || {}).sort().pop()
  await update(iRef(metaPath(uid, mid)), { ...(last ? { clearedKey: last } : {}), unreadForStudent: 0 })
}

export function subscribeDirectUnread(uid, callback, mid) {
  const r = iRef(`${metaPath(uid, mid)}/unreadForStudent`)
  const handler = onValue(r, snap => callback(snap.val() || 0), () => callback(0))
  return () => off(r, 'value', handler)
}

// ─── NOTIFICATIONS ────────────────────────────────────────────────
export function subscribeNotifications(uid, callback) {
  const r = iRef(`notifications/${uid}`)
  const handler = onValue(r, snap => {
    const data = snap.val() || {}
    const items = Object.entries(data)
      .map(([id, n]) => ({ ...n, id }))
      .sort((a, b) => (b.ts || 0) - (a.ts || 0))
    callback(items)
  })
  return () => off(r, 'value', handler)
}

export function clearNotification(uid, notifId) {
  return remove(iRef(`notifications/${uid}/${notifId}`))
}

export function clearAllNotifications(uid) {
  return remove(iRef(`notifications/${uid}`))
}

export async function sendWelcomeIfEnabled(uid) {
  try {
    const [settingsSnap, userSnap] = await Promise.all([
      get(iRef('admin_settings/autoWelcome')),
      get(iRef(`users/${uid}/welcomeSent`)),
    ])
    if (!settingsSnap.exists() || settingsSnap.val()?.enabled === false) return
    if (userSnap.exists()) return
    const _n = new Date()
    const _dl = `${String(_n.getDate()).padStart(2,'0')}.${String(_n.getMonth()+1).padStart(2,'0')}`
    const _tl = `${String(_n.getHours()).padStart(2,'0')}:${String(_n.getMinutes()).padStart(2,'0')}`
    await Promise.all([
      push(iRef(`notifications/${uid}`), { type:'system', title:tr('Вітаємо! 🎉'), body:tr('Ваш профіль підключено. Забронюйте перший запис онлайн.'), date:_dl, time:_tl, ts:Date.now() }),
      update(iRef(`users/${uid}`), { welcomeSent: true }),
    ])
  } catch (_) { /* ignore */ }
}

// ─── РЕДАГУВАННЯ ПОВІДОМЛЕНЬ (до 24 год; відмітка editedAt) ───────
export async function editStudentMessage(uid, id, text, mid) {
  await update(iRef(`${chatPath(uid, mid)}/${id}`), { text, editedAt: Date.now() })
}

export async function editGeneralMessage(id, text) {
  await update(iRef(`chats/general/${id}`), { text, editedAt: Date.now() })
}
