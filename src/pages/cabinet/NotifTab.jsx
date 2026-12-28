import { useState, useEffect, useRef } from 'react'
import { MetalIcon } from '../../MetalIcon'
import { subscribeNotifications, clearNotification, clearAllNotifications } from '../../firebase/db'
import { subscribeTelegramBot, subscribeTelegramLink, newTelegramCode, saveTelegramCode, unlinkTelegram } from '../../firebase/telegram'
import { DEMO } from '../../demo/demoMode'
import { usePlanFeature } from '../../hooks/usePlanFeature'
import ConfirmDialog from './ConfirmDialog'
import './NotifTab.css'

// Емодзі на краях заголовка (з пуш-текстів) — прибираємо при показі: тип уже показує MetalIcon зліва
const cleanTitle = (s) => String(s || '').replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u, '').replace(/[\s\p{Extended_Pictographic}\uFE0F\u200D]+$/u, '')

function fmtTs(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  const today = new Date();
  const isToday = d.toDateString() === today.toDateString();
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
  const isYesterday = d.toDateString() === yesterday.toDateString();
  const time = `${p(d.getHours())}:${p(d.getMinutes())}`;
  if (isToday) return time;
  if (isYesterday) return `вчора ${time}`;
  return `${p(d.getDate())}.${p(d.getMonth()+1)} ${time}`;
}

const ACC_COLOR = { green:'#2f9e44', red:'#d92d2d', gold:'#b7860b', blue:'#2563eb', dim:'#64748b' }

const TYPE_META = {
  booking_confirmed:   { icon: 'check', label: 'Підтверджено', accent: 'green' },
  booking_cancelled:   { icon: 'cross', label: 'Скасовано',    accent: 'red'   },
  booking_noshow:      { icon: 'warn', label: 'Пропущено',    accent: 'red'   },
  booking_rescheduled: { icon: 'swap', label: 'Перенесено',   accent: 'gold'  },
  queue_offer:         { icon: 'star', label: 'Черга',        accent: 'blue'  },
  slot_freed:          { icon: 'car', label: 'Слот вільний', accent: 'blue'  },
  admin_message:       { icon: 'speak', label: 'Від майстра', accent: 'blue' },
  lesson_reminder_day: { icon: 'calendar', label: 'Завтра запис', accent: 'gold'  },
  reminder:            { icon: 'bell', label: 'Нагадування', accent: 'gold'  },
  badge:               { icon: 'medal', label: 'Заохочення',      accent: 'gold'  },
  system:              { icon: 'bell', label: 'Системне',     accent: 'dim'   },
}

// Картка «Нагадування в Telegram»: бот не налаштований (немає tg_bot/username), тариф майстра без бота або демо — не показуємо
function TelegramCard({ uid }) {
  const [bot, setBot] = useState(null)
  const [link, setLink] = useState(null)
  const [code, setCode] = useState(newTelegramCode)
  useEffect(() => (DEMO ? undefined : subscribeTelegramBot(setBot)), [])
  useEffect(() => (DEMO || !uid ? undefined : subscribeTelegramLink(uid, setLink)), [uid])
  const tgOk = usePlanFeature('tgbot')
  if (DEMO || !bot || !uid || tgOk !== true) return null
  if (link?.chatId) return (
    <div className="notif-card notif-accent-green notif-tg">
      <div className="notif-left"><MetalIcon name="check" size={38} square color={ACC_COLOR.green}/></div>
      <div className="notif-body">
        <div className="notif-title">Telegram підключено</div>
        <div className="notif-text">Нагадування про записи надходять у Telegram</div>
      </div>
      <button className="notif-tg-btn notif-tg-off" onClick={() => unlinkTelegram(uid).catch(() => {})}>Відключити</button>
    </div>
  )
  // Код пишемо в момент натискання (без await — посилання відкривається одразу, бот отримає /start за кілька секунд)
  const onConnect = () => { saveTelegramCode(uid, code).catch(() => {}); setTimeout(() => setCode(newTelegramCode()), 1000) }
  return (
    <div className="notif-card notif-accent-blue notif-tg">
      <div className="notif-left"><MetalIcon name="bell" size={38} square color={ACC_COLOR.blue}/></div>
      <div className="notif-body">
        <div className="notif-title">Нагадування в Telegram</div>
        <div className="notif-text">Отримуйте нагадування про записи в Telegram — надійніше за push</div>
      </div>
      <a className="notif-tg-btn" href={`https://t.me/${bot}?start=${code}`} target="_blank" rel="noopener noreferrer" onClick={onConnect}>Підключити</a>
    </div>
  )
}

