import { useEffect, useMemo, useState } from 'react'
import { getTz, salonMs } from '../tz'
import { subscribeMyBookings, getConfirmedSchoolHours, getCompletedHours } from '../firebase/db'

// Кінець запису (мс): початок + тривалість (за замовчуванням 1 год). Без часу — кінець доби цієї дати.
export function lessonEndMs(b) {
  if (!b?.date) return Infinity
  if (!b.time) return salonMs(b.date, '23:59') + 59999
  return salonMs(b.date, b.time) + (Number(b.durationHours) || 1) * 3600000
}

// Борг, який записав майстер. Мітку знято (tagManual без «debt») — боргу немає, хоч сума в старих записах і лишилась
export const debtOf = (b) => (b.status !== 'cancelled' && (!b.tagManual || b.tag === 'debt') && Number(b.debtAmount)) || 0

export function useBookings(uid, profile) {
  const [bookings, setBookings] = useState([])
  const [loading, setLoading] = useState(true)
  // Раз на хвилину перераховуємо, що вже минуло: запис, що закінчився, одразу стає «завершеним»
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setTick(n => n + 1), 60000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    if (!uid) {
      setBookings([])
      setLoading(false)
      return
    }
    setLoading(true)
    const phone = profile?.phone || ''
    const unsub = subscribeMyBookings(uid, phone, (list) => {
      // Сортуємо: найближчі першими
      list.sort((a, b) => {
        const dateA = new Date(`${a.date}T${a.time || '00:00'}`)
        const dateB = new Date(`${b.date}T${b.time || '00:00'}`)
        return dateA - dateB
      })
      setBookings(list)
      setLoading(false)
    })
    return unsub
  }, [uid, profile?.phone])

  const schoolHours = getConfirmedSchoolHours(bookings)
  const completedHours = getCompletedHours(bookings)
  // Майбутні — ті, що ще не закінчились (за часом, а не лише за датою); решта — історія, найновіші першими
  const tz = getTz()
  const { upcoming, completed } = useMemo(() => {
    const now = Date.now()
    const up = bookings.filter(b => b.status !== 'cancelled' && lessonEndMs(b) > now)
    const done = bookings
      // Скасований майбутній запис — теж історія: інакше людина не бачила б його до самої дати візиту
      .filter(b => lessonEndMs(b) <= now || (b.status === 'cancelled' && b.cancelledBy !== 'reschedule'))
      .sort((a, b) => new Date(`${b.date}T${b.time || '00:00'}`) - new Date(`${a.date}T${a.time || '00:00'}`))
    return { upcoming: up, completed: done }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookings, tick, tz])

  return {
    bookings,
    upcoming,
    completed,
    schoolHours,
    completedHours,
    loading
  }
}
