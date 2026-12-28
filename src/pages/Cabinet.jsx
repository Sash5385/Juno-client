import { useState, useEffect, useMemo, useRef, useContext, lazy, Suspense } from 'react'
import LangButton from '../i18n/LangButton'
import { useLocation, useNavigate } from 'react-router-dom'
import { useTheme } from '../hooks/useTheme'
import { useToast } from '../hooks/useToast'
import { useBookings } from '../hooks/useBookings'
import { useChatThreads } from '../hooks/useChatThreads'
import { useBackClose } from '../hooks/useBackButton'
import { subscribeQueueOffers, claimQueueOffer, declineQueueOffer, subscribeDirectUnread, subscribeNotifications, subscribeUserQueue } from '../firebase/db'

import BookTab from './cabinet/BookTab'
import BookingPaused from './cabinet/BookingPaused'
import { LicenseContext } from '../hooks/useLicense'
import { usePlanFeature } from '../hooks/usePlanFeature'
const BookingsTab = lazy(() => import('./cabinet/BookingsTab'))
const ProgressTab = lazy(() => import('./cabinet/ProgressTab'))
const ProfileTab = lazy(() => import('./cabinet/ProfileTab'))
const ChatTab = lazy(() => import('./cabinet/ChatTab'))
const NotifTab = lazy(() => import('./cabinet/NotifTab'))
const QueueTab = lazy(() => import('./cabinet/QueueTab'))

import { formatDateLabel, parseYMD } from '../utils/date'
import { useMosaicSwitch, MosaicOverlay } from '../mosaic'
import './Cabinet.css'
import { MetalIcon } from '../MetalIcon'
import { useFeedbackReplies } from '../feedbackReplies'
import { minutesText } from '../utils/units.js'
import { salonMs } from '../tz'

const TAB_COMPONENT_KEYS = ['book', 'bookings', 'progress', 'queue', 'chat', 'notifications', 'profile']

const TITLES = {
  book: 'Запис',
  bookings: 'Мої записи',
  progress: 'Прогрес',
  queue: 'Черга',
  chat: 'Чат',
  notifications: 'Події',
  profile: 'Профіль'
}