// Дозвіл на сповіщення: iPhone (ярлик на екрані), Safari і Firefox питають його лише після натискання кнопки
function PushCard({ uid }) {
  const read = () => (!DEMO && 'Notification' in window ? Notification.permission : 'granted')
  const [perm, setPerm] = useState(read)
  const push = useRef(null)
  useEffect(() => { if (perm === 'default') import('../../firebase/push').then(m => { push.current = m }).catch(() => {}) }, [perm]) // заздалегідь: запит має йти одразу з натискання
  if (!uid || perm === 'granted') return null
  return (
    <div className="notif-card notif-accent-gold notif-tg">
      <div className="notif-left"><MetalIcon name="bell" size={38} square color={ACC_COLOR.gold}/></div>
      <div className="notif-body">
        <div className="notif-title">Сповіщення вимкнено</div>
        <div className="notif-text">{perm === 'denied' ? 'Дозвольте сповіщення для цього сайту в налаштуваннях браузера' : 'Дізнавайтесь одразу про підтвердження й перенесення запису'}</div>
      </div>
      {perm === 'default' && <button className="notif-tg-btn" onClick={() => push.current?.requestNotificationPermission(uid).finally(() => setPerm(read()))}>Увімкнути</button>}
    </div>
  )
}

export default function NotifTab({ user, onSeen }) {
  const [notifications, setNotifications] = useState([])
  const [clearOpen, setClearOpen] = useState(false)

  useEffect(() => {
    if (!user?.uid) return
    return subscribeNotifications(user.uid, items => {
      setNotifications(items)
    })
  }, [user?.uid])

  useEffect(() => {
    if (notifications.length > 0) onSeen?.()
  }, [notifications])

  return (
    <div className="notif-tab">
      <PushCard uid={user?.uid}/>
      <TelegramCard uid={user?.uid}/>
      {notifications.length === 0 && (
        <div className="notif-empty">
          <div className="notif-empty-icon"><MetalIcon name="bell" size={56}/></div>
          <div className="notif-empty-title">Немає сповіщень</div>
          <div className="notif-empty-sub">Тут з'являться сповіщення про записи</div>
        </div>
      )}
      {notifications.length > 0 && (
        <div className="notif-toolbar">
          <button className="notif-clear-all" onClick={() => setClearOpen(true)}>
            Очистити всі
          </button>
        </div>
      )}
      <div className="notif-list">
        {notifications.map(n => {
          const meta = TYPE_META[n.type] || TYPE_META.system
          return (
            <div key={n.id} className={`notif-card notif-accent-${meta.accent}`}>
              <div className="notif-left">
                <MetalIcon name={meta.icon} size={38} square color={ACC_COLOR[meta.accent] || ACC_COLOR.dim}/>
              </div>
              <div className="notif-body">
                <div className="notif-header">
                  <span className="notif-title">{cleanTitle(n.title)}</span>
                </div>
                {/* Текст уже мовою клієнта (сервер перекладає шаблон майстра) — DOM-переклад лише псував би його частинами */}
                {n.body && <div className="notif-text" data-no-i18n data-notrans>{n.body}</div>}
                <div className="notif-time">{n.date ? `${n.date} · ${n.time}` : fmtTs(n.ts)}</div>
              </div>
              <button className="notif-dismiss" onClick={() => clearNotification(user.uid, n.id)} aria-label="Видалити">✕</button>
            </div>
          )
        })}
      </div>
      <ConfirmDialog
        open={clearOpen} title="Очистити всі сповіщення?" confirmLabel="Очистити" danger
        onConfirm={() => { setClearOpen(false); clearAllNotifications(user.uid) }} onCancel={() => setClearOpen(false)}
      />
    </div>
  )
}
