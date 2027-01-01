import { useState, useEffect, useMemo, useContext } from 'react'
import Hint from './Hint'
import CalLegend from './CalLegend'
import { createPortal } from 'react-dom'
import { useToast } from '../../hooks/useToast'
import { useBackClose } from '../../hooks/useBackButton'
import { dueLabel } from '../../utils/prepay'
import { cancelBooking, rateBooking, saveStudentNote, createBooking, claimSlot, subscribeSlotsForDate, getAdminSettings, subscribeMonthAvailability, setClientMaster, getClientMaster, subscribeMasters, saveReview, subscribeMyReviews, getCalToken, getCurrentIid, subscribeMasterSettings, getSlotsForDate, getAdminServices, getMyPackages, releaseClaim } from '../../firebase/db'
import { formatDurHours } from '../../utils/format'
import { normAddons, addonsLabel, bufferOf, rangeTaken } from '../../addons'
import { normPackages, expiresLabel } from '../../packages'
import { parseYMD, getMonthShort, getMonthGen, getMonthGrid, getMonthName, formatDateYMD, isPast, isSameDay } from '../../utils/date'
import { LicenseContext } from '../../hooks/useLicense'
import './BookingsTab.css'
import './BookTab.css'
import { money } from '../../currency'
import { getTz, salonMs, salonNow } from '../../tz'
import { mergeMasterSchedule, mergeMasterServices } from '../../masterSettings'
import { lunchForDate, isOffDay, tooCloseBooking, stickyChecker, servicePriceOn } from '../../utils/bookingLimits'
import { MetalIcon } from '../../MetalIcon'
import { tr, getLang } from '../../i18n'
import { hoursText, hoursAcc, minutesText, daysText } from '../../utils/units.js'
import { debtOf } from '../../hooks/useBookings'

// Мінімальний час до запису, коли клієнт ще може самостійно скасувати (год)
const CANCEL_WINDOW_HOURS = 24
// «пн, 30 листопада» — родовий відмінок; для іншої мови інтерфейсу toLocaleDateString підмінено в i18n
// назва послуги вже закінчується тривалістю («Стандарт 1 год») — не дублюємо її
const nameHasDur = (name, hours) => { const d = formatDurHours(hours || 1); return typeof name === 'string' && name.trim().endsWith(d) }
const fmtLongDate = (d) => { const x = typeof d === 'string' ? parseYMD(d) : new Date(d); return isNaN(x) ? String(d || '') : x.toLocaleDateString('uk-UA', { weekday: 'long', day: 'numeric', month: 'long' }) }

function hoursUntilLesson(booking) {
  if (!booking?.date || !booking?.time) return Infinity
  return (salonMs(booking.date, booking.time) - Date.now()) / 3600000
}

// Кінець запису (мс): початок + тривалість. Без дати/часу — нескінченність (не відкидаємо запис)
function lessonEndMs(b) {
  if (!b?.date || !b?.time) return Infinity
  return salonMs(b.date, b.time) + (b.durationHours || 1) * 3600000
}

function lessonCountdown(b) {
  if (!b?.date || !b?.time) return null
  const diff = salonMs(b.date, b.time) - Date.now()
  if (diff <= 0) return null
  const days = Math.floor(diff / 86400000)
  const hrs = Math.floor((diff % 86400000) / 3600000)
  const mins = Math.floor((diff % 3600000) / 60000)
  if (days > 0) return hrs > 0 ? `${daysText(days)} ${hoursText(hrs)}` : daysText(days)
  if (hrs > 0) return mins > 0 ? `${hoursText(hrs)} ${minutesText(mins)}` : hoursText(hrs)
  return minutesText(mins)
}

