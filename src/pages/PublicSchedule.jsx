import { useState, useEffect, useRef, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { subscribeSlotsForDate, getAdminSettings, subscribeMonthAvailability } from '../firebase/db'
import { getMonthGrid, getMonthName, formatDateYMD, isPast, isSameDay, formatDateLabel } from '../utils/date'
import { useTheme } from '../hooks/useTheme'
import './cabinet/BookTab.css'
import './Landing.css'
import { MetalIcon } from '../MetalIcon'

export default function PublicSchedule({ onBook }) {
  useTheme() // завжди темна тема; перемикача немає
  const navigate = useNavigate()
  const [serviceType, setServiceType] = useState('school')
  const [duration, setDuration] = useState(1)
  const [today] = useState(() => { const d = new Date(); d.setHours(0,0,0,0); return d })
  const [viewMonth, setViewMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1))
  const [selectedDate, setSelectedDate] = useState(null)
  const [slots, setSlots] = useState({})
  const [selectedTime, setSelectedTime] = useState(null)
  const [loading, setLoading] = useState(false)
  const [adminSettings, setAdminSettings] = useState({ lunchEnabled: false, lunchStart: 12, lunchEnd: 13 })
  const [monthAvail, setMonthAvail] = useState({})
  const timeSectionRef = useRef(null)

  useEffect(() => {
    if (!selectedDate || !timeSectionRef.current) return
    setTimeout(() => {
      timeSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 100)
  }, [selectedDate])

  useEffect(() => {
    getAdminSettings().then(s => setAdminSettings(s)).catch(() => {})
  }, [])

  useEffect(() => {
    setMonthAvail({})
    const unsub = subscribeMonthAvailability(
      viewMonth.getFullYear(),
      viewMonth.getMonth(),
      avail => setMonthAvail(avail)
    )
    return unsub
  }, [viewMonth])

  function isBlockedByLunch(slotTime, durationHours) {
    if (!adminSettings.lunchEnabled) return false
    const [h, m] = slotTime.split(':').map(Number)
    const startMin = h * 60 + m
    const endMin = startMin + durationHours * 60
    return startMin < adminSettings.lunchEnd * 60 && endMin > adminSettings.lunchStart * 60
  }

  function wouldOverlapTaken(slotTime, durationHours) {
    const [h, m] = slotTime.split(':').map(Number)
    const startMin = h * 60 + m
    const endMin = startMin + durationHours * 60
    return Object.values(slots).some(s => {
      if (s.available !== false) return false
      const [sh, sm] = (s.time || '').split(':').map(Number)
      const sMin = sh * 60 + sm
      return sMin >= startMin && sMin < endMin
    })
  }

  useEffect(() => {
    if (!selectedDate) { setSlots({}); setSelectedTime(null); return }
    setLoading(true)
    const unsub = subscribeSlotsForDate(formatDateYMD(selectedDate), data => {
      setSlots(data || {})
      setLoading(false)
    })
    return unsub
  }, [selectedDate])

  const days = useMemo(() => getMonthGrid(viewMonth.getFullYear(), viewMonth.getMonth()), [viewMonth])
  const slotsList = useMemo(() => Object.values(slots)
    .filter(slot => (slot.time || '').endsWith(':00'))
    .sort((a, b) => (a.time||'').localeCompare(b.time||''))
    .map(slot => ({
      ...slot,
      lunchBlocked:   isBlockedByLunch(slot.time, duration),
      overlapBlocked: slot.available !== false && wouldOverlapTaken(slot.time, duration),
    }))
    .filter(slot => {
      if (!selectedDate || !isSameDay(selectedDate, new Date())) return true
      const [h, m] = (slot.time || '0:0').split(':').map(Number)
      const slotDt = new Date(selectedDate)
      slotDt.setHours(h, m, 0, 0)
      return slotDt > new Date()
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  , [slots, duration, adminSettings, selectedDate])

  const prevMonth = () => setViewMonth(m => new Date(m.getFullYear(), m.getMonth() - 1, 1))
  const nextMonth = () => setViewMonth(m => new Date(m.getFullYear(), m.getMonth() + 1, 1))

  return (
    <div className="pub-screen ps-page">

      {/* HEADER */}
      <header className="pub-bar">
        <div className="pub-bar-row">
          <div className="pub-bar-l">
            <button className="pub-ico" onClick={() => navigate(-1)} aria-label="Назад">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <button className="pub-ico" onClick={() => window.location.reload()} aria-label="Оновити">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="23 4 23 10 17 10"/>
                <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>
              </svg>
            </button>
          </div>
          <div className="pub-bar-title">Juno</div>
          <div className="pub-bar-r">
            <button className="fg-btn fg-btn--primary fg-btn--sm" onClick={() => navigate('/auth')}>Увійти</button>
          </div>
        </div>
      </header>

      <div className="fg-page pub-body">
      <div className="fg-muted fg-center">Онлайн-запис</div>

      {/* 1. ТИП УРОКУ */}
      <div className="section-title">1. Тип запису</div>
      <div className="service-grid">
        <div className={`svc-tile ${serviceType==='school'?'selected':''}`} onClick={() => setServiceType('school')}>
          <div className="ico bk-ico-school"><MetalIcon name="calendar" size={28}/></div>
          <div className="svc-title">Стандарт</div>
          <div className="svc-dur">Повний курс</div>
        </div>
        <div className={`svc-tile ${serviceType==='private'?'selected':''}`} onClick={() => setServiceType('private')}>
          <div className="ico bk-ico-private"><MetalIcon name="user" size={28}/></div>
          <div className="svc-title">Індивідуальний запис</div>
          <div className="svc-dur">Індивідуально</div>
        </div>
      </div>

      {/* 2. ТРИВАЛІСТЬ */}
      <div className="section-title">2. Тривалість</div>
      <div className="dur-switch">
        <button className={`dur-pill ${duration===1?'active':''}`} onClick={() => setDuration(1)}>1 година</button>
        <button className={`dur-pill ${duration===2?'active':''}`} onClick={() => setDuration(2)}>2 години</button>
      </div>

      {/* 3. ДАТА */}
      <div className="section-title">3. Дата</div>
      <div className="cal-card">
        <div className="cal-head">
          <button className="cal-nav-btn" aria-label="Попередній місяць" onClick={prevMonth}>‹</button>
          <div className="cal-month">{getMonthName(viewMonth.getMonth())} {viewMonth.getFullYear()}</div>
          <button className="cal-nav-btn" aria-label="Наступний місяць" onClick={nextMonth}>›</button>
        </div>
        <div className="cal-weekdays">
          {['Пн','Вт','Ср','Чт','Пт','Сб','Нд'].map(d => <div key={d} className="cal-wd">{d}</div>)}
        </div>
        <div className="cal-days">
          {days.map((d, i) => {
            if (!d) return <div key={i} className="cal-day empty" />
            const disabled = isPast(d)
            const isToday = isSameDay(d, today)
            const selected = selectedDate && isSameDay(d, selectedDate)
            const dateStr = formatDateYMD(d)
            const avail = monthAvail[dateStr]
            const dayClass = disabled ? '' :
              avail === undefined ? 'has-slots' :
              avail ? `day-${avail}` : ''
            return (
              <button
                key={i}
                className={`cal-day ${disabled?'disabled':''} ${isToday?'today':''} ${selected?'selected':''} ${dayClass}`}
                onClick={() => !disabled && setSelectedDate(d)}
                disabled={disabled}
              >
                {d.getDate()}
              </button>
            )
          })}
        </div>
      </div>

      {/* 4. ЧАС */}
      {selectedDate && (
        <>
          <div ref={timeSectionRef} className="section-title">
            4. Час ({formatDateLabel(selectedDate)})
          </div>
          {loading ? (
            <div className="pub-spinner-wrap"><div className="spinner" /></div>
          ) : slotsList.length === 0 ? (
            <div className="fg-muted fg-center" style={{ padding: 'var(--sp-6) 0' }}>
              На цю дату немає слотів
            </div>
          ) : (
            <>
              <div className="slots-grid">
                {slotsList.map(slot => {
                  const isUnavailable = slot.available === false || slot.lunchBlocked || slot.overlapBlocked
                  const isSelected = selectedTime === slot.time
                  return (
                    <button
                      key={slot.time}
                      className={`slot ${isUnavailable?'taken':''} ${isSelected?'selected':''}`}
                      onClick={() => !isUnavailable && setSelectedTime(slot.time)}
                      disabled={isUnavailable}
                      title={slot.lunchBlocked ? 'Обідня перерва' : slot.overlapBlocked ? 'Перетин з іншим записом' : undefined}
                    >
                      <div className="slot-time">{slot.time}</div>
                      {slot.lunchBlocked && <div style={{fontSize:'var(--fs-xs)', opacity:0.5}}>обід</div>}
                    </button>
                  )
                })}
              </div>
              <div className="slot-legend">
                <div className="leg-item"><div className="leg-dot free" /> Вільно</div>
                <div className="leg-item"><div className="leg-dot taken" /> Зайнято</div>
              </div>
            </>
          )}
        </>
      )}

      {/* CTA */}
      {selectedTime && (
        <button
          className="fg-btn fg-btn--primary"
          onClick={() => onBook({ serviceType, duration, date: formatDateYMD(selectedDate), time: selectedTime })}
        >
          Записатись на {formatDateYMD(selectedDate).slice(-5).split('-').reverse().join('.')} о {selectedTime} →
        </button>
      )}

      </div>
    </div>
  )
}
