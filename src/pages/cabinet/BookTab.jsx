import { useUpdateHold } from '../../hooks/useAppUpdate'
import { useState, useEffect, useRef, useMemo } from 'react'
import { getLang } from '../../i18n'
import Hint from './Hint'
import CalLegend from './CalLegend'
import { createPortal } from 'react-dom'
import { mergeMasterSchedule, mergeMasterServices } from '../../masterSettings'
import { prepayAmount, payDueAt, prepayOn, dueLabel } from '../../utils/prepay'
import { subscribeSlotsForDate, createBooking, joinQueue, leaveQueue, subscribeQueueInfo, getAdminSettings, getAdminServices, subscribeMasterSettings, claimSlot, claimReservedSlot, subscribeGroupSeats, joinGroupSeat, newBookingId, getMyIntake, saveMyIntake, getMyPackages, setViewingSlot, clearViewingSlot, subscribeMonthAvailability, subscribeMasters, getMasterWorks, setClientMaster, getClientMaster, releaseClaim, getCurrentIid, getCalToken } from '../../firebase/db'
import { getMonthGrid, getMonthName, getMonthGen, formatDateLabel, formatDateYMD, isPast, isSameDay, parseYMD } from '../../utils/date'
import { getInitials, pluralize } from '../../utils/format'
import { googleCalendarLink, downloadICS } from '../../utils/calendar'
import { isGroupService, capacityOf, groupKeyOf, seatNodeKey, canJoinGroup, seatsLeft, seatsLabel } from '../../groups'
import { normPackages, pickPackage, expiresLabel } from '../../packages'
import { normIntake, answersOf, missingRequired, intakeNeeded, buildItems, YES, NO } from '../../intake'
import { normAddons, pickAddons, addonsTotals, addonsSnapshot, addonsLabel, bufferOf, rangeTaken, rangeSurcharge } from '../../addons'
import { useToast } from '../../hooks/useToast'
import './BookTab.css'
import { money } from '../../currency'
import { getTz, salonMs, salonNow } from '../../tz'
import { lunchForDate, tooCloseBooking, stickyChecker, servicePriceOn } from '../../utils/bookingLimits'
import { MetalIcon } from '../../MetalIcon'
import PhotoViewer from './PhotoViewer'
import { durText, durClock, minutesText, minutesAcc, daysText } from '../../utils/units.js'

// Майстер ще не створив послуг — одна нейтральна «Запис» на годину (без кроку вибору послуги)
const FALLBACK_SERVICES = [
  { id:'sv-default', name:'Запис', type:'private', duration:60, price:0, colorId:'blue' },
]

// Кольори послуг (colorId з «Послуг» адмінки)
const SERVICE_COLORS = {
  green:'#7ed957', yellow:'#f7c948', blue:'#5b9bff', purple:'#c084fc', red:'#ff5a3c',
  teal:'#2dd4bf', pink:'#f472b6', orange:'#fb923c', indigo:'#818cf8', lime:'#a3e635',
}

// Прибираємо дублювання тривалості з назви на плитці ("Стандарт 1 год" → "Стандарт") —
// тривалість вже показана окремим підписом нижче.
function stripDurationSuffix(name) {
  return (name || '').replace(/\s+\d+(?:[.,]\d+)?\s*год\S*\.?\s*$/iu, '').trim() || name
}

function timeToMin(t) {
  const [h, m] = (t || '0:0').split(':').map(Number)
  return h * 60 + m
}
const formatDurShort = durText // «1 година 30 хвилин»; у вузьких плитках — durClock «1:30»

// Діалоги виносимо в body: предок .fade-up лишає transform, і position:fixed рахувався б від нього, а не від екрана
const Portal = ({ children }) => createPortal(children, document.body)