// ─── RESCHEDULE MODAL ────────────────────────────────────────────
function RescheduleModal({ booking, bookings, user, profile, onClose, onDone }) {
  // Салон: перенос лишається в календарі ТОГО Ж майстра, у якого запис. Корінь слотів перемикаємо до підписок і повертаємо при закритті.
  const [prevMaster] = useState(() => { const p = getClientMaster(); setClientMaster(booking.masterId || null); return p })
  useEffect(() => () => setClientMaster(prevMaster), [prevMaster])
  useBackClose(true, onClose)
  const { showToast: showModalToast, ToastEl: ModalToastEl } = useToast()
  const isVipStudent = profile?.isVip === true
  const [today] = useState(() => { const d = salonNow(); d.setHours(0,0,0,0); return d })
  const [viewMonth, setViewMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1))
  const [selectedDate, setSelectedDate] = useState(null)
  const [slots, setSlots] = useState({})
  const [selectedTime, setSelectedTime] = useState(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [adminSettingsRaw, setAdminSettings] = useState({ lunchEnabled: true, lunchStart: 12, lunchEnd: 13 })
  // Салон: власний графік майстра (обід, вихідні) — поверх налаштувань салону, як і при новому записі
  const [masterMs, setMasterMs] = useState(null)
  useEffect(() => (booking.masterId && booking.masterId !== getCurrentIid() ? subscribeMasterSettings(booking.masterId, setMasterMs) : undefined), [booking.masterId])
  const adminSettings = useMemo(() => mergeMasterSchedule(adminSettingsRaw, masterMs), [adminSettingsRaw, masterMs])
  const isPrivateStudent = profile?.studentType === 'private'
  const [monthAvail, setMonthAvail] = useState({})

  const durationHours = booking.durationHours || 1
  // Перерва після запису (з послуги на момент запису) переходить на нове місце разом із записом
  const bufferMin = bufferOf(booking)

  useEffect(() => {
    getAdminSettings().then(s => setAdminSettings(s)).catch(() => {})
  }, [])

  useEffect(() => {
    setMonthAvail({})
    const unsub = subscribeMonthAvailability(viewMonth.getFullYear(), viewMonth.getMonth(), avail => setMonthAvail(avail), { vip: isVipStudent, priv: isPrivateStudent })
    return unsub
  }, [viewMonth, isVipStudent, isPrivateStudent])

  useEffect(() => {
    setSelectedTime(null) // час, обраний для іншого дня, тут може бути зайнятий або закритий
    if (!selectedDate) { setSlots({}); return }
    setLoading(true)
    const unsub = subscribeSlotsForDate(formatDateYMD(selectedDate), data => {
      setSlots(data || {})
      setLoading(false)
    })
    return unsub
  }, [selectedDate])

  function isBlockedByLunch(time) {
    const { lunchEnabled, lunchStart, lunchEnd } = lunchForDate(adminSettings, selectedDate)
    if (!lunchEnabled || isOffDay(adminSettings, selectedDate)) return false
    const [h, m] = time.split(':').map(Number)
    const startMin = h * 60 + m
    const endMin = startMin + durationHours * 60
    return startMin < lunchEnd * 60 && endMin > lunchStart * 60
  }

  function wouldOverlap(time) {
    const [h, m] = time.split(':').map(Number)
    const startMin = h * 60 + m
    const endMin = startMin + durationHours * 60
    // Кінець робочого дня: кожна наступна година запису має бути в сітці (як і для нового запису), крім цілісного довгого слота
    if (!((slots[`slot${time.replace(':', '')}`]?.durMin || 0) >= durationHours * 60)) {
      for (let min = startMin + 60; min < endMin; min += 60) {
        if (!slots[`slot${String(Math.floor(min / 60)).padStart(2, '0')}${String(min % 60).padStart(2, '0')}`]) return true
      }
    }
    if (Object.values(slots).some(s => {
      if (s.available !== false) return false
      const [sh, sm] = (s.time || '').split(':').map(Number)
      const sMin = sh * 60 + sm
      return sMin >= startMin && sMin < endMin
    })) return true
    // Слоти одразу після запису мають бути вільні — там перерва
    return bufferMin > 0 && rangeTaken(slots, endMin, endMin + bufferMin, { ignoreClosed: true })
  }

  const slotsList = useMemo(() => { const stickyOk = stickyChecker(adminSettings, slots, selectedDate); return Object.values(slots)
    .filter(s => s.time && !s.personal && !(s.adminBlocked && s.available !== false))
    .filter(s => !s.vipOnly || isVipStudent)
    .filter(s => !s.privateOnly || isPrivateStudent)
    // Ті самі обмеження, що й для нового запису: не в минулому і не пізніше ніж за N годин до початку
    .filter(s => selectedDate && salonMs(formatDateYMD(selectedDate), s.time) > Date.now() + (Number(adminSettings.bookCutoffHours ?? 2) || 0) * 3600000)
    .sort((a, b) => (a.time || '').localeCompare(b.time || ''))
    .map(s => ({
      ...s,
      lunchBlocked: !s.lunchOverride && isBlockedByLunch(s.time),
      overlapBlocked: s.available !== false && wouldOverlap(s.time),
    }))
    .filter(s => !s.lunchBlocked)
    .filter(s => s.available === false || stickyOk(Number(s.time.slice(0, 2)) * 60 + Number(s.time.slice(3, 5)), durationHours * 60)) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  , [slots, adminSettings, durationHours, isVipStudent, isPrivateStudent, selectedDate])

  // Горизонт розкладу — як у новому записі
  const maxDate = new Date(today); maxDate.setDate(maxDate.getDate() + (isPrivateStudent ? (adminSettings.calendarOpenDays ?? 30) : (adminSettings.schoolCalendarOpenDays ?? 14)))
  const days = useMemo(() => getMonthGrid(viewMonth.getFullYear(), viewMonth.getMonth()), [viewMonth])

  const handleConfirm = async () => {
    if (!selectedDate || !selectedTime) return
    // Той самий день дозволено, але не той самий час
    if (formatDateYMD(selectedDate) === booking.date && selectedTime === booking.time) return
    const pauseDays = profile?.noIntervalLimit ? 0 : adminSettings.minBookingIntervalDays
    const near = tooCloseBooking(bookings, formatDateYMD(selectedDate), pauseDays, booking.id)
    if (near) { showModalToast(`Між записами має бути щонайменше ${daysText(pauseDays)}. Ви вже записані на ${near.date.slice(8)}.${near.date.slice(5, 7)}.`); return }
    setSaving(true)
    let claimed = false // зайняли новий час — якщо запис не створиться, звільняємо
    const newDate = formatDateYMD(selectedDate)
    try {

      // Перерахунок надбавки за новими слотами + заборона VIP-годин для не-VIP
      const [nh, nm] = selectedTime.split(':').map(Number)
      const newStartMin = nh * 60 + (nm || 0)
      let newSurcharge = 0
      for (let i = 0; i < durationHours; i++) {
        const slotMin = newStartMin + i * 60
        const key = `slot${String(Math.floor(slotMin / 60)).padStart(2, '0')}${String(slotMin % 60).padStart(2, '0')}`
        newSurcharge += slots[key]?.surcharge || 0
        if (i > 0 && !isVipStudent && slots[key]?.vipOnly) {
          showModalToast('Неможливо перенести: наступна година є VIP-слотом')
          setSaving(false)
          return
        }
      }
      // Ціна = стара ціна + різниця надбавки. Знижка клієнта — фіксована сума за годину (а не %),
      // тож вона вже врахована в старій ціні і на різницю надбавки не діє.
      const oldSurcharge = booking.surcharge || 0
      let newPrice = booking.price
      if (booking.price != null) {
        newPrice = Math.max(0, booking.price + (newSurcharge - oldSurcharge))
      } else if (newSurcharge > 0) {
        newPrice = newSurcharge
      }
      // За пакетом ціну (лише допуслуги) і надбавку не чіпаємо
      const isPkg = !!booking.packageId && !booking.packageError
      if (isPkg) {
        newPrice = booking.price
        // Пакет має діяти й у новий день — інакше сервер не зможе списати візит
        const pkg = normPackages(await getMyPackages(user.uid).catch(() => null)).find(p => p.id === booking.packageId)
        if (pkg?.expiresAt && newDate > new Date(pkg.expiresAt).toLocaleDateString('sv-SE', { timeZone: getTz() })) {
          showModalToast(`Пакет діє ${expiresLabel(pkg)} — оберіть ранішу дату`)
          setSaving(false)
          return
        }
      } else {
        // Фіксована ціна слота діє лише для нього: на такий слот — його ціна, з такого — знову тариф послуги
        const newFixed = slots[`slot${selectedTime.replace(':', '')}`]?.fixedPrice ?? null
        const oldFixed = (await getSlotsForDate(booking.date).catch(() => ({})))?.[`slot${booking.time.replace(':', '')}`]?.fixedPrice ?? null
        const extra = Number(booking.addonsPrice) || 0
        if (newFixed != null) { newPrice = newFixed + extra; newSurcharge = 0 }
        else if (oldFixed != null && booking.price === oldFixed + extra) {
          const svc = mergeMasterServices(await getAdminServices().catch(() => []), masterMs).find(s => s.id === booking.serviceId)
          if (svc) {
            const hrs = durationHours - normAddons(booking.addons).reduce((s, a) => s + (Number(a.minutes) || 0), 0) / 60
            const custom = profile?.customPrice > 0 ? Number(profile.customPrice) : null
            const base = custom != null ? custom * hrs : servicePriceOn(svc, newDate) * (hrs / ((svc.duration || 60) / 60)) - (Number(profile?.discount) || 0) * hrs
            newPrice = Math.max(0, Math.round(base + newSurcharge)) + extra
          }
        }
      }

      // 1. Атомарно займаємо весь новий діапазон ДО скасування старого
      claimed = await claimSlot(newDate, selectedTime, durationHours, adminSettings.interval || 30, bufferMin, booking.masterId || null)
      if (!claimed) {
        showModalToast('Цей слот щойно зайняли. Оберіть інший час.')
        setSaving(false)
        return
      }
      // 2. Спершу створюємо новий запис і лише потім скасовуємо старий: якщо зв'язок обірветься посередині,
      //    клієнт не лишиться зовсім без запису
      await createBooking(user.uid, {
        date: newDate,
        time: selectedTime,
        serviceType: booking.serviceType,
        serviceId: booking.serviceId,
        serviceName: booking.serviceName,
        price: newPrice,
        surcharge: isPkg ? undefined : (newSurcharge || undefined),
        discountAmt: booking.discountAmt || undefined,
        durationHours,
        addons: normAddons(booking.addons).length ? normAddons(booking.addons) : undefined,
        addonsPrice: booking.addonsPrice || undefined,
        bufferMin: bufferMin || undefined,
        // Запис за пакетом: новий запис успадковує пакет, а ключ списання лишається старим (сервер не спише двічі)
        packageId: booking.packageId && !booking.packageError ? booking.packageId : undefined,
        packageName: booking.packageId && !booking.packageError ? booking.packageName : undefined,
        packageUseId: booking.packageId && !booking.packageError ? (booking.packageUseId || booking.id) : undefined,
        studentName: booking.studentName,
        phone: booking.phone,
        masterId: booking.masterId || undefined,
        rescheduledFrom: `${booking.date} ${booking.time}`,
        studentNote: booking.studentNote || undefined,
      })
      claimed = false
      // 3. Скасовуємо старий (відновлює старі слоти)
      await cancelBooking(user.uid, booking.id, { isReschedule: true })
      onDone()
    } catch (e) {
      if (claimed) releaseClaim(newDate, selectedTime, durationHours, bufferMin, booking.masterId || null).catch(() => {})
      showModalToast('Помилка: ' + e.message)
    } finally {
      setSaving(false)
    }
  }

  return createPortal(
    <div className="dialog-backdrop show" onClick={e => e.target.classList.contains('dialog-backdrop') && onClose()} ref={el => el && (el.scrollTop = 0)}>
      {ModalToastEl}
      <div className="dialog">
        <button type="button" className="dialog-close" aria-label="Закрити" onClick={onClose}>✕</button>
        <div className="dialog-handle" />
        <div className="dialog-title"><span style={{display:'inline-flex',alignItems:'center',gap:7}}><MetalIcon name="calendar" size={20}/>Перенести запис</span></div>
        <div className="dialog-sub">
          {booking.serviceName && <><span>{booking.serviceName}</span>{' · '}</>}{`${fmtLongDate(booking.date)}, ${booking.time}`}
        </div>

        <div className="win-cols">
        {/* CALENDAR */}
        <div className="cal-card">
          <div className="cal-head">
            <button className="cal-nav-btn" aria-label="Попередній місяць" onClick={() => setViewMonth(m => new Date(m.getFullYear(), m.getMonth() - 1, 1))}>‹</button>
            <div className="cal-month">{getMonthName(viewMonth.getMonth())} {viewMonth.getFullYear()}</div>
            <button className="cal-nav-btn" aria-label="Наступний місяць" onClick={() => setViewMonth(m => new Date(m.getFullYear(), m.getMonth() + 1, 1))}>›</button>
          </div>
          <div className="cal-weekdays">
            {['Пн','Вт','Ср','Чт','Пт','Сб','Нд'].map(d => <div key={d} className="cal-wd">{d}</div>)}
          </div>
          <div className="cal-days">
            {days.map((d, i) => {
              if (!d) return <div key={i} className="cal-day empty" />
              const disabled = isPast(d) || d > maxDate
              const isToday = isSameDay(d, today)
              const selected = selectedDate && isSameDay(d, selectedDate)
              const dateStr = formatDateYMD(d)
              const avail = monthAvail[dateStr]
              const availClass = !disabled ? (avail ? `day-${avail}` : '') : ''
              return (
                <button
                  key={i}
                  className={`cal-day ${disabled ? 'disabled' : ''} ${isToday ? 'today' : ''} ${selected ? 'selected' : ''} ${availClass}`}
                  onClick={() => !disabled && setSelectedDate(d)}
                  disabled={disabled}
                >
                  {d.getDate()}
                </button>
              )
            })}
          </div>
          <CalLegend />
        </div>

        {/* TIME SLOTS */}
        {selectedDate && (
          <>
            <div className="fg-label">
              Час · {fmtLongDate(selectedDate)}
            </div>
            {loading ? (
              <div style={{ textAlign:'center', padding:16 }}><div className="spinner" style={{ margin:'0 auto' }} /></div>
            ) : slotsList.length === 0 ? (
              <div className="fg-muted fg-center" style={{ padding:'var(--sp-4)' }}>На цю дату немає слотів</div>
            ) : (
              <div className="slots-grid">
                {slotsList.map(slot => {
                  const unavail = slot.available === false || slot.overlapBlocked
                  const isSelected = selectedTime === slot.time
                  return (
                    <button
                      key={slot.time}
                      className={`slot ${unavail ? 'taken' : ''} ${isSelected ? 'selected' : ''}`}
                      onClick={() => !unavail && setSelectedTime(slot.time)}
                      disabled={unavail}
                    >
                      <div className="slot-time">{slot.time}</div>
                    </button>
                  )
                })}
              </div>
            )}
          </>
        )}
        </div>

        <div className="dialog-actions modal-footer">
          <button className="dialog-btn secondary" onClick={onClose}>Скасувати</button>
          <button
            className="dialog-btn primary"
            onClick={handleConfirm}
            disabled={!selectedDate || !selectedTime || saving}
          >
            {saving ? 'Зберігаємо...' : 'Перенести →'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}

// ─── MAIN ────────────────────────────────────────────────────────
export default function BookingsTab({ user, profile, bookingsData, onOpenCalendar }) {
  const { readOnly: licenseReadOnly } = useContext(LicenseContext)
  const { upcoming, completed, loading } = bookingsData
  // ?review=<bookingId> з пушу «Оцініть урок» — прокрутити до картки уроку (там зірки оцінки) і підсвітити
  useEffect(() => {
    if (loading) return
    let id = null
    try { id = new URLSearchParams(window.location.search).get('review') } catch { /* немає window */ }
    const el = id ? document.getElementById('booking-' + id) : null
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.style.outline = '2px solid #fbbf24'
    const tm = setTimeout(() => { el.style.outline = '' }, 3000)
    return () => clearTimeout(tm)
  }, [loading, upcoming.length, completed.length])
  const [rescheduleBooking, setRescheduleBooking] = useState(null)
  const [masters, setMasters] = useState([]) // салон: імена майстрів для підпису запису
  useEffect(() => subscribeMasters(setMasters), [])
  const ownerMaster = masters.find(m => m.owner)
  // Запис до власника не має masterId — у салоні підписуємо його ім'ям власника
  const masterOf = (b) => masters.find(m => m.id === b.masterId) || (masters.length > 1 && !b.masterId ? ownerMaster : null)
  const [myReviews, setMyReviews] = useState({}) // reviews/{uid}/{bookingId}
  useEffect(() => (user?.uid ? subscribeMyReviews(user.uid, setMyReviews) : undefined), [user?.uid])
  const [reviewDraft, setReviewDraft] = useState(null) // { id, rating, text }
  const [reviewSaving, setReviewSaving] = useState(false)
  const submitReview = async (b) => {
    if (!reviewDraft?.rating) return
    setReviewSaving(true)
    try {
      await saveReview(user.uid, b, reviewDraft.rating, reviewDraft.text, profile?.name || b.studentName || '')
      setReviewDraft(null)
    } catch { showToast('Не вдалося надіслати відгук. Спробуйте ще раз.', 'error') }
    setReviewSaving(false)
  }
  const [cancelConfirmId, setCancelConfirmId] = useState(null)
  const [noteOpenId, setNoteOpenId] = useState(null)
  // Підписка на календар уже ввімкнена? (тоді кнопку «Синхронізувати» в картці «Наступний запис» не показуємо)
  const [calSynced, setCalSynced] = useState(null)
  useEffect(() => { getCalToken(user.uid).then(t => setCalSynced(!!t)).catch(() => setCalSynced(true)) }, [user.uid])
  const [noteDraft, setNoteDraft] = useState('')
  const [toast, setToast] = useState(null)
  const [adminCfg, setAdminCfg] = useState({ bookCutoffHours: 2, studentCanCancel: true })
  useEffect(() => { getAdminSettings().then(s => setAdminCfg(s)).catch(() => {}) }, [])
  const cancelCutoff = Number(adminCfg.bookCutoffHours ?? 2) || 0 // типові 2 год — як показує адмінка, доки майстер не зберіг налаштування
  const cancelAllowed = adminCfg.studentCanCancel !== false
  const rescheduleAllowed = adminCfg.studentCanReschedule !== false // окремий дозвіл від скасування
  const totalDebt = useMemo(
    // Лише борг, який записав майстер: позначки «оплачено» адмінка не ставить, тож ціни минулих візитів боргом не є
    () => completed.reduce((s, b) => s + debtOf(b), 0),
    [completed]
  )
  const [showAllCompleted, setShowAllCompleted] = useState(false)

  const showToast = (msg, type = 'success') => {
    setToast({ msg, type })
    setTimeout(() => setToast(null), 3200)
  }

  const handleCancel = async (booking) => {
    if (!cancelAllowed) { showToast('Скасувати запис може лише майстер — напишіть йому.', 'error'); return }
    if (hoursUntilLesson(booking) < cancelCutoff) {
      showToast(`Скасувати запис можна не пізніше ніж за ${hoursAcc(cancelCutoff)} до початку. Зверніться до майстра.`, 'error')
      return
    }
    if (cancelConfirmId !== booking.id) {
      setCancelConfirmId(booking.id)
      return
    }
    setCancelConfirmId(null)
    try {
      await cancelBooking(user.uid, booking.id)
      showToast(`Запис ${fmtLongDate(booking.date)} о ${booking.time} скасовано`)
    } catch (e) {
      showToast('Помилка: ' + e.message, 'error')
    }
  }

  const renderCard = (b, isPast = false) => {
    const d = parseYMD(b.date)
    const endTime = b.time && b.durationHours
      ? (() => {
          const [h, m] = b.time.split(':').map(Number)
          const total = h * 60 + (m || 0) + Math.round(b.durationHours * 60)
          return `${String(Math.floor(total / 60)).padStart(2,'0')}:${String(total % 60).padStart(2,'0')}`
        })()
      : null
    const cancelLocked = !cancelAllowed || hoursUntilLesson(b) < cancelCutoff
    const statusClass = b.status === 'confirmed' ? 'status-confirmed'
      : b.status === 'cancelled' || b.status === 'noshow' ? 'status-cancelled' : 'status-pending'
    const statusText = b.status === 'confirmed' ? (isPast ? 'Завершено' : 'Підтверджено')
      : b.status === 'cancelled' ? (b.cancelledBy === 'unpaid' ? 'Знято: без передоплати' : 'Скасовано')
      : b.status === 'noshow' ? 'Не прийшли' : 'Очікує підтвердження'

    return (
      <div key={b.id} id={'booking-' + b.id} className="booking-card">
        <div className="booking-date">
          <div className="booking-day">{d.getDate()}</div>
          <div className="booking-mon">{getMonthShort(d.getMonth())}</div>
        </div>
        <div className="booking-body">
          <div className="booking-time">
            {b.time}{endTime ? ` — ${endTime}` : ''}
          </div>
          <div className="booking-type">
            {b.serviceName || 'Запис'}{nameHasDur(b.serviceName, b.durationHours) ? null : <>{' · '}{formatDurHours(b.durationHours || 1)}</>}{' '}
            {masterOf(b) && (
              <span className="booking-sub">· {masterOf(b).name}</span>
            )}
            {((b.manualPrice ?? b.price) > 0) && (
              <span className="booking-price">
                {money(b.manualPrice ?? b.price, ' ')}{b.surcharge > 0 ? ` (+${money(b.surcharge)})` : ''}
              </span>
            )}
          </div>
          {b.packageId && b.packageError && b.status !== 'cancelled' && <div className="booking-meta" style={{color:'var(--gold)'}}>{`Пакет не списано: ${tr(b.packageError)}`}</div>}
          {b.packageId && !b.packageError && <div className="booking-meta"><span style={{display:'inline-flex',alignItems:'center',gap:5}}><MetalIcon name="ticket" size={16}/>З пакета «{b.packageName}»</span></div>}
          {normAddons(b.addons).length > 0 && (
            <div className="booking-meta"><span style={{display:'inline-flex',alignItems:'center',gap:5}}><MetalIcon name="plus" size={16}/>{addonsLabel(normAddons(b.addons))}</span></div>
          )}
          <div className="booking-chips">
            <div className={`booking-status ${statusClass}`}>{statusText}</div>
            {b.isPaid && <div className="booking-status status-confirmed">✓ Оплачено</div>}
            {b.payStatus === 'paid' && b.status !== 'cancelled' && <div className="booking-status status-confirmed">Передоплату внесено</div>}
            {!isPast && b.status === 'confirmed' && lessonCountdown(b) && (
              <div className="booking-status status-pending">⏱ {lessonCountdown(b)}</div>
            )}
          </div>
          {!isPast && b.status !== 'cancelled' && b.payStatus === 'awaiting' && (
            <div className="booking-box booking-box--gold">
              <span className="booking-box-t" style={{color:'var(--gold)'}}>Очікує оплати{b.prepayAmount ? ` · ${money(b.prepayAmount)}` : ''}</span>
              {b.payDueAt ? `Оплатіть до ${dueLabel(b.payDueAt)} — інакше запис зніметься` : 'Внесіть передоплату, щоб зберегти запис.'}
              {/^https:\/\/\S{4,}$/.test(adminCfg.prepayLink || '') && (
                <a className="fg-btn fg-btn--primary" style={{marginTop:8,textDecoration:'none',display:'flex',alignItems:'center',justifyContent:'center'}} href={adminCfg.prepayLink} target="_blank" rel="noopener noreferrer">Внести передоплату</a>
              )}
            </div>
          )}
          {isPast && b.status !== 'cancelled' && (b.lessonRating >= 1 || b.lessonNote) && (
            <div className="booking-box booking-box--gold">
              <span className="booking-box-t" style={{color:'var(--gold)'}}>Оцінка майстра</span>
              {b.lessonRating >= 1 && <span style={{fontSize:'var(--fs-md)',letterSpacing:1,color:'#fbbf24'}}>{'★'.repeat(Math.min(5, Math.round(b.lessonRating)))}{'☆'.repeat(5 - Math.min(5, Math.round(b.lessonRating)))}</span>}
              {b.lessonNote && <div>{b.lessonNote}</div>}
            </div>
          )}
          {isPast && b.status === 'confirmed' && b.instructorNote && (
            <div className="booking-box booking-box--blue">
              <span className="booking-box-t" style={{color:'var(--acc-hi)'}}><span style={{display:'inline-flex',alignItems:'center',gap:5}}><MetalIcon name="note" size={16}/>Нотатка майстра</span></span>
              <span data-no-i18n data-notrans="">{b.instructorNote}</span>
            </div>
          )}
          {/* Записи з архіву (старші за рік) змінити вже не можна — зірки лише для чинних */}
          {isPast && b.status === 'confirmed' && !b.archived && (
            <div className="booking-rate">
              <span className="fg-muted">Оцінка:</span>
              {[1,2,3,4,5].map(star => (
                <span
                  key={star}
                  role="button"
                  aria-label={`Оцінка ${star} з 5`}
                  onClick={() => rateBooking(user.uid, b.id, star).catch(()=>{})}
                  style={{
                    fontSize:'var(--fs-xl)', cursor:'pointer', lineHeight:1, padding:'4px 2px', minWidth:32, minHeight:32, display:'inline-flex', alignItems:'center', justifyContent:'center', boxSizing:'border-box',
                    color: (b.rating || 0) >= star ? '#fbbf24' : 'rgba(160,170,190,0.6)', // порожня зірка — помітна (кнопка), але явно не обрана
                    transition:'color 0.15s',
                  }}
                >★</span>
              ))}
            </div>
          )}
          {isPast && b.status === 'confirmed' && (() => {
            const rv = myReviews[b.id]
            const masterName = b.masterId ? (masters.find(m => m.id === b.masterId)?.name || '') : ''
            if (reviewDraft?.id === b.id) return (
              <div className="booking-box">
                {masterName && <div className="fg-muted">{`Відгук для майстра: ${masterName}`}</div>}
                <div style={{display:'flex',gap:2,marginBottom:6}}>
                  {[1,2,3,4,5].map(star => (
                    <span key={star} role="button" aria-label={`Оцінка ${star} з 5`} onClick={() => setReviewDraft(d => ({ ...d, rating: star }))} style={{fontSize:'var(--fs-2xl)',cursor:'pointer',lineHeight:1,padding:'2px',minWidth:32,minHeight:32,display:'inline-flex',alignItems:'center',justifyContent:'center',color: reviewDraft.rating >= star ? '#fbbf24' : 'rgba(160,170,190,0.6)'}}>★</span>
                  ))}
                </div>
                <textarea value={reviewDraft.text} maxLength={1000} rows={3} placeholder="Що сподобалось? (необов'язково)"
                  onChange={e => setReviewDraft(d => ({ ...d, text: e.target.value }))}
                  className="fg-input booking-ta"/>
                <div className="fg-grid-2">
                  <button className="fg-btn booking-rv-btn" onClick={() => setReviewDraft(null)}>Скасувати</button>
                  <button className="fg-btn fg-btn--primary booking-rv-btn" disabled={!reviewDraft.rating || reviewSaving} onClick={() => submitReview(b)}>{reviewSaving ? 'Надсилаємо…' : 'Надіслати'}</button>
                </div>
              </div>
            )
            if (b.archived && !rv) return null
            if (rv) return (
              <div className="booking-meta">
                <span style={{display:'inline-flex',alignItems:'center',gap:5}}><MetalIcon name="edit" size={16}/>{`Ваш відгук${rv.status === 'hidden' ? ' (прихований майстром)' : ''}: `}</span>{rv.text ? <span data-no-i18n data-notrans="">{`«${rv.text}»`}</span> : ''}
                {rv.status !== 'hidden' && <button onClick={() => setReviewDraft({ id: b.id, rating: rv.rating || 5, text: rv.text || '' })} className="booking-link">Змінити</button>}
              </div>
            )
            return (
              <button className="cal-add-btn cal-add-btn--gold" onClick={() => setReviewDraft({ id: b.id, rating: b.rating || 0, text: '' })}>
                <span style={{display:'inline-flex',alignItems:'center',gap:5}}><MetalIcon name="edit" size={16}/>{masterName ? `Залишити відгук майстру ${masterName}` : 'Залишити відгук'}</span>
              </button>
            )
          })()}
          {!isPast && b.status !== 'cancelled' && b.studentConfirmed && (
            <div className="booking-meta" style={{ color: 'var(--green)' }}>
              ✓ Ви підтвердили присутність
            </div>
          )}
          {!isPast && b.status !== 'cancelled' && cancelConfirmId === b.id && (
            <div className="booking-meta" style={{ color: 'var(--fg-full-t)', fontWeight:'var(--fw-bold)' }}>
              {`Скасувати цей запис? Скасування доступне не пізніше ніж за ${hoursAcc(cancelCutoff)}`}
            </div>
          )}
          {!isPast && b.status !== 'cancelled' && cancelLocked && cancelAllowed && (
            <div className="booking-meta">
              <span style={{display:'inline-flex',alignItems:'center',gap:5}}><MetalIcon name="hourglass" size={16}/>{`Скасування — не пізніше ніж за ${hoursAcc(cancelCutoff)}`}</span>
            </div>
          )}
          {!isPast && b.status !== 'cancelled' && (
            <div className="booking-note">
              {noteOpenId === b.id ? (
                <div className="booking-note-edit">
                  <textarea
                    value={noteDraft}
                    onChange={e=>setNoteDraft(e.target.value)}
                    placeholder="Побажання до запису (необов'язково)"
                    maxLength={150}
                    rows={2}
                    className="fg-input booking-ta"
                  />
                  <div className="fg-grid-2">
                    <button className="cal-add-btn cal-add-btn--primary" onClick={()=>{saveStudentNote(user.uid,b.id,noteDraft.trim()).catch(()=>{});setNoteOpenId(null);}}>Зберегти</button>
                    <button className="cal-add-btn" aria-label="Закрити" onClick={()=>setNoteOpenId(null)}>✕</button>
                  </div>
                </div>
              ) : (
                <button className="cal-add-btn cal-add-btn--dashed" onClick={()=>{setNoteOpenId(b.id);setNoteDraft(b.studentNote||'');}}>
                  <span style={{display:'inline-flex',alignItems:'center',gap:5}}><MetalIcon name="chat" size={16}/>{b.studentNote ? b.studentNote : 'Нотатка майстру'}</span>
                </button>
              )}
            </div>
          )}
        </div>
        {!isPast && b.status !== 'cancelled' && (
          <div className="booking-actions">
            {cancelConfirmId !== b.id && !licenseReadOnly && !b.groupKey && rescheduleAllowed && <button className="action-btn action-btn--metal" title="Перенести" aria-label="Перенести" onClick={() => { if (hoursUntilLesson(b) < cancelCutoff) { showToast(`Перенести запис можна не пізніше ніж за ${hoursAcc(cancelCutoff)} до початку. Зверніться до майстра.`, 'error'); return } setRescheduleBooking(b) }}><MetalIcon name="swap" size={20}/><span className="act-cap">Перенести</span></button>}
            {cancelConfirmId === b.id ? (
              <>
                <button className="action-btn action-btn--danger" onClick={() => handleCancel(b)}>Так</button>
                <button className="action-btn" onClick={() => setCancelConfirmId(null)}>Ні</button>
              </>
            ) : (
              <button
                className="action-btn action-btn--metal"
                aria-label={getLang() === 'de' ? 'Stornieren' : 'Скасувати'}
                title={!cancelAllowed ? 'Скасувати запис може лише майстер — напишіть йому.' : cancelLocked ? `Скасування доступне не пізніше ніж за ${hoursAcc(cancelCutoff)}` : 'Скасувати'}
                onClick={() => handleCancel(b)}
                disabled={cancelLocked}
                
              ><MetalIcon name="cross" size={20}/><span className="act-cap">{getLang() === 'de' ? 'Stornieren' : 'Скасувати'}</span></button>
            )}
          </div>
        )}
      </div>
    )
  }

  if (loading) {
    return <div className="cab-loading"><div className="spinner"></div></div>
  }

  return (
    <div className="bk-list">
      {upcoming.length === 0 && completed.length === 0 ? (
        <div className="fg-card empty-state">
          <div className="empty-state-emoji"><MetalIcon name="calendar" size={48}/></div>
          <div className="empty-state-title">Поки нема записів</div>
          <div className="empty-state-desc">Перейди на вкладку Запис і вибери час запису</div>
        </div>
      ) : (
        <>
          {totalDebt > 0 && (
            <div className="fg-card cab-note cab-note--red">
              <div style={{flexShrink:0}}><MetalIcon name="card" size={28}/></div>
              <div className="fg-grow">
                <div className="fg-text" style={{fontWeight:'var(--fw-bold)',color:'var(--fg-full-t)'}}>Заборгованість: {money(totalDebt, ' ')}</div>
                <Hint tone="warn" style={{marginTop:'var(--sp-1)'}}>Зверніться до майстра для оплати</Hint>
              </div>
            </div>
          )}
          {upcoming.length > 0 && (() => {
            // Сьогоднішні записи, що вже закінчились, не вважаємо «наступним»
            const next = upcoming.find(b => lessonEndMs(b) > Date.now())
            if (!next) return null
            const hrs = hoursUntilLesson(next)
            const d = parseYMD(next.date)
            const countdown = !isFinite(hrs) ? '' : hrs <= 0 ? 'Триває зараз' : hrs < 1 ? 'Менше за годину' : hrs < 24 ? `Через ${hoursAcc(Math.round(hrs))}` : `Через ${daysText(Math.round(hrs / 24))}`
            return (
              <div className="fg-card fg-card--accent">
                <div className="fg-row" style={{justifyContent:'space-between'}}>
                  <div className="fg-label">Наступний запис</div>
                  {countdown && <div className="fg-chip">{countdown}</div>}
                </div>
                <div className="bk-next-time">{next.time}</div>
                <div className="fg-text" style={{fontWeight:'var(--fw-bold)'}}>{`${d.getDate()} ${getMonthGen(d.getMonth())}`}{next.serviceName ? ` · ${next.serviceName}` : ''}</div>
                <div className="fg-muted">{formatDurHours(next.durationHours || 1)}{normAddons(next.addons).length > 0 ? ` · +${addonsLabel(normAddons(next.addons))}` : ''}</div>
                {calSynced === false && onOpenCalendar && (
                  <div className="booking-cal-row">
                    <button className="cal-add-btn" onClick={onOpenCalendar}><MetalIcon name="calendar" size={18}/>Синхронізувати з календарем</button>
                  </div>
                )}
              </div>
            )
          })()}
          {upcoming.length > 0 && (
            <>
              <div className="fg-label">Найближчі</div>
              {upcoming.map(b => renderCard(b))}
              {!licenseReadOnly && <Hint style={{marginTop:'var(--sp-2)'}}>{
                rescheduleAllowed && cancelAllowed
                  ? (cancelCutoff > 0 ? `Перенести чи скасувати запис можна кнопками на картці. Скасувати — не пізніше ніж за ${hoursAcc(cancelCutoff)} до початку.` : 'Перенести чи скасувати запис можна кнопками на картці.')
                  : rescheduleAllowed ? 'Перенести запис можна кнопкою на картці. Щоб скасувати — напишіть майстру в чаті.'
                  : cancelAllowed ? 'Скасувати запис можна кнопкою на картці. Щоб перенести — напишіть майстру в чаті.'
                  : 'Щоб перенести чи скасувати запис, напишіть майстру в чаті.'
              }</Hint>}
            </>
          )}
          {completed.length > 0 && (
            <>
              <div className="fg-label">Завершені ({completed.length})</div>
              {(showAllCompleted ? completed : completed.slice(0, 10)).map(b => renderCard(b, true))}
              {completed.length > 10 && (
                <button className="fg-btn" onClick={() => setShowAllCompleted(v => !v)}>
                  {showAllCompleted ? '▲ Сховати' : `▼ Показати всі (${completed.length})`}
                </button>
              )}
            </>
          )}
        </>
      )}

      {rescheduleBooking && (
        <RescheduleModal
          bookings={bookingsData.bookings}
          booking={rescheduleBooking}
          user={user}
          profile={profile}
          onClose={() => setRescheduleBooking(null)}
          onDone={() => { setRescheduleBooking(null); showToast('Запис перенесено') }}
        />
      )}

      {toast && (
        <div style={{
          position:'fixed', bottom:'calc(100px + env(safe-area-inset-bottom, 0px))', left:'50%', transform:'translateX(-50%)',
          background:'var(--surface)', color: toast.type === 'error' ? 'var(--accent)' : 'var(--green)',
          padding:'11px 18px', borderRadius:12, fontSize:'var(--fs-sm)', fontWeight:'var(--fw-semi)',
          boxShadow:'var(--shadow)', zIndex:9999, maxWidth:340, width:'calc(100% - 32px)',
          borderLeft: `3px solid ${toast.type === 'error' ? 'var(--accent)' : 'var(--green)'}`,
          animation:'fadeInUp .2s ease', pointerEvents:'none',
        }}>
          {toast.type !== 'error' && '✓ '}{toast.msg}
        </div>
      )}
    </div>
  )
}