export default function Cabinet({ user, profile, onProfileUpdate }) {
  const { readOnly: licenseReadOnly } = useContext(LicenseContext)
  useTheme() // завжди темна тема; перемикача немає
  const { showToast, ToastEl } = useToast()
  const loc = useLocation()
  const nav = useNavigate()
  const calOk = usePlanFeature('clientCalendar') === true
  const bookingsData = useBookings(user?.uid, profile)

  // Визначаємо активну вкладку з URL
  const path = loc.pathname.replace('/cabinet', '').replace('/', '')
  const activeTab = path || 'book'
  const [displayedTab, mosaicPhase] = useMosaicSwitch(activeTab, 0.5)

  // Невідомий шлях під /cabinet/* (раніше — <Route path="*" element={<Navigate .../>}/>)
  useEffect(() => {
    if (!TAB_COMPONENT_KEYS.includes(activeTab)) nav('/cabinet', { replace: true })
  }, [activeTab])

  // Параметри з push-сповіщення: ?date=2026-06-06&time=12:00
  const notifParams = useMemo(() => {
    const p = new URLSearchParams(loc.search)
    const date = p.get('date')
    const time = p.get('time')
    const master = p.get('master')
    return date ? { date, time, master } : null
  }, [loc.search])

  const [userQueue, setUserQueue] = useState([])
  const [queueOffers, setQueueOffers] = useState({})
  const [selectedOffer, setSelectedOffer] = useState(null)
  const [, setOfferTick] = useState(0) // оновлення лічильника «ще N хв» на банері черги
  useEffect(() => {
    if (!Object.keys(queueOffers || {}).length) return
    const t = setInterval(() => setOfferTick(n => n + 1), 30000)
    return () => clearInterval(t)
  }, [queueOffers])
  useBackClose(!!selectedOffer, () => setSelectedOffer(null))
  const [offerSubmitting, setOfferSubmitting] = useState(false)
  const [unreadSalon, setUnreadSalon] = useState(0)
  // Треди з майстрами салону: непрочитані по тредах; у дзвіночку й на вкладці — сума з тредом «Салон»
  const chatThreads = useChatThreads(user?.uid, bookingsData.bookings, bookingsData.loading)
  const unreadChat = unreadSalon + chatThreads.total

  const lsKey = user?.uid ? `lastSeenBookingsTs_${user.uid}` : null
  const [lastSeenTs, setLastSeenTs] = useState(() =>
    lsKey ? Number(localStorage.getItem(lsKey) || 0) : 0
  )

  const notifLsKey = user?.uid ? `lastSeenNotifTs_${user.uid}` : null
  const [lastSeenNotifTs, setLastSeenNotifTs] = useState(() =>
    notifLsKey ? Number(localStorage.getItem(notifLsKey) || 0) : 0
  )
  const [allNotifs, setAllNotifs] = useState([])

  const newBookings = useMemo(
    () => bookingsData.upcoming.filter(b => (b.createdAt || 0) > lastSeenTs).length,
    [bookingsData.upcoming, lastSeenTs]
  )

  const unreadReplies = useFeedbackReplies(user?.uid).filter(r => !r.read).length // відповіді команди Juno на звернення
  const unreadNotifs = useMemo(
    () => allNotifs.filter(n => (n.ts || 0) > lastSeenNotifTs).length,
    [allNotifs, lastSeenNotifTs]
  )


  const markBookingsSeen = () => {
    if (!lsKey) return
    const now = Date.now()
    localStorage.setItem(lsKey, now)
    setLastSeenTs(now)
  }

  // Відкрили «Записи» напряму (з push або після гостьового запису) — позначка «нове» теж гасне
  useEffect(() => { if (activeTab === 'bookings') markBookingsSeen() }, [activeTab, bookingsData.bookings]) // eslint-disable-line react-hooks/exhaustive-deps

  const markNotifsSeen = () => {
    if (!notifLsKey) return
    const now = Date.now()
    localStorage.setItem(notifLsKey, now)
    setLastSeenNotifTs(now)
  }

  useEffect(() => {
    if (!user?.uid) return
    return subscribeDirectUnread(user.uid, setUnreadSalon)
  }, [user?.uid])

  useEffect(() => {
    if (!user?.uid) return
    return subscribeNotifications(user.uid, setAllNotifs)
  }, [user?.uid])

  useEffect(() => {
    if (!user?.uid) return
    return subscribeUserQueue(user.uid, slots => {
      setUserQueue(slots.filter(s => s.status !== 'booked' && s.status !== 'declined' && s.status !== 'archived' && salonMs(s.date, s.time) > Date.now()))
    })
  }, [user?.uid])

  useEffect(() => {
    if (!user?.uid) return
    return subscribeQueueOffers(user.uid, offers => {
      const now = Date.now()
      const valid = Object.fromEntries(
        Object.entries(offers).filter(([, o]) => o.until > now)
      )
      setQueueOffers(valid)
    })
  }, [user?.uid])

  const handleClaimOffer = async () => {
    if (!selectedOffer || !user?.uid) return
    setOfferSubmitting(true)
    try {
      await claimQueueOffer(user.uid, selectedOffer.slotKey, selectedOffer.offer, profile)
      setSelectedOffer(null)
    } catch (e) {
      showToast('Помилка: ' + e.message)
    } finally {
      setOfferSubmitting(false)
    }
  }

  const handleDeclineOffer = async () => {
    if (!selectedOffer || !user?.uid) return
    setOfferSubmitting(true)
    try {
      await declineQueueOffer(user.uid, selectedOffer.slotKey, selectedOffer.offer.date, selectedOffer.offer.time)
      setSelectedOffer(null)
    } catch (e) {
      showToast('Помилка: ' + e.message)
    } finally {
      setOfferSubmitting(false)
    }
  }

  const switchTab = (tab) => {
    if (tab === 'bookings') markBookingsSeen()
    nav(`/cabinet/${tab === 'book' ? '' : tab}`)
    window.scrollTo(0, 0)
  }

  // Свайп вліво/вправо для перемикання вкладок (той самий порядок, що й у нижній навігації)
  const SWIPE_TABS = ['bookings', 'queue', 'book', 'chat', 'notifications']
  const touchStartRef = useRef(null)
  const handleContentTouchStart = (e) => {
    const t = e.touches[0]
    touchStartRef.current = { x: t.clientX, y: t.clientY }
  }
  const handleContentTouchEnd = (e) => {
    const start = touchStartRef.current
    touchStartRef.current = null
    if (!start) return
    const t = e.changedTouches[0]
    const dx = t.clientX - start.x
    const dy = t.clientY - start.y
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return
    const idx = SWIPE_TABS.indexOf(activeTab)
    if (idx === -1) return
    if (dx < 0 && idx < SWIPE_TABS.length - 1) switchTab(SWIPE_TABS[idx + 1])
    else if (dx > 0 && idx > 0) switchTab(SWIPE_TABS[idx - 1])
  }


  return (
    <div className="cabinet-page">

      {/* TOP BAR */}
      <header className="cab-topbar">
        <div className="cab-nav-group">
          <button className="cab-icon-btn cab-ic-home" onClick={() => nav('/home')} aria-label="На головну">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 9.5L12 3l9 6.5V20a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9.5z"/><polyline points="9 21 9 12 15 12 15 21"/></svg>
          </button>
          <LangButton className="cab-icon-btn" />
        </div>
        <div className="cab-title">{TITLES[activeTab] || 'Кабінет'}</div>
        <div className="cab-actions">
          <button className={`cab-icon-btn cab-ic-profile${activeTab === 'profile' ? ' cab-ic-active' : ''}`} onClick={() => switchTab('profile')} aria-label="Профіль">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/></svg>
            {unreadReplies > 0 && <span className="badge">{unreadReplies}</span>}
          </button>
        </div>
      </header>

      {/* QUEUE OFFER BANNERS */}
      {Object.entries(queueOffers).filter(([, o]) => o.until > Date.now()).map(([slotKey, offer]) => {
        const minsLeft = Math.max(0, Math.round((offer.until - Date.now()) / 60000))
        return (
          <div key={slotKey} className="cab-offer" onClick={() => setSelectedOffer({ slotKey, offer })}>
            <MetalIcon name="sparkle" size={26}/>
            <div className="fg-grow">
              <div className="cab-offer-title">Слот зарезервовано для вас!</div>
              <div className="fg-muted">
                {`${offer.date ? formatDateLabel(parseYMD(offer.date)) : ''} о ${offer.time} · ще ${minutesText(minsLeft)}`}
              </div>
            </div>
            <div className="cab-offer-cta">Підтвердити →</div>
          </div>
        )
      })}

      {/* CONTENT */}
      <div
        className={`cab-content${displayedTab === 'chat' ? ' cab-content--chat' : ''}`}
        onTouchStart={handleContentTouchStart}
        onTouchEnd={handleContentTouchEnd}
      >
        <div className={`fade-up cab-page${displayedTab === 'chat' ? ' cab-page--chat' : ''}`} key={displayedTab}>
          <Suspense fallback={<div className="cab-loading"><div className="spinner"/></div>}>
          {displayedTab === 'book' && (licenseReadOnly ? <BookingPaused /> : <BookTab user={user} profile={profile} bookingsData={bookingsData} notifParams={notifParams} onOpenBookings={() => switchTab('bookings')} />)}
          {displayedTab === 'bookings' && <BookingsTab user={user} profile={profile} bookingsData={bookingsData} onOpenCalendar={calOk ? () => nav('/cabinet/profile#calendar') : undefined} />}
          {displayedTab === 'progress' && <ProgressTab user={user} profile={profile} bookingsData={bookingsData} />}
          {displayedTab === 'queue' && <QueueTab user={user} profile={profile} />}
          {displayedTab === 'chat' && <ChatTab user={user} profile={profile} threads={chatThreads} unreadSalon={unreadSalon} />}
          {displayedTab === 'notifications' && <NotifTab user={user} onSeen={markNotifsSeen} />}
          {displayedTab === 'profile' && <ProfileTab user={user} profile={profile} bookingsData={bookingsData} onProfileUpdate={onProfileUpdate} />}
          </Suspense>
        </div>
        <MosaicOverlay phase={mosaicPhase} tileColor="var(--bg-deep)" speed={0.5}/>
      </div>

      {/* BOTTOM NAV */}
      <nav className="botnav">
        <div className="botnav-inner">
        <button className={`botnav-btn ${activeTab === 'bookings' ? 'active' : ''}`} onClick={() => switchTab('bookings')}>
          <div className="botnav-ico">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <line x1="8" y1="6" x2="21" y2="6"/>
              <line x1="8" y1="12" x2="21" y2="12"/>
              <line x1="8" y1="18" x2="21" y2="18"/>
              <circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>
            </svg>
          </div>
          <div className="botnav-lbl" data-menu="">Мої записи</div>
          {newBookings > 0 && (
            <div className="botnav-badge">{newBookings}</div>
          )}
        </button>
        <button className={`botnav-btn ${activeTab === 'queue' ? 'active' : ''}`} onClick={() => switchTab('queue')}>
          <div className="botnav-ico">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="9"/>
              <polyline points="12 7 12 12 15 14"/>
            </svg>
          </div>
          <div className="botnav-lbl" data-menu="">Черга</div>
          {userQueue.length > 0 && (
            <div className="botnav-badge">{userQueue.length}</div>
          )}
        </button>
        <div className="botnav-fab-slot">
          <button className="botnav-fab" onClick={() => switchTab('book')} aria-label="Записатись">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <rect x="3" y="5" width="18" height="16" rx="2"/>
              <path d="M8 3v4M16 3v4M3 10h18"/>
            </svg>
          </button>
          <span className={`botnav-lbl botnav-fab-lbl${activeTab === 'book' ? ' on' : ''}`}>Запис</span>
        </div>
        <button className={`botnav-btn ${activeTab === 'chat' ? 'active' : ''}`} onClick={() => switchTab('chat')}>
          <div className="botnav-ico">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
            </svg>
          </div>
          <div className="botnav-lbl" data-menu="">Чат</div>
          {unreadChat > 0 && (
            <div className="botnav-badge">{unreadChat}</div>
          )}
        </button>
        <button className={`botnav-btn ${activeTab === 'notifications' ? 'active' : ''}`} onClick={() => { markNotifsSeen(); switchTab('notifications') }}>
          <div className="botnav-ico">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0"/>
            </svg>
          </div>
          <div className="botnav-lbl" data-menu="">Події</div>
          {unreadNotifs > 0 && (
            <div className="botnav-badge">{unreadNotifs}</div>
          )}
        </button>
        </div>
      </nav>

      {selectedOffer && (() => {
        const { offer } = selectedOffer
        const minsLeft = Math.max(0, Math.round((offer.until - Date.now()) / 60000))
        const dateLabel = formatDateLabel(new Date(offer.date + 'T12:00:00'))
        return (
          <div className="cab-sheet-bd" onClick={e => e.target === e.currentTarget && setSelectedOffer(null)}>
            <div className="cab-sheet">
              <button type="button" className="cab-sheet-x" aria-label="Закрити" onClick={() => setSelectedOffer(null)}>✕</button>
              <div className="cab-sheet-ico"><MetalIcon name="sparkle" size={44}/></div>
              <div className="fg-h2 fg-center">Слот зарезервовано!</div>
              <div className="fg-muted fg-center">Підтвердіть запис або відмовтесь від слоту</div>
              <div className="fg-card cab-sheet-rows">
                {[
                  ['Дата', dateLabel],
                  ['Час', offer.time],
                  ['Залишилось', minutesText(minsLeft)],
                ].map(([lbl, val]) => (
                  <div key={lbl} className="cab-sheet-row">
                    <span className="fg-muted">{lbl}</span>
                    <span className={`fg-text cab-sheet-val${lbl === 'Залишилось' ? ' gold' : ''}`}>{val}</span>
                  </div>
                ))}
              </div>
              <div className="fg-grid-2">
                <button className="fg-btn fg-btn--danger" onClick={handleDeclineOffer} disabled={offerSubmitting}>Відмовитись</button>
                <button className="fg-btn fg-btn--primary" onClick={handleClaimOffer} disabled={offerSubmitting}>{offerSubmitting ? '...' : '✓ Записатись'}</button>
              </div>
            </div>
          </div>
        )
      })()}

      {ToastEl}
    </div>
  )
}