export default function BookTab({ user, profile, bookingsData, notifParams, onOpenBookings, guestAuth, onGuestDone }) {
  const { showToast, ToastEl } = useToast()
  // Підписка на календар уже ввімкнена → після запису не пропонуємо додати подію вручну (було б двічі)
  const [calSynced, setCalSynced] = useState(false)
  useEffect(() => { if (user?.uid) getCalToken(user.uid).then(t => setCalSynced(!!t)).catch(() => {}) }, [user?.uid])
  const isPrivateStudent = profile?.studentType === 'private'
  // Індивідуальний клієнт бачить календар і слоти за налаштуваннями «Індивідуальний», «Стандарт» — за своїми
  const canPrivate = isPrivateStudent
  const isVipStudent = profile?.isVip === true
  // Знижка клієнта — фіксована сума ₴ за годину (так її задає майстер в картці клієнта і так
  // рахує адмінка та ID4-клієнт), а НЕ відсотки. customPrice — індивідуальна ціна ₴/год,
  // що повністю замінює тарифну (знижка тоді не діє).
  const discountAmt = Number(profile?.discount) || 0
  const customPriceAmt = profile?.customPrice > 0 ? Number(profile.customPrice) : null
  const applyDiscount = (price, hours = 1) => discountAmt > 0 ? Math.max(0, Math.round(price - discountAmt * hours)) : price
  const [selectedServiceRaw, setSelectedService] = useState(null)
  const [servicesRaw, setServices] = useState([])   // усі активні послуги салону
  // Власні графік і ціни обраного майстра салону (master_settings): поверх налаштувань і послуг салону
  const [masterMs, setMasterMs] = useState(null)
  const msUnsub = useRef(null)
  useEffect(() => () => { msUnsub.current?.() }, [])
  const services = useMemo(() => mergeMasterServices(servicesRaw, masterMs).filter(s => s.active !== false), [servicesRaw, masterMs])
  const selectedService = useMemo(() => (selectedServiceRaw ? services.find(s => s.id === selectedServiceRaw.id) || null : null), [selectedServiceRaw, services])
  useEffect(() => {
    if (selectedServiceRaw && !selectedService && services.length) setSelectedService(services[0]) // послугу вимкнено в цього майстра
  }, [selectedServiceRaw, selectedService, services])
  const [addonIds, setAddonIds] = useState([])    // обрані допуслуги вибраної послуги
  // Анкета клієнта: форму задає майстер; клієнт відповідає один раз перед записом
  const [groupSeats, setGroupSeats] = useState({})   // групові місця обраного дня: { HHMM: { serviceId, capacity, count } }
  const [packages, setPackages] = useState([])     // пакети клієнта (абонементи)
  const [usePackage, setUsePackage] = useState(true) // списати запис із пакета
  const [intakeSaved, setIntakeSaved] = useState(undefined) // undefined — ще вантажиться, null — не заповнював
  const [intakeOpen, setIntakeOpen] = useState(false)
  const [intakeAnswers, setIntakeAnswers] = useState({})
  const [intakeBusy, setIntakeBusy] = useState(false)
  const [today, setToday] = useState(() => { const d = salonNow(); d.setHours(0,0,0,0); return d })
  const [viewMonth, setViewMonth] = useState(() => {
    if (notifParams?.date) {
      const d = new Date(notifParams.date + 'T12:00:00')
      return new Date(d.getFullYear(), d.getMonth(), 1)
    }
    return new Date(today.getFullYear(), today.getMonth(), 1)
  })
  const [selectedDate, setSelectedDate] = useState(() => {
    if (notifParams?.date) return new Date(notifParams.date + 'T12:00:00')
    return null
  })
  const [slots, setSlots] = useState({})
  // Слот за хвилиною від початку дня (для надбавок діапазону — rangeSurcharge)
  const slotAt = (m) => slots[`slot${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`]
  const [queueMap, setQueueMap] = useState({}) // time → count
  const [selectedTime, setSelectedTime] = useState(notifParams?.time || null)
  // Другий обраний годинний слот: два сусідні вільні години об'єднуються в один запис на 2 години
  const [selectedTime2, setSelectedTime2] = useState(null)
  const [showTaken, setShowTaken] = useState(false) // розгорнути зайняті слоти (для черги)
  const [loading, setLoading] = useState(() => !!notifParams?.date)
  const initialDateSet = useRef(true)
  useEffect(() => {
    if (initialDateSet.current) { initialDateSet.current = false; return }
    setSelectedTime(null)
    setSelectedTime2(null)
  }, [selectedDate])
  const [adminSettingsRaw, setAdminSettings] = useState({ lunchEnabled: true, lunchStart: 12, lunchEnd: 13 })
  const adminSettings = useMemo(() => mergeMasterSchedule(adminSettingsRaw, masterMs), [adminSettingsRaw, masterMs])
  // Застосунок відкритий через північ — «сьогодні» в календарі має зсунутись
  useEffect(() => {
    const check = () => setToday(t => { const d = salonNow(); d.setHours(0,0,0,0); return +d === +t ? t : d })
    check() // пояс салону приходить разом із налаштуваннями
    const id = setInterval(check, 30000)
    document.addEventListener('visibilitychange', check)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', check) }
  }, [adminSettings])
  const [monthAvail, setMonthAvail] = useState({})
  const timeSectionRef = useRef(null)
  const ctaSectionRef = useRef(null)

  // Dialog state
  const [dialogSlot, setDialogSlot] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [successData, setSuccessData] = useState(null) // {type:'booking'|'queue', date, time, service, duration}
  const [studentNote, setStudentNote] = useState("")
  useUpdateHold(!!selectedTime || !!dialogSlot || submitting || intakeOpen) // обрано час — оновлення почекає

  // Інша послуга — інша тривалість: обраний час може її не вміщати, тож обираємо знову (крім першого завантаження — час із посилання)
  const prevSvcId = useRef(null)
  useEffect(() => {
    setSelectedTime2(null)
    const id = selectedService?.id || null
    if (prevSvcId.current && id && prevSvcId.current !== id) setSelectedTime(null)
    if (id) prevSvcId.current = id
  }, [selectedService?.id])
  useEffect(() => {
    if (!user?.uid) return
    getMyPackages(user.uid).then(v => setPackages(normPackages(v))).catch(() => {})
  }, [user?.uid, successData])
  useEffect(() => {
    if (!user?.uid) return
    getMyIntake(user.uid).then(v => setIntakeSaved(v || null)).catch(() => setIntakeSaved(null))
  }, [user?.uid])
  useEffect(() => { setAddonIds([]) }, [selectedService?.id])

  // Салон: майстри простору (публічний список). Їх >1 → клієнт спершу обирає майстра; слоти, запис і скасування йдуть у календар цього майстра.
  const [masters, setMasters] = useState([])
  const [pickedMaster, setPickedMaster] = useState(null)
  useEffect(() => subscribeMasters(setMasters), [])
  const salonMode = masters.length > 1
  const ownerId = getCurrentIid()
  const masterBooking = pickedMaster && pickedMaster !== ownerId ? pickedMaster : undefined // для власника поле не пишемо
  const seatKey = (time) => seatNodeKey(time, masterBooking) // група — окрема в кожного майстра
  const pickMaster = (id) => {
    msUnsub.current?.(); setMasterMs(null)
    msUnsub.current = id === getCurrentIid() ? null : subscribeMasterSettings(id, setMasterMs)
    setClientMaster(id)           // спершу корінь слотів — потім стан, щоб підписки одразу читали календар цього майстра
    try { localStorage.setItem(`dp_master_${ownerId}`, id) } catch { /* ignore */ }
    setSelectedTime(null); setSelectedTime2(null); setSlots({}); setMonthAvail({})
    setPickedMaster(id)
  }
  useEffect(() => {
    if (!salonMode || pickedMaster) return
    let saved = notifParams?.master || null // пуш про звільнений слот веде у календар того майстра
    if (!saved || !masters.some(m => m.id === saved)) { try { saved = localStorage.getItem(`dp_master_${ownerId}`) } catch { /* ignore */ } }
    if (saved && masters.some(m => m.id === saved)) {
      pickMaster(saved)
      if (saved === notifParams?.master && notifParams?.time) setSelectedTime(notifParams.time) // час із посилання — у календарі саме цього майстра
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [salonMode, masters])
  const needMaster = salonMode && !pickedMaster
  // Портфоліо майстрів: читаємо раз, коли клієнт обирає майстра (не на кожен рендер і не до вибору)
  const [works, setWorks] = useState({})
  const [viewer, setViewer] = useState(null) // { photos, index, title }
  const mastersKey = masters.map(m => m.id).join(',')
  useEffect(() => {
    if (!needMaster || !mastersKey) return
    let alive = true
    Promise.all(masters.map(m => getMasterWorks(m.id).then(w => [m.id, w])))
      .then(r => { if (alive) setWorks(Object.fromEntries(r)) })
    return () => { alive = false }
  }, [needMaster, mastersKey]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    getAdminSettings().then(s => setAdminSettings(s)).catch(() => {})
    getAdminServices().then(list => {
      const final = list.length > 0 ? list : FALLBACK_SERVICES
      setServices(final)
      const defaultSvc = final.find(s => canPrivate ? s.type === 'private' : s.type === 'school') || final[0]
      setSelectedService(defaultSvc)
    }).catch(() => {
      setServices(FALLBACK_SERVICES)
      const defaultSvc = FALLBACK_SERVICES.find(s => canPrivate ? s.type === 'private' : s.type === 'school') || FALLBACK_SERVICES[0]
      setSelectedService(defaultSvc)
    })
  }, [])

  // Базова тривалість — з послуги. Якщо послуга годинна, клієнт може обрати два сусідні
  // годинні слоти поспіль — тоді запис триває 2 години (як в ID4).
  const baseDurationHours = selectedService ? selectedService.duration / 60 : 1
  // Тривалість слота задає адмін (durMin — розтягнутий слот, напр. "2 год"); без durMin — з послуги.
  const slotDurOf = (slot) => (slot && slot.durMin ? slot.durMin / 60 : baseDurationHours)
  const selectedSlotDur = slotDurOf(selectedTime ? slots[`slot${selectedTime.replace(':', '')}`] : null)
  // Тривалість самої послуги (або двох слотів поспіль) — за нею рахується тариф
  const baseHours = selectedTime2 ? 2 : selectedSlotDur
  // Допуслуги вибраної послуги: ціна додається до запису, хвилини — до тривалості; перерва — після запису
  const isGroup = isGroupService(selectedService)
  // Групові послуги без допуслуг (час групи однаковий для всіх)
  const svcAddons = useMemo(() => (isGroupService(selectedService) ? [] : normAddons(selectedService?.addons)), [selectedService])
  const showSvcStep = (services.length > 1 || svcAddons.length > 0) && !!selectedService
  const chosenAddons = useMemo(() => pickAddons(selectedService, addonIds), [selectedService, addonIds])
  const addonTot = addonsTotals(chosenAddons)
  const addonHours = addonTot.minutes / 60
  const bufferMin = bufferOf(selectedService)
  // Пакет, з якого можна списати запис на цю послугу в обрану дату (найближчий за терміном)
  const pkgAvail = selectedService ? pickPackage(packages, selectedService.id, selectedDate ? formatDateYMD(selectedDate) : undefined, getTz()) : null
  const pkgOn = !!pkgAvail && usePackage
  // Тривалість запису = послуга + допуслуги (округлено, щоб 65 хв не давали 1.0833333…)
  const durationHours = Math.round((baseHours + addonHours) * 10000) / 10000
  // Базова ціна запису заданої тривалості (індивідуальна ціна або тариф послуги), без надбавки/знижки
  const lessonBase = (hours, custom = customPriceAmt) => custom != null
    ? Math.round(custom * hours)
    : Math.round(servicePriceOn(selectedService, formatDateYMD(selectedDate)) * (hours / baseDurationHours))
  const lessonPrice = (hours, surcharge = 0, custom = customPriceAmt, disc = discountAmt) => custom != null
    ? lessonBase(hours, custom) + surcharge
    : disc > 0 ? Math.max(0, Math.round(lessonBase(hours, custom) + surcharge - disc * hours)) : lessonBase(hours, custom) + surcharge

  function getLunchForDate(date) {
    return lunchForDate(adminSettings, date)
  }

  function isBlockedByLunch(slotTime, durHours) {
    const { lunchEnabled, lunchStart, lunchEnd } = getLunchForDate(selectedDate)
    if (!lunchEnabled) return false
    const [h, m] = slotTime.split(':').map(Number)
    const startMin = h * 60 + m
    const endMin = startMin + durHours * 60
    return startMin < lunchEnd * 60 && endMin > lunchStart * 60
  }

  function overlapsMyBooking(dateStr, slotTime, durHours) {
    const [nh, nm] = slotTime.split(':').map(Number)
    const newStart = nh * 60 + nm
    const newEnd = newStart + durHours * 60
    return bookingsData.upcoming.some(b => {
      if (b.date !== dateStr || b.status === 'cancelled') return false
      const [bh, bm] = (b.time || '0:0').split(':').map(Number)
      const bStart = bh * 60 + bm
      const bEnd = bStart + (b.durationHours || 1) * 60
      return newStart < bEnd && newEnd > bStart
    })
  }

  function wouldOverlapTaken(slotTime, durHours) {
    const [h, m] = slotTime.split(':').map(Number)
    const startMin = h * 60 + m
    const endMin = startMin + durHours * 60
    // Перевіряємо що всі годинні кроки всередині бронювання мають вільні слоти.
    // Якщо потрібний слот відсутній (кінець дня) — блокуємо.
    for (let i = 60; i < durHours * 60; i += 60) {
      const nextMin = startMin + i
      const nextKey = `slot${String(Math.floor(nextMin/60)).padStart(2,'0')}${String(nextMin%60).padStart(2,'0')}`
      if (!slots[nextKey]) return true
      if (slots[nextKey].available === false) return true
    }
    return Object.values(slots).some(s => {
      const [sh, sm] = (s.time || '').split(':').map(Number)
      const sMin = sh * 60 + sm
      if (sMin <= startMin || sMin >= endMin) return false
      const offsetMin = sMin - startMin
      // Слоти на рівній годинній межі — обов'язкові для багатогодинного запису,
      // блокують тільки якщо вони вже зайняті.
      if (offsetMin % 60 === 0) return s.available === false
      // Нестандартне зміщення (+30хв) — конфлікт лише якщо слот зайнятий (як в ID4).
      return s.available === false
    })
  }

  // Чи вміщається запис (послуга + допуслуги) і перерва після нього в слот, що починається о slot.time.
  // Основну частину перевіряють існуючі правила (wouldOverlapTaken); тут — продовження допуслугами та перерва:
  // слоти після запису не мають бути зайняті (закритий майстром час для перерви не заважає).
  function fitsAt(slot, addMin, baseOverride = null) {
    const startMin = timeToMin(slot.time)
    const baseHrs = baseOverride ?? slotDurOf(slot)
    const needHrs = baseHrs + addMin / 60
    const isCustom = baseOverride == null && !!slot.durMin && slot.durMin !== 60
    // Розтягнутий слот — цілісний блок: перевіряємо лише продовження за його межі
    const overlap = isCustom
      ? (addMin > 0 && rangeTaken(slots, startMin + baseHrs * 60, startMin + needHrs * 60))
      : wouldOverlapTaken(slot.time, needHrs)
    if (overlap) return false
    const end = startMin + needHrs * 60
    return !(bufferMin > 0 && rangeTaken(slots, end, end + bufferMin, { ignoreClosed: true }))
  }

  const toggleAddon = (id) => {
    const nextIds = addonIds.includes(id) ? addonIds.filter(x => x !== id) : [...addonIds, id]
    const nextMin = addonsTotals(pickAddons(selectedService, nextIds)).minutes
    // Уже обраний час може більше не вміщати запис із новою допуслугою — тоді знімаємо вибір
    if (selectedTime) {
      const first = selectedTime2 && timeToMin(selectedTime2) < timeToMin(selectedTime) ? selectedTime2 : selectedTime
      const slot = slots[`slot${first.replace(':', '')}`]
      const baseOverride = selectedTime2 ? 2 : null
      const needHrs = (baseOverride ?? slotDurOf(slot)) + nextMin / 60
      if (!slot || !fitsAt(slot, nextMin, baseOverride) || isBlockedByLunch(first, needHrs)) {
        setSelectedTime(null)
        setSelectedTime2(null)
        showToast('Для цієї допуслуги не вистачає вільного часу — оберіть час ще раз')
      }
    }
    setAddonIds(nextIds)
  }

  // Авто-скрол до секції часу після вибору дати
  useEffect(() => {
    if (!selectedDate || !timeSectionRef.current) return
    setTimeout(() => {
      timeSectionRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' })
    }, 100)
  }, [selectedDate])

  // Авто-скрол вікна в самий низ після вибору часу
  useEffect(() => {
    if (!selectedTime) return
    setTimeout(() => {
      const container = document.querySelector('.cab-content')
      if (container) container.scrollTop = container.scrollHeight
    }, 100)
  }, [selectedTime])

  // Реальний-тайм підписка на слоти (щоб резервування оновлювалось одразу)
  useEffect(() => {
    if (!selectedDate) { setSlots({}); return }
    setLoading(true)
    const unsub = subscribeSlotsForDate(formatDateYMD(selectedDate), data => {
      setSlots(data || {})
      setLoading(false)
    })
    return unsub
  }, [selectedDate, pickedMaster])

  // Місця в групах обраного дня (для групових послуг)
  useEffect(() => {
    if (!selectedDate) { setGroupSeats({}); return }
    return subscribeGroupSeats(formatDateYMD(selectedDate), setGroupSeats)
  }, [selectedDate])

  // Черга — своя на кожен день і в кожного майстра: позначки попереднього дня не лишаємо
  useEffect(() => { setQueueMap({}) }, [selectedDate, pickedMaster])
  // Підписка на чергу для всіх зайнятих слотів
  useEffect(() => {
    if (!selectedDate) return
    const dateKey = formatDateYMD(selectedDate)
    const unsubs = []
    Object.values(slots).forEach(slot => {
      if (slot.available === false) {
        const unsub = subscribeQueueInfo(dateKey, slot.time, user?.uid, info => {
          setQueueMap(prev => ({ ...prev, [slot.time]: info }))
        })
        unsubs.push(unsub)
      }
    })
    return () => unsubs.forEach(u => u())
  }, [slots, selectedDate, user?.uid])

  // Сигналізуємо адміну що клієнт дивиться на цей слот
  useEffect(() => {
    if (!selectedDate || !selectedTime || !user?.uid) return
    const dateStr = formatDateYMD(selectedDate)
    const m = getClientMaster() // при зміні майстра знімаємо позначку в попереднього, а не в нового
    setViewingSlot(dateStr, selectedTime, user.uid, m).catch(() => {})
    return () => { clearViewingSlot(dateStr, selectedTime, user.uid, m).catch(() => {}) }
  }, [selectedDate, selectedTime, user?.uid])

  const [monthLoaded, setMonthLoaded] = useState(false) // місяць прочитано (порожній місяць — теж прочитаний)
  useEffect(() => {
    setMonthAvail({}); setMonthLoaded(false)
    const unsub = subscribeMonthAvailability(
      viewMonth.getFullYear(),
      viewMonth.getMonth(),
      avail => { setMonthAvail(avail); setMonthLoaded(true) },
      { vip: isVipStudent, priv: isPrivateStudent }
    )
    return unsub
  }, [viewMonth, pickedMaster, isVipStudent, isPrivateStudent])

  const days = useMemo(() => getMonthGrid(viewMonth.getFullYear(), viewMonth.getMonth()), [viewMonth])

  // «Пауза між записами клієнта» (Налаштування → Обмеження); майстер може зняти її для окремого клієнта
  const pauseBlocks = (dateStr) => {
    const days = profile?.noIntervalLimit ? 0 : adminSettings.minBookingIntervalDays
    const near = tooCloseBooking(bookingsData?.bookings, dateStr, days)
    if (near) showToast(`Між записами має бути щонайменше ${daysText(days)}. Ви вже записані на ${near.date.slice(8)}.${near.date.slice(5, 7)}.`)
    return !!near
  }

  const handleSlotClick = (slot) => {
    // Особиста подія майстра: у чергу на неї ставати не можна
    if (slot.personal) return
    if (slot.lunchBlocked || slot.overlapBlocked || (slot.cutoffBlocked && slot.available !== false)) return
    if (slot.offeredTo?.[user?.uid]) {
      // Слот зарезервований для мене → одразу до бронювання
      setSelectedTime(slot.time)
      setSelectedTime2(null)
      return
    }
    if (slot.available === false && isGroup) {
      // Черги на групові послуги немає: місце в групі звільняється окремо від часу
      showToast(groupSeats[seatKey(slot.time)] ? 'Група заповнена — оберіть інший час' : 'Цей час зайнято — оберіть інший')
      return
    }
    if (slot.available === false && !user) {
      showToast('Щоб стати в чергу, увійдіть у кабінет')
      return
    }
    if (slot.available === false) {
      // Зайнятий або зарезервований для іншого
      // якщо слот запропонований комусь — і не мені — дозволяємо стати в чергу
      const q = queueMap[slot.time]
      if (q?.mine) return
      setDialogSlot({ ...slot, queueCount: q?.count || 0 })
      return
    }
    if (pauseBlocks(formatDateYMD(selectedDate))) return
    // Повторний тап на вже обраний слот — знімає його з вибору.
    if (slot.time === selectedTime) {
      if (selectedTime2) { setSelectedTime(selectedTime2); setSelectedTime2(null) }
      else setSelectedTime(null)
      return
    }
    if (slot.time === selectedTime2) {
      setSelectedTime2(null)
      return
    }
    // Тап на сусідній вільний годинний слот, коли вже обрано один — об'єднуємо в один
    // запис на 2 години замість заміни вибору (лише для годинної послуги).
    if (!isGroup && slot.slotDurHours === 1 && selectedTime && !selectedTime2 && !slot.vipOnly
        && Math.abs(timeToMin(slot.time) - timeToMin(selectedTime)) === 60) {
      const first = slots[`slot${selectedTime.replace(':', '')}`]
      if (first && first.available !== false && !first.vipOnly && !first.offeredTo?.[user?.uid] && slotDurOf(first) === 1) {
        const earlier = timeToMin(slot.time) < timeToMin(selectedTime) ? slot : first
        if (!fitsAt(earlier, addonTot.minutes, 2)) {
          showToast('Для двох слотів поспіль не вистачає вільного часу (допуслуги або перерва)')
          return
        }
        setSelectedTime2(slot.time)
        return
      }
    }
    setSelectedTime(slot.time)
    setSelectedTime2(null)
  }

  const intakeForm = normIntake(adminSettings.intake)

  const submitIntake = async () => {
    const miss = missingRequired(intakeForm, intakeAnswers)
    if (miss.length) { showToast(`Заповніть: ${miss[0].label}`); return }
    setIntakeBusy(true)
    try {
      const items = buildItems(intakeForm, intakeAnswers)
      await saveMyIntake(user.uid, items)
      setIntakeSaved({ at: Date.now(), items })
      setIntakeOpen(false)
      handleBook(true) // анкету збережено — продовжуємо запис
    } catch (e) {
      showToast('Не вдалося зберегти анкету: ' + e.message)
    } finally {
      setIntakeBusy(false)
    }
  }

  // Гість після запису — у кабінет («Мої записи»)
  const closeSuccess = () => { setSuccessData(null); if (!user && onGuestDone) onGuestDone() }

  const handleBook = async (intakeDone = false, who = null) => {
    if (!selectedDate || !selectedTime || !selectedService) return
    // Гість (без входу): спершу підтвердження номера (Telegram або вручну) — далі звичайний запис
    if (!user && !who) {
      if (!guestAuth) return
      const r = await guestAuth().catch(() => null)
      if (r?.user) handleBook(true, r)
      return
    }
    const me = who?.user || user
    const meProfile = who?.profile || profile || {}
    // Анкета: до першого запису (або коли майстер додав нове обов'язкове питання)
    if (!intakeDone && intakeForm.enabled && intakeSaved !== undefined && intakeNeeded(intakeForm, intakeSaved)) {
      setIntakeAnswers(answersOf(intakeSaved))
      setIntakeOpen(true)
      return
    }
    const startTime = selectedTime2 && timeToMin(selectedTime2) < timeToMin(selectedTime) ? selectedTime2 : selectedTime
    // Ціна — за умовами того, хто записується: гість міг щойно підтвердити номер свого акаунта зі знижкою
    const myDiscount = Number(meProfile.discount) || 0
    const myCustom = meProfile.customPrice > 0 ? Number(meProfile.customPrice) : null
    const slotDt = new Date(selectedDate)
    const [slotH, slotM] = startTime.split(':').map(Number)
    slotDt.setHours(slotH, slotM, 0, 0)
    if (slotDt <= salonNow()) {
      showToast('Не можна записатись на минулий час')
      return
    }
    const dateStr = formatDateYMD(selectedDate)
    if (pauseBlocks(dateStr)) return
    if (overlapsMyBooking(dateStr, startTime, durationHours)) {
      showToast('Ви вже записані на цей час')
      return
    }
    // Час міг зникнути, поки його обирали (майстер закрив, хтось записався), або прийти з посилання: звіряємо з тим, що зараз пропонуємо
    const startNode = slots[`slot${startTime.replace(':', '')}`]
    const shown = slotsList.find(s => s.time === startTime)
    const stillOk = !!startNode?.offeredTo?.[me.uid] || (!!shown && shown.available !== false && !shown.vipBlocked
      && (!selectedTime2 || (fitsAt(startNode, addonTot.minutes, 2) && !isBlockedByLunch(startTime, durationHours))))
    if (!stillOk) {
      setSelectedTime(null); setSelectedTime2(null)
      showToast('Цей час уже недоступний. Оберіть інший.')
      return
    }
    setSubmitting(true)
    let claimedDur = 0 // зайняли час — якщо запис не створиться, звільняємо
    const claimMaster = getClientMaster()
    try {
      const dateStr = formatDateYMD(selectedDate)
      const [bh, bm] = startTime.split(':').map(Number)
      const bookStartMin = bh * 60 + bm
      let surcharge = 0
      for (let i = 0; i < Math.ceil(durationHours); i++) {
        const slotMin = bookStartMin + i * 60
        const key = `slot${String(Math.floor(slotMin/60)).padStart(2,'0')}${String(slotMin%60).padStart(2,'0')}`
        surcharge += slots[key]?.surcharge || 0
        // Фінальна перевірка: заборонити якщо будь-який покритий слот є VIP (для звичайних клієнтів)
        if (i > 0 && !isVipStudent && slots[key]?.vipOnly) {
          showToast('Неможливо записатись: наступна година є VIP-слотом')
          setSubmitting(false)
          return
        }
      }
      // Фіксована ціна слота (адмін) повністю замінює тарифну (не для злитих двох слотів)
      const fixedPrice = !selectedTime2 ? (slots[`slot${startTime.replace(':', '')}`]?.fixedPrice ?? null) : null
      // Допуслуги не входять у тариф за годину й знижку — додаються окремо
      // Запис за пакетом: послуга (з надбавкою) оплачена пакетом, платяться лише допуслуги
      const totalPrice = (pkgOn ? 0 : (fixedPrice != null
        ? fixedPrice
        : lessonPrice(baseHours, surcharge, myCustom, myDiscount))) + addonTot.price
      const currentSlot = slots[`slot${startTime.replace(':', '')}`]
      const isOfferedToMe = !!currentSlot?.offeredTo?.[me?.uid]
      // Атомарно займаємо весь діапазон
      // Групова послуга: приєднуємось до наявної групи (слоти вже зайняті) або створюємо нову
      const joiningGroup = isGroup && canJoinGroup(groupSeats[seatKey(startTime)], selectedService.id)
      if (joiningGroup) {
        // слоти групи вже зайняті — потрібне лише місце (займається нижче)
      } else {
        // Пропозицію з черги можуть мати кілька клієнтів (режим «Розсилка», прострочені запрошення) — теж займаємо атомарно
        const claimed = await claimSlot(dateStr, startTime, durationHours, adminSettings.interval || 30, bufferMin, claimMaster)
        if (claimed) claimedDur = durationHours
        if (!claimed) {
          showToast('Цей слот щойно зайняли. Оберіть інший час.')
          setSubmitting(false)
          return
        }
      }
      let bookingId
      if (isGroup) {
        bookingId = newBookingId(me.uid)
        const seated = await joinGroupSeat(dateStr, startTime, selectedService.id, capacityOf(selectedService), bookingId, me.uid, claimMaster)
        if (!seated) {
          if (claimedDur) releaseClaim(dateStr, startTime, claimedDur, bufferMin, claimMaster).catch(() => {})
          showToast('Не вдалося зайняти місце в групі — можливо, місця вже закінчились. Оберіть інший час.')
          setSubmitting(false)
          return
        }
      }
      await createBooking(me.uid, {
        id: bookingId,
        groupKey: isGroup ? groupKeyOf(dateStr, startTime) : undefined,
        groupCap: isGroup ? capacityOf(selectedService) : undefined,
        date: dateStr,
        time: startTime,
        serviceType: selectedService.type,
        serviceId: selectedService.id,
        serviceName: selectedService.name,
        masterId: masterBooking,
        price: totalPrice || undefined,
        surcharge: (pkgOn || fixedPrice != null) ? undefined : (surcharge || undefined),
        discountAmt: (pkgOn || fixedPrice != null || myCustom != null) ? undefined : (myDiscount || undefined),
        durationHours,
        packageId: pkgOn ? pkgAvail.id : undefined,
        packageName: pkgOn ? pkgAvail.name : undefined,
        addons: chosenAddons.length ? addonsSnapshot(chosenAddons) : undefined,
        addonsPrice: chosenAddons.length ? addonTot.price : undefined,
        bufferMin: bufferMin || undefined,
        studentName: meProfile.name,
        phone: meProfile.phone || me.phoneNumber,
        studentNote: studentNote.trim() || undefined,
      })
      claimedDur = 0
      setStudentNote("")
      if (isOfferedToMe) {
        await claimReservedSlot(dateStr, startTime, me.uid, claimMaster).catch(() => {}) // запис уже є
      }
      setSelectedTime(null)
      setSelectedTime2(null)
      setSuccessData({ type: 'booking', masterName: salonMode ? masters.find(m => m.id === pickedMaster)?.name : undefined, date: formatDateYMD(selectedDate), time: startTime, service: selectedService, surcharge: fixedPrice != null ? 0 : surcharge, discount: fixedPrice != null || myCustom != null ? 0 : myDiscount * baseHours, durationHours, price: totalPrice, addons: chosenAddons, addonsPrice: addonTot.price, packageName: pkgOn ? pkgAvail.name : null, pending: !!adminSettings.pendingEnabled || !!me.isAnonymous,
        prepay: (prepayOn(adminSettings) && !pkgOn && !isGroup && prepayAmount(totalPrice)) ? { amount: prepayAmount(totalPrice), due: payDueAt(Date.now(), salonMs(dateStr, startTime)), link: adminSettings.prepayLink } : null })
    } catch (e) {
      if (claimedDur) releaseClaim(formatDateYMD(selectedDate), startTime, claimedDur, bufferMin, claimMaster).catch(() => {})
      showToast('Помилка: ' + e.message)
    } finally {
      setSubmitting(false)
    }
  }

  // Ціна запису з черги: як і звичайного, але без допуслуг (їх у черзі не обирають)
  const queuePrice = dialogSlot && typeof dialogSlot.totalPrice === 'number' ? Math.max(0, dialogSlot.totalPrice - (addonTot?.price || 0)) : undefined

  const handleJoinQueue = async () => {
    if (!dialogSlot || !selectedDate || !selectedService || !user) return
    const slotDt = new Date(selectedDate)
    const [slotH, slotM] = (dialogSlot.time || '0:0').split(':').map(Number)
    slotDt.setHours(slotH, slotM, 0, 0)
    if (slotDt <= salonNow()) {
      setDialogSlot(null)
      showToast('Не можна стати в чергу на минулий час')
      return
    }
    const dateStr = formatDateYMD(selectedDate)
    const queueDur = dialogSlot.slotDurHours || baseDurationHours
    if (overlapsMyBooking(dateStr, dialogSlot.time, queueDur)) {
      setDialogSlot(null)
      showToast('Ви вже записані на цей час')
      return
    }
    setSubmitting(true)
    try {
      await joinQueue(user.uid, dateStr, dialogSlot.time, selectedService.type, queueDur, profile?.name || '', profile?.phone || user?.phoneNumber || '', {
        serviceId: selectedService.id,
        serviceName: selectedService.name,
        price: queuePrice,
        bufferMin,
      })
      setDialogSlot(null)
      setSuccessData({ type: 'queue', masterName: salonMode ? masters.find(m => m.id === pickedMaster)?.name : undefined, date: formatDateYMD(selectedDate), time: dialogSlot.time, service: selectedService, durationHours: queueDur, price: queuePrice, surcharge: 0, discount: 0 })
    } catch (e) {
      showToast('Помилка: ' + e.message)
    } finally {
      setSubmitting(false)
    }
  }

  // Напрям останньої зміни місяця — для пружинної анімації гортання календаря.
  const [calSlideDir, setCalSlideDir] = useState(0) // 1 = вперед (в наступний), -1 = назад
  const prevMonth = () => { setCalSlideDir(-1); setViewMonth(m => new Date(m.getFullYear(), m.getMonth() - 1, 1)) }
  const nextMonth = () => { setCalSlideDir(1); setViewMonth(m => new Date(m.getFullYear(), m.getMonth() + 1, 1)) }

  // Свайп вліво/вправо по календарю — зміна місяця. Зупиняємо спливання (stopPropagation),
  // інакше цей же свайп ловить обробник перемикання вкладок у Cabinet.jsx (на батьківському
  // .cab-content) і замість зміни місяця перемикає всю сторінку на іншу вкладку.
  const calTouchRef = useRef(null)
  const handleCalTouchStart = (e) => {
    const t = e.touches[0]
    calTouchRef.current = { x: t.clientX, y: t.clientY }
  }
  const handleCalTouchEnd = (e) => {
    const start = calTouchRef.current
    calTouchRef.current = null
    if (!start) return
    const t = e.changedTouches[0]
    const dx = t.clientX - start.x
    const dy = t.clientY - start.y
    if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return
    e.stopPropagation()
    if (dx < 0) nextMonth()
    else prevMonth()
  }

  const slotsList = useMemo(() => {
    const isVip = profile?.isVip === true
    const dateStr = selectedDate ? formatDateYMD(selectedDate) : ''

    // День без робочого графіка (закритий явно або вимкнений у тижневому шаблоні, напр. неділя):
    // слоти, які адмін ВІДКРИВ ВРУЧНУ, клієнт бачить — джерело істини сам timeslots/{date}.
    // Для такого дня не застосовуємо обід із шаблону (його немає). closedDay — явний override
    // "closed": там показуємо лише вільні слоти (мітки зайнятості зі старих записів не потрібні).
    let offDay = false
    let closedDay = false
    if (selectedDate) {
      const ov = (adminSettings.dateOverrides || []).find(o => o.date === dateStr)
      if (ov?.type === 'closed') { offDay = true; closedDay = true }
      if (!ov) {
        const dow = (selectedDate.getDay() + 6) % 7  // Mon=0..Sun=6
        const ws = (adminSettings.weekSchedule || [])[dow]
        if (ws && ws.enabled === false) {
          if (Object.keys(slots).length === 0) return []
          offDay = true
        }
      }
    }


    // «Липкий час» — вільні слоти лише впритул до зайнятих (utils/bookingLimits.js; той самий відбір — і при перенесенні)
    const stickyOk = stickyChecker(adminSettings, slots, selectedDate)

    return Object.values(slots)
      .filter(slot => !!(slot.time))
      .filter(slot => !closedDay || (slot.available !== false && !slot.adminBlocked))
      .filter(slot => !slot.vipOnly || isVipStudent)
      .filter(slot => !slot.privateOnly || isPrivateStudent)
      .sort((a, b) => (a.time || '').localeCompare(b.time || ''))
      .map(slot => {
        let vipBlocked = false
        if (slot.vipOnly && !isVip) {
          if (selectedDate) {
            const [h, m] = (slot.time || '0:0').split(':').map(Number)
            const slotDt = new Date(selectedDate)
            slotDt.setHours(h, m, 0, 0)
            vipBlocked = +salonNow() + 48 * 60 * 60 * 1000 < slotDt.getTime()
          } else {
            vipBlocked = true
          }
        }
        const [th, tm] = (slot.time || '0:0').split(':').map(Number)
        const slotStartMin = th * 60 + tm
        // Групова послуга: слот уже зайнятий групою цієї послуги, але в ній є вільні місця — можна приєднатись
        const seatNode = isGroup ? groupSeats[seatKey(slot.time)] : null
        const joinGroup = !!seatNode && canJoinGroup(seatNode, selectedService?.id)
        // Тривалість цього слота (адмін міг розтягнути його) — вона ж і тривалість послуги в записі
        const slotDurHours = slotDurOf(slot)
        // Тривалість запису з допуслугами — за нею перевіряємо обід, перетини й вартість
        const needHours = slotDurHours + addonHours
        const totalSurcharge = pkgOn ? 0 : rangeSurcharge(slotAt, slotStartMin, Math.round(needHours * 60))
        const [th2, tm2] = (slot.time || '0:0').split(':').map(Number)
        const slotMin = th2 * 60 + tm2
        const isExactlyMine = bookingsData.upcoming.some(b => {
          if (b.date !== dateStr || b.status === 'cancelled') return false
          const [bh, bm] = (b.time || '0:0').split(':').map(Number)
          return slotMin === bh * 60 + bm
        })
        const isPartOfMyBooking = bookingsData.upcoming.some(b => {
          if (b.date !== dateStr || b.status === 'cancelled') return false
          const [bh, bm] = (b.time || '0:0').split(':').map(Number)
          const bStart = bh * 60 + bm
          const bEnd = bStart + (b.durationHours || 1) * 60
          return slotMin >= bStart && slotMin < bEnd
        })
        const isSticky = slot.available === false || stickyOk(slotStartMin, slotDurHours * 60)
        return {
          ...slot,
          ...(joinGroup ? { available: true, joinGroup: true, groupLeft: seatsLeft(seatNode) } : {}),
          slotDurHours,
          needHours,
          isSticky,
          // lunchOverride — адмін вручну відкрив цей слот під час обіду: не ховаємо
          lunchBlocked:   !slot.lunchOverride && !offDay && isBlockedByLunch(slot.time, needHours),
          // Розтягнутий слот — цілісний блок: проміжні документи годин поглинуті навмисно (fitsAt це враховує).
          // Допуслуги й перерва після запису теж мають вміщатися — інакше слот не пропонуємо.
          overlapBlocked: slot.available !== false && !fitsAt(slot, addonTot.minutes),   // приєднання до групи (joinGroup) — слот уже зайнятий (available:false), тож тут не рахується
          // Обмеження "не пізніше ніж за N годин до запису" (налаштування адміна bookCutoffHours)
          cutoffBlocked:  (() => {
            const hrs = Number(adminSettings.bookCutoffHours ?? 2) || 0 // не збережено — типові 2 год, як показує адмінка
            if (!hrs || !selectedDate) return false
            if (Number(slot.offeredTo?.[user?.uid]?.until) > Date.now()) return false // запрошення з черги діє аж до початку
            const slotDt = new Date(selectedDate)
            slotDt.setHours(th, tm, 0, 0)
            return +salonNow() + hrs * 60 * 60 * 1000 > slotDt.getTime()
          })(),
          isMyBooked:     overlapsMyBooking(dateStr, slot.time, needHours),
          isExactlyMine,
          isPartOfMyBooking,
          vipBlocked,
          totalSurcharge,
          // Фіксована ціна слота повністю замінює тарифну; допуслуги додаються поверх
          totalPrice: (pkgOn ? 0 : (slot.fixedPrice != null
            ? slot.fixedPrice
            : lessonPrice(slotDurHours, totalSurcharge))) + addonTot.price, // та сама формула, що в діалозі й на кнопці: тариф/індивідуальна ціна, надбавка, знижка клієнта
        }
      })
      .filter(slot => !slot.lunchBlocked && !slot.overlapBlocked && !(slot.cutoffBlocked && slot.available !== false))
      .filter(slot => slot.isSticky || slot.isMyBooked)
      .filter(slot => {
        // Для заблокованих слотів: показуємо тільки кожен годинний блок від старту бронювання.
        // Наприклад, бронювання 17:30 (2г) → показуємо 17:30 і 18:30, ховаємо 18:00 і 19:00.
        if (slot.available !== false || slot.isExactlyMine || slot.offeredTo?.[user?.uid]) return true
        const [h, m] = (slot.time || '0:0').split(':').map(Number)
        let curMin = h * 60 + m
        while (curMin >= 30) {
          const prevMin = curMin - 30
          const prevKey = `slot${String(Math.floor(prevMin / 60)).padStart(2, '0')}${String(prevMin % 60).padStart(2, '0')}`
          if (!slots[prevKey] || slots[prevKey].available !== false) break
          curMin = prevMin
        }
        return (h * 60 + m - curMin) % 60 === 0
      })
      .filter(slot => {
        if (!selectedDate || !isSameDay(selectedDate, salonNow())) return true
        const [h, m] = (slot.time || '0:0').split(':').map(Number)
        const slotDt = new Date(selectedDate)
        slotDt.setHours(h, m, 0, 0)
        return slotDt > salonNow()
      })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slots, baseDurationHours, adminSettings, profile?.isVip, profile?.discount, profile?.customPrice, selectedDate, selectedService, addonIds, pkgOn, groupSeats, pickedMaster, bookingsData.upcoming])

  const nextLesson = useMemo(() => {
    const now = +salonNow()
    return (bookingsData?.upcoming || [])
      .filter(b => b.status !== 'cancelled' && b.date && b.time)
      .map(b => {
        const d = parseYMD(b.date)
        const [h, m] = b.time.split(':').map(Number)
        d.setHours(h, m, 0, 0)
        return { ...b, _ts: d.getTime() }
      })
      .filter(b => b._ts > now)
      .sort((a, b) => a._ts - b._ts)[0] || null
  }, [bookingsData?.upcoming])

  const nextLessonLabel = useMemo(() => {
    if (!nextLesson) return null
    const ms = nextLesson._ts - salonNow()
    const hours = ms / 3600000
    if (hours < 1) return `через ${minutesAcc(Math.ceil(ms / 60000))}`
    // «сьогодні/завтра» — за календарним днем, а не за кількістю годин до запису
    const dayStart = t => { const x = new Date(t); x.setHours(0, 0, 0, 0); return x.getTime() }
    const dayDiff = Math.round((dayStart(nextLesson._ts) - dayStart(salonNow())) / 86400000)
    if (dayDiff === 0) return `сьогодні о ${nextLesson.time}`
    if (dayDiff === 1) return `завтра о ${nextLesson.time}`
    const d = new Date(nextLesson._ts)
    // Не українська мова: дата через Intl цілком (інакше DOM-переклад давав «15 грудня, Tue at 11:00»)
    const loc = { en: 'en-GB', pl: 'pl-PL', de: 'de-DE', es: 'es-ES', fr: 'fr-FR' }[getLang()]
    if (loc) { try { return `${d.toLocaleDateString(loc, { weekday: 'short', day: 'numeric', month: 'long' })}, ${nextLesson.time}` } catch { /* нижче — український формат */ } }
    const DAY = ['нд','пн','вт','ср','чт','пт','сб']
    const MON = ['','січня','лютого','березня','квітня','травня','червня','липня','серпня','вересня','жовтня','листопада','грудня']
    return `${d.getDate()} ${MON[d.getMonth()+1]}, ${DAY[d.getDay()]} о ${nextLesson.time}`
  }, [nextLesson])

  const QueueIcons = ({ n }) => {
    const max = Math.min(n, 3)
    return (
      <div className="slot-queue">
        {Array.from({length: max}).map((_, i) => (
          <MetalIcon key={i} name="user" size={10} color="currentColor"/>
        ))}
        {n > 3 && <span className="slot-queue-num">+{n - 3}</span>}
      </div>
    )
  }

  // Блок «Дата»: на ПК — у правій колонці поруч із послугами (якщо є вибір послуги), інакше — ліворуч
  const dateBlock = (
    <>
        <div className="fg-label cab-sec-title">{showSvcStep ? '2. Дата' : '1. Дата'}</div>
        <div className="cal-card" onTouchStart={handleCalTouchStart} onTouchEnd={handleCalTouchEnd}>
          <div className="cal-head">
            <button className="cal-nav-btn" aria-label="Попередній місяць" onClick={prevMonth}>‹</button>
            <div className="cal-month">
              {getMonthName(viewMonth.getMonth())}
              <span style={{color:'var(--faint)', fontWeight:'var(--fw-semi)', marginLeft:5}}>{viewMonth.getFullYear()}</span>
            </div>
            <button className="cal-nav-btn" aria-label="Наступний місяць" onClick={nextMonth}>›</button>
          </div>
          <div className="cal-weekdays">
            {['Пн','Вт','Ср','Чт','Пт','Сб','Нд'].map(d => <div key={d} className="cal-wd">{d}</div>)}
          </div>
          <div
            key={`${viewMonth.getFullYear()}-${viewMonth.getMonth()}`}
            className={`cal-days ${calSlideDir === 1 ? 'cal-days-spring-next' : calSlideDir === -1 ? 'cal-days-spring-prev' : ''}`}
          >
            {days.map((d, i) => {
              if (!d) return <div key={i} className="cal-day empty"></div>
              // Приватні й автошкільні клієнти мають окремі горизонти видимості календаря
              // (Налаштування → Обмеження). Клієнт зі «Стандартом» — за schoolCalendarOpenDays.
              const maxDays = canPrivate
                ? (adminSettings.calendarOpenDays ?? 30)
                : (adminSettings.schoolCalendarOpenDays ?? 14)
              const maxDate = new Date(today); maxDate.setDate(maxDate.getDate() + maxDays)
              const disabled = isPast(d) || d > maxDate
              const isToday = isSameDay(d, today)
              const selected = selectedDate && isSameDay(d, selectedDate)
              const dateStr = formatDateYMD(d)
              const availLoaded = monthLoaded
              const avail = monthAvail[dateStr]      // undefined=loading, null=empty, 'free'/'partial'/'full'
              const dayClass = disabled ? '' :
                avail === undefined ? (availLoaded ? 'day-none' : 'has-slots') :  // завантаження — нейтрально; день відсутній у завантаженому місяці — без слотів
                avail ? `day-${avail}` : 'day-none'  // немає слотів (вихідний) — приглушено
              return (
                <button
                  key={i}
                  className={`cal-day ${disabled ? 'disabled' : ''} ${isToday ? 'today' : ''} ${selected ? 'selected' : ''} ${dayClass}`}
                  onClick={() => { if (!disabled && !selected) { setLoading(true); setSelectedDate(d) } }}
                  disabled={disabled}
                  aria-pressed={!!selected}
                  aria-label={`${d.getDate()} ${getMonthGen(d.getMonth())}: ${disabled ? 'недоступно' : avail === 'free' ? 'вільно' : avail === 'partial' ? 'мало вільних' : avail === 'full' ? 'зайнято' : avail === null || availLoaded ? 'немає записів' : 'завантаження'}`}
                >
                  {d.getDate()}
                </button>
              )
            })}
          </div>
          <CalLegend />
        </div>
    </>
  )

  return (
    <div className="book-tab">
      {ToastEl}

      {/* USER BANNER (гість без входу — без банера) */}
      {user && <div className="user-banner">
        <MetalIcon square size={28} color="#c2410c">{getInitials(profile?.name)}</MetalIcon>
        <div className="banner-info">
          <div className="banner-greet">Привіт,</div>
          <div className="banner-name">{profile?.name?.split(' ')[0] || 'Клієнт'}</div>
          {/* Назва послуги тут — лише коли плиток вибору немає (одна послуга), інакше дублює вибір нижче */}
          {selectedService?.name && !showSvcStep && <div className="banner-tag">{selectedService.name}</div>}
          {/* Найближчий запис — одним рядком у банері (раніше окрема картка над вибором послуги) */}
          {nextLesson && nextLessonLabel && (
            <button type="button" className="banner-next" onClick={onOpenBookings} disabled={!onOpenBookings}>
              <MetalIcon name="calendar" size={14}/>
              <span>{`Найближчий запис: ${nextLessonLabel}`}</span>
              {nextLesson.status === 'pending' && <span className="fg-chip cab-chip-gold">очікує</span>}
              {onOpenBookings && <span className="banner-next-go" aria-hidden="true">›</span>}
            </button>
          )}
        </div>
      </div>}

      {/* ПАКЕТИ клієнта */}
      {packages.filter(p => p.left > 0 && (!p.expiresAt || p.expiresAt > Date.now())).map(p => (
        <div key={p.id} className="fg-card cab-note cab-note--gold">
          <MetalIcon name="ticket" size={26}/>
          <div className="fg-grow">
            <div className="fg-text cab-note-title">{`${p.name}: лишилось ${p.left} з ${p.total}`}</div>
            <div className="fg-muted">{expiresLabel(p)}</div>
          </div>
        </div>
      ))}

      {/* LESSON BALANCE BANNER */}
      {(profile?.lessonBalance > 0) && (
        <div className="fg-card cab-note cab-note--green">
          <MetalIcon name="ticket" size={26}/>
          <div className="fg-grow">
            <div className="fg-text cab-note-title" style={{color:'var(--green)'}}>
              Передоплачено {profile.lessonBalance} {pluralize(profile.lessonBalance, ['запис', 'записи', 'записів'])}
            </div>
            <div className="fg-muted">Бронюйте — записи вже оплачені</div>
          </div>
        </div>
      )}

      {salonMode && (
        <div className="cab-sec">
          <div className="fg-label cab-sec-title">{needMaster ? 'Оберіть майстра' : 'Майстер'}</div>
          {needMaster ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {masters.map(m => {
              const ph = works[m.id] || []
              return (
                <div key={m.id} className="fg-card" style={{ padding: 12 }}>
                  <button onClick={() => pickMaster(m.id)} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: 0, border: 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text)', textAlign: 'left' }}>
                    <span style={{ width: 40, height: 40, borderRadius: '50%', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, fontWeight: 800, background: `color-mix(in srgb, ${m.color} 30%, transparent)`, border: `1.5px solid ${m.color}` }}>{getInitials(m.name)}</span>
                    <span style={{ flex: 1, minWidth: 0, fontSize: 15, fontWeight: 800, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.name}</span>
                    {ph.length > 0 && <span style={{ fontSize: 12, color: 'var(--dim)', fontWeight: 600, whiteSpace: 'nowrap' }}>{ph.length} {pluralize(ph.length, ['робота', 'роботи', 'робіт'])}</span>}
                    <span style={{ fontSize: 13, fontWeight: 800, padding: '7px 14px', borderRadius: 99, background: m.color, color: '#0b0f17', whiteSpace: 'nowrap' }}>Обрати</span>
                  </button>
                  {ph.length > 0 && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,minmax(0,1fr))', gap: 6, marginTop: 10 }}>
                      {ph.slice(0, 4).map((u, i) => (
                        <button key={u} aria-label={`Робота ${i + 1} — ${m.name}`} onClick={() => setViewer({ photos: ph, index: i, title: m.name })} style={{ position: 'relative', aspectRatio: '1', padding: 0, border: 'none', borderRadius: 10, overflow: 'hidden', cursor: 'zoom-in', background: 'rgba(255,255,255,0.06)' }}>
                          <img src={u} alt="" loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                          {i === 3 && ph.length > 4 && <span style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.5)', color: '#fff', fontSize: 15, fontWeight: 800 }}>+{ph.length - 4}</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
          ) : (
          <div className="fg-grid-2 master-grid">
            {masters.map(m => {
              const on = m.id === pickedMaster
              return (
                <button key={m.id} type="button" onClick={() => !on && pickMaster(m.id)} className={`master-tile${on ? ' on' : ''}`} style={{ '--mc': m.color }}>
                  <span className="master-dot" />
                  <span className="master-name">{m.name}</span>
                </button>
              )
            })}
          </div>
          )}
          {viewer && <PhotoViewer {...viewer} onClose={() => setViewer(null)} />}
        </div>
      )}
      <div className="book-cols" style={needMaster ? { display: 'none' } : undefined}>
      <div className="book-col">
      {/* 1. ПОСЛУГА (і допуслуги) — спершу послуга: від неї залежать тривалість і вільні дні; показуємо, коли є з чого обирати */}
      {showSvcStep && (
        <>
          <div className="fg-label cab-sec-title">1. Послуга</div>
          {services.length > 1 && (
            <div className="service-grid">
              {services.map(svc => {
                const isSelected = selectedService?.id === svc.id
                const svcColor = SERVICE_COLORS[svc.colorId] || SERVICE_COLORS.green
                const hours = (svc.duration || 60) / 60
                const price = customPriceAmt != null
                  ? Math.round(customPriceAmt * hours)
                  : applyDiscount(servicePriceOn(svc, selectedDate ? formatDateYMD(selectedDate) : ''), hours)
                return (
                  <div
                    key={svc.id}
                    className={`svc-tile${isSelected ? ' selected' : ''}`}
                    style={{ '--sc': svcColor }}
                    onClick={() => setSelectedService(svc)}
                  >
                    {isSelected && (
                      <MetalIcon name="check" size={14} color={svcColor} style={{position:'absolute', top:8, right:8}}/>
                    )}
                    <div className="svc-dot"></div>
                    <div className="svc-title">{stripDurationSuffix(svc.name)}</div>
                    <div className="svc-dur">{durClock(svc.duration || 60)}</div>
                    <div className="svc-price">{price > 0 ? `${money(price, ' ')}` : ''}</div>
                    {normAddons(svc.addons).length > 0 && (
                      <div className="svc-dur">+ допуслуги</div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          {svcAddons.length > 0 && (
            <>
              <div className="fg-label cab-sec-title" style={{marginTop:'var(--sp-2)'}}>Допуслуги <span style={{textTransform:'none', fontWeight:'var(--fw-semi)'}}>(необов'язково)</span></div>
              <div className="dur-switch">
                {svcAddons.map(a => {
                  const on = addonIds.includes(a.id)
                  return (
                    <button key={a.id} type="button" className={`dur-pill${on ? ' active' : ''}`} onClick={() => toggleAddon(a.id)}>
                      <div className="dur-pill-t">{on ? '✓ ' : '+ '}{a.name}</div>
                      <div className="dur-pill-s">{a.price > 0 ? `${money(a.price, ' ')}` : 'безкоштовно'}{a.minutes > 0 ? ` · +${minutesText(a.minutes)}` : ''}</div>
                    </button>
                  )
                })}
              </div>
            </>
          )}
        </>
      )}

      {!showSvcStep && dateBlock}


      </div>
      <div className="book-col">
      {showSvcStep && dateBlock}
      {/* 3. ЧАС */}
      {selectedDate && (
        <>
          <div ref={timeSectionRef} className="fg-label cab-sec-title">
            {`${showSvcStep ? 3 : 2}. Час (${formatDateLabel(selectedDate)})`}
          </div>
          {loading ? (
            <div style={{textAlign:'center', padding:'24px'}}><div className="spinner" style={{margin:'0 auto'}}></div></div>
          ) : slotsList.length === 0 ? (
            <div className="fg-muted fg-center" style={{padding:'var(--sp-6)'}}>
              На цю дату немає слотів
            </div>
          ) : (
            <>
              <div className="slots-grid">
                {slotsList.map(slot => {
                  const q = queueMap[slot.time]
                  const isAvailable = slot.available !== false
                  const isSelected = selectedTime === slot.time || selectedTime2 === slot.time
                  const isLunch = slot.lunchBlocked
                  const isOverlap = slot.overlapBlocked
                  const isMyReserved = !!(slot.offeredTo?.[user?.uid])
                  const isMyQueue = !isAvailable && !isMyReserved && q?.mine // слот уже вільний або запропонований мені — можна записатись
                  const isVipLocked = slot.vipBlocked
                  const isMyBooked = slot.isMyBooked
                  const isExactlyMine = slot.isExactlyMine
                  const isPartOfMyBooking = slot.isPartOfMyBooking
                  const isTaken = !isAvailable && !isMyReserved
                  const isTakenByOthers = isTaken && !isPartOfMyBooking
                  const isUnavailable = isLunch || isOverlap || isVipLocked || isTaken || isMyBooked
                  // зайняті слоти зведені в «Зайняті (N)»: лишаються видимими свої, у черзі, обрані
                  if (isUnavailable && !showTaken && !isMyQueue && !isMyReserved && !isMyBooked && !isPartOfMyBooking && !isSelected) return null
                  return (
                    <div key={slot.time} style={{position:'relative'}}>
                      <button
                        className={`slot ${isMyReserved || isMyQueue ? 'my-queue' : isPartOfMyBooking ? 'my-booked' : isUnavailable ? 'taken' : ''} ${isSelected ? 'selected' : ''}`}
                        style={{width:'100%'}}
                        onClick={() => !isMyQueue && !isMyBooked && handleSlotClick(slot)}
                        disabled={isLunch || isOverlap || isMyBooked || !!slot.personal}
                        title={isExactlyMine ? 'Ваш запис' : isPartOfMyBooking ? 'Ваш запис (продовження)' : isMyBooked ? 'Перетин з вашим записом' : isLunch ? 'Обідня перерва' : isOverlap ? 'Перетин з іншим записом' : isVipLocked ? 'VIP слот' : isMyReserved ? 'Зарезервовано для вас!' : isTaken ? 'Зайнято — стати в чергу?' : undefined}
                      >
                        <div className="slot-time">{slot.time}</div>
                        {isExactlyMine ? (
                          <div className="slot-mine" style={{fontSize:'var(--fs-xs)', fontWeight:'var(--fw-bold)'}}>ваш</div>
                        ) : isPartOfMyBooking ? null
                        : isMyReserved ? (
                          <div style={{fontSize:'var(--fs-xs)', color:'inherit', fontWeight:'var(--fw-bold)'}}>ваш!</div>
                        ) : isLunch ? (
                          <div style={{fontSize:'var(--fs-xs)', opacity:0.75}}>обід</div>
                        ) : isVipLocked ? (
                          <div style={{fontSize:'var(--fs-xs)', opacity:0.75}}><MetalIcon name="crown" size={16}/></div>
                        ) : isMyQueue ? ( /* до «зайнято»: черга буває лише на зайнятий час */
                          <div className="slot-queue">
                            <MetalIcon name="user" size={10} color="currentColor"/>
                            <span className="slot-queue-num">{`ви ${q.position}-й`}</span>
                          </div>
                        ) : isTakenByOthers || isOverlap ? (
                          <div style={{fontSize:'var(--fs-xs)', opacity:0.85}}>зайнято</div>
                        ) : slot.totalSurcharge ? (
                          <div className="slot-sur" style={{fontSize:'var(--fs-xs)', fontWeight:'var(--fw-bold)'}}>{money(slot.totalPrice)}</div>
                        ) : q?.count > 0 ? (
                          <QueueIcons n={q.count} />
                        ) : (
                          // Тривалість і ціна прямо на плитці — як в ID4
                          <div style={{display:'flex', flexDirection:'column', alignItems:'center', gap:1}}>
                            <div className="slot-dur" style={{fontSize:'var(--fs-xs)', fontWeight:'var(--fw-bold)'}}>{durClock(Math.round((slot.needHours || slot.slotDurHours || baseDurationHours) * 60))}</div>
                            {slot.totalPrice > 0 && (
                              <div className="slot-price" style={{fontSize:'var(--fs-xs)', fontWeight:'var(--fw-bold)'}}>{money(slot.totalPrice)}</div>
                            )}
                            {isGroup && (
                              (() => {
                                // Останні 1–2 місця в групі — підсвічуємо, щоб клієнт не відкладав запис
                                const few = slot.joinGroup && slot.groupLeft > 0 && slot.groupLeft <= 2
                                return (
                                  <div style={{fontSize:'var(--fs-xs)', fontWeight:'var(--fw-bold)', color: few ? '#fb923c' : 'var(--info)', ...(few ? {background:'rgba(251,146,60,.16)', border:'1px solid rgba(251,146,60,.45)', borderRadius:8, padding:'1px 6px'} : {})}}>
                                    <span style={{display:'inline-flex',alignItems:'center',gap:4}}>
                                      {few ? '🔥' : <MetalIcon name="users" size={16}/>}
                                      {few ? seatsLabel(slot.groupLeft) : slot.joinGroup ? seatsLabel(slot.groupLeft) : `до ${capacityOf(selectedService)}`}
                                    </span>
                                  </div>
                                )
                              })()
                            )}
                          </div>
                        )}
                      </button>
                      {isMyQueue && (
                        <button
                          className="slot-leave"
                          onClick={() => leaveQueue(user.uid, formatDateYMD(selectedDate), slot.time)}
                          title="Вийти з черги"
                        >✕</button>
                      )}
                    </div>
                  )
                })}
              </div>
              {(() => {
                const busyN = slotsList.filter(sl => {
                  const un = sl.lunchBlocked || sl.overlapBlocked || sl.vipBlocked || (sl.available === false && !sl.offeredTo?.[user?.uid]) || sl.isMyBooked
                  return un && !queueMap[sl.time]?.mine && !sl.offeredTo?.[user?.uid] && !sl.isMyBooked && !sl.isPartOfMyBooking && selectedTime !== sl.time && selectedTime2 !== sl.time
                }).length
                return busyN > 0 || showTaken ? (
                  <button className="fg-btn" onClick={() => setShowTaken(v => !v)}>
                    {showTaken ? 'Сховати зайняті' : user && !isGroup ? `Зайняті (${busyN}) — стати в чергу` : `Показати зайняті (${busyN})`}
                  </button>
                ) : null
              })()}
              {/* легенда слотів потрібна лише коли видно зайняті (інакше всі слоти вільні) */}
              {showTaken && (
                <div className="slot-legend">
                  <div className="leg-item"><div className="leg-dot free"></div> Вільно</div>
                  <div className="leg-item"><div className="leg-dot taken"></div> Зайнято</div>
                  <div className="leg-item">
                    <MetalIcon name="user" size={12} color="#f7c948"/>
                    в черзі
                  </div>
                </div>
              )}
              {/* одна підказка замість двох: про чергу — коли видно зайняті, про подвійний слот — для годинних послуг */}
              {(showTaken || baseDurationHours === 1) && (
                <Hint>
                  {showTaken && user && !isGroup && 'Оберіть зайнятий час, щоб стати в чергу — повідомимо, коли звільниться.'}
                  {showTaken && baseDurationHours === 1 && ' '}
                  {baseDurationHours === 1 && 'Потрібно більше часу? Оберіть два сусідні слоти — вони об\'єднаються.'}
                </Hint>
              )}
            </>
          )}
        </>
      )}

      {/* CTA */}
      {selectedTime && selectedService && (() => {
        const ctaStart = selectedTime2 && timeToMin(selectedTime2) < timeToMin(selectedTime) ? selectedTime2 : selectedTime
        const [sh, sm] = ctaStart.split(':').map(Number)
        const startMin = sh * 60 + sm
        const surcharge = rangeSurcharge(slotAt, startMin, Math.round(durationHours * 60))
        const ctaFixed = (!pkgOn && !selectedTime2) ? (slots[`slot${ctaStart.replace(':', '')}`]?.fixedPrice ?? null) : null
        const baseP = lessonBase(baseHours)
        // Ціна самої послуги (тариф/надбавка/знижка) і разом із допуслугами
        const servicePrice = pkgOn ? 0 : (ctaFixed != null ? ctaFixed : lessonPrice(baseHours, surcharge))
        const totalPrice = servicePrice + addonTot.price
        const dateLabel = formatDateYMD(selectedDate).slice(-5).split('-').reverse().join('.')
        return (
          <div ref={ctaSectionRef} className="cab-cta">
            {ctaFixed != null ? (
              <div className="cab-box cab-box--green">
                Фіксована ціна: <strong>{money(ctaFixed)}</strong>
              </div>
            ) : (!pkgOn && surcharge > 0) ? (
              <div className="cab-box cab-box--gold">
                <div style={{fontSize:'var(--fs-sm)', color:'var(--warn)', fontWeight:'var(--fw-bold)'}}>
                  <span style={{display:'inline-flex',alignItems:'center',gap:7}}><MetalIcon name="warn" size={18}/>Ціна за цей час: <strong>{money(servicePrice)}</strong></span>
                </div>
                <div style={{fontSize:'var(--fs-xs)', color:'var(--warn)'}}>
                  {customPriceAmt != null ? 'Індивідуальна' : 'Стандартна'} {money(baseP)} + надбавка +{money(surcharge)}{customPriceAmt == null && discountAmt > 0 ? ` − знижка ${money(discountAmt * baseHours)}` : ''}
                </div>
              </div>
            ) : servicePrice > 0 ? (
              <div className="cab-box">
                Вартість запису: <strong style={{color:'var(--text)'}}>{money(servicePrice)}</strong>
                {customPriceAmt == null && discountAmt > 0 && <span style={{marginLeft:6, color:'var(--ok)', fontSize:'var(--fs-xs)'}}>−{money(discountAmt * baseHours)}</span>}
              </div>
            ) : null}
            {pkgAvail && (
              <button type="button" className={`cab-box cab-pkg${pkgOn ? ' on' : ''}`} onClick={() => setUsePackage(v => !v)}>
                <MetalIcon name="ticket" size={18}/>
                <span style={{flex:1}}>Списати з пакета «{pkgAvail.name}» <span style={{fontWeight:'var(--fw-semi)', color:'var(--dim)'}}>(лишилось {pkgAvail.left}, {expiresLabel(pkgAvail)})</span></span>
                <span>{pkgOn ? '✓' : '○'}</span>
              </button>
            )}
            {chosenAddons.length > 0 && (
              <div className="cab-box">
                <span style={{display:'inline-flex',alignItems:'center',gap:5}}><MetalIcon name="plus" size={16}/>{addonsLabel(chosenAddons)}: <strong style={{color:'var(--text)'}}>+{money(addonTot.price)}</strong>{addonTot.minutes > 0 ? ` · +${minutesText(addonTot.minutes)}` : ''}</span>
                <div>Разом: <strong style={{color:'var(--text)'}}>{money(totalPrice)}</strong> · {formatDurShort(Math.round(durationHours * 60))}</div>
              </div>
            )}
            {prepayOn(adminSettings) && !pkgOn && !isGroup && prepayAmount(totalPrice) > 0 && (
              <div className="cab-box cab-box--gold">
                <span style={{display:'inline-flex',alignItems:'center',gap:7}}><MetalIcon name="card" size={18}/>Передоплата 50%: <strong style={{color:'var(--text)'}}>{money(prepayAmount(totalPrice))}</strong></span>
                <div style={{fontSize:'var(--fs-xs)', color:'var(--dim)'}}>{`Оплатіть до ${dueLabel(payDueAt(Date.now(), salonMs(formatDateYMD(selectedDate), ctaStart)))} — інакше запис зніметься`}</div>
              </div>
            )}
            <textarea
              value={studentNote}
              onChange={e => setStudentNote(e.target.value)}
              placeholder="Коментар для майстра (необов'язково)…"
              maxLength={120}
              rows={2}
              className="fg-input cab-textarea"
            />
            <button className="fg-btn fg-btn--primary" onClick={() => handleBook()} disabled={submitting}>
              {submitting ? 'Записуємо...' : `✓ Записатись ${dateLabel} о ${ctaStart}${durationHours > baseDurationHours ? ` на ${formatDurShort(Math.round(durationHours * 60))}` : ''}${totalPrice ? ` · ${money(totalPrice)}` : ''}`}
            </button>
          </div>
        )
      })()}
      </div>
      </div>

      {/* DIALOG: анкета клієнта (один раз перед першим записом) */}
      {intakeOpen && (
        <Portal>
        <div className="dialog-backdrop show" onClick={e => e.target.classList.contains('dialog-backdrop') && !intakeBusy && setIntakeOpen(false)}>
          <div className="dialog" style={{maxHeight:'88vh', overflowY:'auto'}}>
            <button type="button" className="dialog-close" aria-label="Закрити" onClick={() => !intakeBusy && setIntakeOpen(false)}>✕</button>
            <div className="dialog-handle"></div>
            <div className="dialog-icon"><MetalIcon name="clipboard" size={30}/></div>
            <div className="dialog-title">Коротка анкета</div>
            <div className="dialog-sub">Відповісте один раз — майстер побачить це в вашій картці.</div>
            <div className="win-cols win-gap" style={{padding:'4px 0 8px'}}>
              {intakeForm.fields.map(f => {
                const val = intakeAnswers[f.id] || ''
                const set = (v) => setIntakeAnswers(a => ({ ...a, [f.id]: v }))
                const box = { width:'100%', padding:'10px 12px', borderRadius:12, border:'1px solid var(--field-bd)', background:'var(--field-bg)', color:'var(--text)', fontSize:'var(--fs-md)', fontFamily:'inherit', boxSizing:'border-box', outline:'none' }
                return (
                  <div key={f.id}>
                    <div style={{fontSize:'var(--fs-xs)', fontWeight:'var(--fw-bold)', color:'var(--text)', marginBottom:5}}>{f.label}{f.required && <span style={{color:'var(--bad)'}}> *</span>}</div>
                    {f.type === 'text' && <input value={val} maxLength={200} onChange={e => set(e.target.value)} style={box} />}
                    {f.type === 'date' && <input type="date" value={val} onChange={e => set(e.target.value)} style={box} />}
                    {f.type === 'yesno' && (
                      <div className="dur-switch">
                        {[YES, NO].map(o => <button key={o} type="button" className={`dur-pill${val === o ? ' active' : ''}`} onClick={() => set(val === o ? '' : o)}>{o}</button>)}
                      </div>
                    )}
                    {f.type === 'select' && (
                      <div style={{display:'flex', flexWrap:'wrap', gap:8}}>
                        {f.options.map(o => <button key={o} type="button" className={`dur-pill${val === o ? ' active' : ''}`} style={{padding:'8px 12px', flex:'1 1 120px'}} onClick={() => set(val === o ? '' : o)}>{o}</button>)}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            <div className="dialog-actions modal-footer" style={{marginTop:12}}>
              {intakeForm.fields.some(f => f.required)
                ? <button className="dialog-btn secondary" onClick={() => setIntakeOpen(false)} disabled={intakeBusy}>Скасувати</button>
                : <button className="dialog-btn secondary" onClick={() => { setIntakeOpen(false); handleBook(true) }} disabled={intakeBusy}>Пропустити</button>}
              <button className="dialog-btn primary" onClick={submitIntake} disabled={intakeBusy}>{intakeBusy ? '...' : 'Зберегти й записатись'}</button>
            </div>
          </div>
        </div>
        </Portal>
      )}

      {/* DIALOG: успішний запис / черга */}
      {successData && (
        <Portal>
        <div className="dialog-backdrop show" onClick={e => e.target.classList.contains('dialog-backdrop') && closeSuccess()}>
          <div className="dialog">
            <button type="button" className="dialog-close" aria-label="Закрити" onClick={() => closeSuccess()}>✕</button>
            <div className="dialog-handle"></div>
            <div className="dialog-icon" style={{
              background: successData.type === 'booking'
                ? 'linear-gradient(165deg, #4ade80, #16a34a)'
                : 'linear-gradient(165deg, #fcd34d, #d97706)'
            }}>
              {successData.type === 'booking' ? (
                <MetalIcon name="check" size={28}/>
              ) : (
                <MetalIcon name="user" size={28}/>
              )}
            </div>
            <div className="dialog-title">
              {successData.type === 'booking'
                ? (successData.pending ? 'Запит надіслано!' : 'Запис заброньовано!')
                : 'Ви в черзі!'}
            </div>
            {successData.type === 'booking' && successData.pending && (
              <div className="dialog-sub">Очікуйте підтвердження від майстра.</div>
            )}
            {successData.type === 'queue' && (
              <div className="dialog-sub">Як тільки слот звільниться — отримаєте сповіщення.</div>
            )}
            <div className="dialog-info-card win-cols">
              <div className="dialog-info-row">
                <span className="lbl">Дата</span>
                <span className="val">
                  {new Date(successData.date + 'T12:00:00').toLocaleDateString('uk-UA', { weekday:'long', day:'numeric', month:'long' })}
                </span>
              </div>
              <div className="dialog-info-row">
                <span className="lbl">Час</span>
                <span className="val">{successData.time}</span>
              </div>
              <div className="dialog-info-row">
                <span className="lbl">Послуга</span>
                <span className="val">{successData.service?.name || successData.service}</span>
              </div>
              {successData.masterName && (
                <div className="dialog-info-row">
                  <span className="lbl">Майстер</span>
                  <span className="val">{successData.masterName}</span>
                </div>
              )}
              {successData.packageName && (
                <div className="dialog-info-row">
                  <span className="lbl">Пакет</span>
                  <span className="val"><span style={{display:'inline-flex',alignItems:'center',gap:5}}><MetalIcon name="ticket" size={16}/>{successData.packageName}</span></span>
                </div>
              )}
              {successData.addons?.length > 0 && (
                <div className="dialog-info-row">
                  <span className="lbl">Допуслуги</span>
                  <span className="val">{addonsLabel(successData.addons)}</span>
                </div>
              )}
              <div className="dialog-info-row" style={{borderTop:'1px solid var(--border)', paddingTop:10, marginTop:4}}>
                <span className="lbl">Тривалість</span>
                <span className="val">{formatDurShort(Math.round(successData.durationHours * 60))}</span>
              </div>
              {successData.price > 0 && (
                <div className="dialog-info-row">
                  <span className="lbl">Ціна</span>
                  <span className="val" style={{color:'var(--gold)'}}>
                    {money(successData.price, ' ')}
                    {successData.surcharge > 0 && !successData.packageName && <span style={{fontSize:'var(--fs-xs)', color:'var(--gold)'}}> (+{money(successData.surcharge)})</span>}
                    {successData.discount > 0 && !successData.packageName && <span style={{fontSize:'var(--fs-xs)', color:'var(--ok)', marginLeft:4}}>−{money(successData.discount)}</span>}
                  </span>
                </div>
              )}
            </div>
            {successData.type === 'booking' && successData.prepay && (
              <div className="prepay-box">
                <div className="prepay-t">{`Внесіть передоплату ${money(successData.prepay.amount)} до ${dueLabel(successData.prepay.due)}`}</div>
                <div className="prepay-s">Неоплачений запис зніметься автоматично. Майстер позначить оплату — ви отримаєте сповіщення.</div>
                <a className="fg-btn fg-btn--primary prepay-btn" href={successData.prepay.link} target="_blank" rel="noopener noreferrer">Внести передоплату</a>
              </div>
            )}
            {successData.type === 'booking' && calSynced && (
              <Hint style={{margin:'6px 0 12px'}}>
                Запис сам з'явиться у вашому календарі — синхронізацію ввімкнено.
              </Hint>
            )}
            {successData.type === 'booking' && !calSynced && (
              <div className="modal-footer" style={{marginBottom:4}}>
                <a
                  href={googleCalendarLink({ date:successData.date, time:successData.time, durationHours:successData.durationHours, serviceName:successData.service?.name || successData.service })}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="dialog-btn secondary"
                  style={{flex:1, textDecoration:'none', textAlign:'center', fontSize:'var(--fs-sm)'}}
                ><span style={{display:'inline-flex',alignItems:'center',gap:7}}><MetalIcon name="calendar" size={20}/>Google</span></a>
                <button
                  className="dialog-btn secondary"
                  style={{flex:1, fontSize:'var(--fs-sm)'}}
                  onClick={() => downloadICS({ date:successData.date, time:successData.time, durationHours:successData.durationHours, serviceName:successData.service?.name || successData.service })}
                ><span style={{display:'inline-flex',alignItems:'center',gap:7}}><MetalIcon name="apple" size={20}/>Apple</span></button>
              </div>
            )}
            {successData.type === 'booking' && !calSynced && (
              <Hint style={{margin:'6px 0 12px'}}>
                Google відкриє подію з уже заповненими полями — натисніть там «Зберегти». «Apple» завантажить файл, який відкривається в будь-якому календарі.
              </Hint>
            )}
            <div className="dialog-actions modal-footer">
              <button className="dialog-btn primary" onClick={() => closeSuccess()}>Закрити</button>
            </div>
          </div>
        </div>
        </Portal>
      )}

      {/* DIALOG: стати в чергу */}
      {dialogSlot && (
        <Portal>
        <div className="dialog-backdrop show" onClick={(e) => e.target.classList.contains('dialog-backdrop') && setDialogSlot(null)}>
          <div className="dialog">
            <button type="button" className="dialog-close" aria-label="Закрити" onClick={() => setDialogSlot(null)}>✕</button>
            <div className="dialog-handle"></div>
            <div className="dialog-icon">{dialogSlot.vipOnly ? <MetalIcon name="crown" size={30}/> : <MetalIcon name="clock" size={30}/>}</div>
            <div className="dialog-title">{dialogSlot.vipOnly ? 'VIP черга' : 'Стати в чергу?'}</div>
            <div className="dialog-sub">
              {dialogSlot.vipOnly
                ? 'Коли майстер відкриє цей VIP-слот — ви отримаєте сповіщення'
                : 'Якщо клієнт скасує — отримаєте сповіщення, запис стане вашим'}
            </div>
            <div className="dialog-info-card win-cols">
              <div className="dialog-info-row">
                <span className="lbl">Дата</span>
                <span className="val">{selectedDate?.toLocaleDateString('uk-UA', { weekday:'long', day:'numeric', month:'long' })}</span>
              </div>
              <div className="dialog-info-row">
                <span className="lbl">Час</span>
                <span className="val">{dialogSlot.time}</span>
              </div>
              {dialogSlot.fixedPrice == null && dialogSlot.totalSurcharge > 0 && (
                <>
                  <div className="dialog-info-row">
                    <span className="lbl">Базова ціна</span>
                    <span className="val">{money(lessonBase(dialogSlot.slotDurHours || baseDurationHours))}</span>
                  </div>
                  <div className="dialog-info-row">
                    <span className="lbl" style={{color:'var(--gold)'}}><span style={{display:'inline-flex',alignItems:'center',gap:5}}><MetalIcon name="bolt" size={16}/>Надбавка</span></span>
                    <span className="val" style={{color:'var(--gold)'}}>+{money(dialogSlot.totalSurcharge)}</span>
                  </div>
                  {customPriceAmt == null && discountAmt > 0 && (
                    <div className="dialog-info-row">
                      <span className="lbl" style={{color:'var(--ok)'}}>Знижка</span>
                      <span className="val" style={{color:'var(--ok)'}}>−{money(discountAmt * (dialogSlot.slotDurHours || baseDurationHours))}</span>
                    </div>
                  )}
                  <div className="dialog-info-row" style={{borderTop:'1px solid rgba(255,255,255,0.07)', marginTop:4, paddingTop:4}}>
                    <span className="lbl" style={{fontWeight:'var(--fw-bold)'}}>Разом</span>
                    <span className="val" style={{fontWeight:'var(--fw-bold)'}}>{money(queuePrice)}</span>
                  </div>
                </>
              )}
              <div className="dialog-info-row">
                <span className="lbl">У черзі вже</span>
                <span className="val">
                  {dialogSlot.queueCount} {pluralize(dialogSlot.queueCount, ['клієнт','клієнти','клієнтів'])}
                </span>
              </div>
              <div className="dialog-info-row">
                <span className="lbl">Ваша позиція</span>
                <span className="val" style={{color:'var(--gold)'}}>№{dialogSlot.queueCount + 1}</span>
              </div>
            </div>
            <div className="dialog-actions modal-footer">
              <button className="dialog-btn secondary" onClick={() => setDialogSlot(null)}>Скасувати</button>
              <button className="dialog-btn primary" onClick={handleJoinQueue} disabled={submitting}>
                {submitting ? '...' : 'В чергу'}
              </button>
            </div>
          </div>
        </div>
        </Portal>
      )}

    </div>
  )
}
