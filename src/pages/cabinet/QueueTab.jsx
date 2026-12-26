import { useState, useEffect } from 'react'
import { subscribeMasters, subscribeUserQueue, leaveQueue, claimQueueOffer, declineQueueOffer } from '../../firebase/db'
import { formatDateLabel, parseYMD } from '../../utils/date'
import { useToast } from '../../hooks/useToast'
import './NotifTab.css'
import { salonMs, salonNow } from '../../tz'
import { plural } from '../../utils/units.js'
import { MetalIcon } from '../../MetalIcon'

function formatSlotDate(dateStr) {
  try {
    const today = salonNow(); today.setHours(0,0,0,0)
    const d = parseYMD(dateStr)
    d.setHours(0,0,0,0)
    const diff = Math.round((d - today) / 86400000)
    if (diff === 0) return 'Сьогодні'
    if (diff === 1) return 'Завтра'
    return formatDateLabel(d)
  } catch { return dateStr }
}

export default function QueueTab({ user, profile }) {
  const { showToast, ToastEl } = useToast()
  const [slots, setSlots] = useState(null)
  const [leaving, setLeaving] = useState(null)
  const [accepting, setAccepting] = useState(null)
  const [declining, setDeclining] = useState(null)
  const [masters, setMasters] = useState([]) // салон: до якого майстра черга
  useEffect(() => subscribeMasters(setMasters), [])
  const masterName = (slot) => masters.length > 1 ? masters.find(m => (slot.master ? m.id === slot.master : m.owner))?.name : null

  useEffect(() => {
    if (!user?.uid) return
    return subscribeUserQueue(user.uid, setSlots)
  }, [user?.uid])

  const handleLeave = async (slot) => {
    setLeaving(slot.slotKey)
    try {
      await leaveQueue(user.uid, slot.date, slot.time, slot.master || null)
    } catch (e) {
      showToast('Помилка: ' + e.message)
    } finally {
      setLeaving(null)
    }
  }

  const handleAccept = async (slot) => {
    setAccepting(slot.slotKey)
    try {
      await claimQueueOffer(user.uid, slot.slotKey, { date: slot.date, time: slot.time }, profile)
      showToast('✓ Запис заброньовано!', 'success')
    } catch (e) {
      showToast('Помилка: ' + e.message)
    } finally {
      setAccepting(null)
    }
  }

  const handleDecline = async (slot) => {
    setDeclining(slot.slotKey)
    try {
      await declineQueueOffer(user.uid, slot.slotKey, slot.date, slot.time)
    } catch (e) {
      showToast('Помилка: ' + e.message)
    } finally {
      setDeclining(null)
    }
  }

  if (slots === null) {
    return <div className="cab-loading"><div className="spinner" /></div>
  }

  const active = slots.filter(s => s.status !== 'booked' && s.status !== 'declined' && s.status !== 'archived' && salonMs(s.date, s.time) > Date.now())

  if (active.length === 0) {
    return (
      <div className="fg-card empty-state">
        <div className="empty-state-emoji"><MetalIcon name="hourglass" size={48}/></div>
        <div className="empty-state-title">Черга порожня</div>
        <div className="empty-state-desc">
          Коли слот зайнятий — натисніть на нього<br/>і станьте у чергу. Ми повідомимо, коли місце звільниться.
        </div>
      </div>
    )
  }

  return (
    <div className="cab-list">
      <div className="fg-label">
        {`Ви стоїте у черзі на ${active.length} ${plural(active.length, ['слот', 'слоти', 'слотів'])}`}
      </div>

      {active.map(slot => {
        const isOffered  = slot.status === 'offered'
        const isLeaving  = leaving  === slot.slotKey
        const isAccepting = accepting === slot.slotKey
        const isDeclining = declining === slot.slotKey
        const busy = isLeaving || isAccepting || isDeclining
        return (
          <div key={slot.slotKey} className="fg-card">
            <div className="fg-row">
              <div className="fg-grow">
                <div className="fg-h2">{formatSlotDate(slot.date)}</div>
                {(slot.serviceName || masterName(slot)) && <div className="fg-muted">{[slot.serviceName, masterName(slot)].filter(Boolean).join(' · ')}</div>}
                <div className="fg-muted">
                  {`${slot.time}${(() => { try { const d = parseYMD(slot.date); const diff = Math.round((d.setHours(0,0,0,0) - salonNow().setHours(0,0,0,0)) / 86400000); return diff <= 1 ? ` · ${formatDateLabel(parseYMD(slot.date))}` : '' } catch { return '' } })()}`}
                </div>
              </div>
              {isOffered ? (
                <div className="booking-status status-confirmed"><span style={{display:'inline-flex',alignItems:'center',gap:5}}><MetalIcon name="sparkle" size={16}/>Запрошено</span></div>
              ) : (
                <div className="booking-status status-pending">Очікую</div>
              )}
            </div>

            {!isOffered && (
              <div className="fg-muted">
                Щойно місце звільниться — надішлемо сповіщення. На запис буде 30 хвилин.
              </div>
            )}
            {isOffered && (
              <div className="fg-muted">
                Місце звільнилось для вас. Прийміть запрошення протягом 30 хвилин — потім його отримає наступний у черзі.
              </div>
            )}
            {isOffered ? (
              <div className="fg-grid-2">
                <button className="fg-btn fg-btn--primary" onClick={() => handleAccept(slot)} disabled={busy}>
                  {isAccepting ? 'Бронюю...' : '✓ Прийняти'}
                </button>
                <button className="fg-btn fg-btn--danger" onClick={() => handleDecline(slot)} disabled={busy}>
                  {isDeclining ? 'Відхиляю...' : '✕ Відхилити'}
                </button>
              </div>
            ) : (
              <button className="fg-btn" onClick={() => handleLeave(slot)} disabled={isLeaving}>
                {isLeaving ? 'Виходжу...' : 'Вийти з черги'}
              </button>
            )}
          </div>
        )
      })}
      {ToastEl}
    </div>
  )
}
