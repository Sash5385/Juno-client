// Публічна сторінка салону /s/{slug}: список майстрів салону з послугами. Клієнт обирає майстра й переходить на його
// посилання запису (/i/{slug майстра}). Дані публічні: salons/{slug}, а профіль і послуги майстра читаються з його
// admin_settings/profile та admin_data/services (читання відкрите — так само, як для лендингу майстра).
import { useState, useEffect } from 'react'
import PhotoViewer from './cabinet/PhotoViewer'
import { DEMO } from '../demo/demoMode'
import { ref, get } from 'firebase/database'
import { db } from '../firebase/config'
import { getInitials } from '../utils/format'
import { salonMasters } from '../salon'
import { APP_VERSION } from '../version.js'
import { CURRENCIES } from '../currency'
import { MetalIcon } from '../MetalIcon'
import './Landing.css'
import { unabbrev } from '../utils/units.js'

const SERVICE_COLORS = {
  green: '#7ed957', yellow: '#f7c948', blue: '#5b9bff', purple: '#c084fc', red: '#ff5a3c',
  teal: '#2dd4bf', pink: '#f472b6', orange: '#fb923c', indigo: '#818cf8', lime: '#a3e635',
}

async function loadMaster(iid) {
  const [profile, services, currency] = await Promise.all([
    get(ref(db, `instructors/${iid}/admin_settings/profile`)).then(s => s.val()).catch(() => null),
    get(ref(db, `instructors/${iid}/admin_data/services`)).then(s => s.val()).catch(() => null),
    get(ref(db, `instructors/${iid}/admin_settings/currency`)).then(s => s.val()).catch(() => null),
  ])
  const list = Array.isArray(services) ? services : Object.values(services || {})
  return {
    iid,
    name: profile?.name || 'Майстер',
    slug: profile?.slug || null,
    photo: profile?.photoUrl || profile?.photo || null,
    works: (profile?.galleryPhotos || []).map(p => p && p.url).filter(Boolean), // фотоколаж майстра = його роботи
    city: profile?.city || '',
    sym: (CURRENCIES.find(c => c[0] === currency) || CURRENCIES[0])[1],
    services: list.filter(s => s && s.active && !s.archived).slice(0, 6).map(s => ({ ...s, name: unabbrev(s.name) })),
  }
}

export default function SalonPage({ slug }) {
  const [state, setState] = useState({ loading: true, salon: null, masters: [] })
  const [viewer, setViewer] = useState(null) // { photos, index, title }

  useEffect(() => {
    let alive = true
    ;(async () => {
      let salon
      let masters = []
      let failed = false
      try {
        salon = (await get(ref(db, `salons/${slug}`))).val()
        if (salon) masters = await Promise.all(salonMasters(salon).map(m => loadMaster(m.iid)))
      } catch { salon = null; failed = true }
      return { salon, masters, failed }
    })().then(r => { if (alive) setState({ loading: false, ...r }) })
    return () => { alive = false }
  }, [slug])

  if (state.loading) return <div className="pub-screen" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}><div className="spinner" /></div>
  if (!state.salon) {
    return (
      <div className="pub-screen" style={{ display: 'flex', alignItems: 'center' }}>
        <div className="fg-page pub-center">
          <MetalIcon name="link" size={48}/>
          <p className="fg-text" style={{ margin: 0 }}>{state.failed ? "Немає зв'язку з сервером. Перевірте інтернет і спробуйте ще раз." : 'Салон не знайдено. Перевірте посилання.'}</p>
          {state.failed && <button className="fg-btn" onClick={() => window.location.reload()}>Спробувати ще раз</button>}
        </div>
      </div>
    )
  }

  return (
    <div className="pub-screen">
      <div className="fg-page pub-body" style={{ paddingTop: 'calc(var(--sp-8) + env(safe-area-inset-top, 0px))' }}>
        <div className="pub-hero">
          <h1 className="fg-title">{state.salon.name}</h1>
          <p className="fg-muted" style={{ margin: 0 }}>Оберіть майстра й запишіться онлайн</p>
        </div>
        {state.masters.map(m => (
          <div key={m.iid} className="fg-card">
            <div className="fg-row">
              {m.photo
                ? <img src={m.photo} alt="" className="pub-avatar" />
                : <MetalIcon square size={56} color="#7e22ce">{getInitials(m.name)}</MetalIcon>}
              <div className="fg-grow">
                <div className="fg-h2 pub-ellipsis">{m.name}</div>
                {m.city && <div className="fg-muted">{m.city}</div>}
              </div>
            </div>
            {m.works.length > 0 && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,minmax(0,1fr))', gap: 6 }}>
                {m.works.slice(0, 4).map((u, i) => (
                  <button key={u} aria-label={`Робота ${i + 1} — ${m.name}`} onClick={() => setViewer({ photos: m.works, index: i, title: m.name })} style={{ position: 'relative', aspectRatio: '1', padding: 0, border: 'none', borderRadius: 10, overflow: 'hidden', cursor: 'zoom-in', background: 'var(--surface)' }}>
                    <img src={u} alt="" loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                    {i === 3 && m.works.length > 4 && <span style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.5)', color: '#fff', fontSize: 15, fontWeight: 800 }}>+{m.works.length - 4}</span>}
                  </button>
                ))}
              </div>
            )}
            {m.services.length > 0 && (
              <div className="pub-chips">
                {m.services.map(s => (
                  <span key={s.id} className="fg-chip pub-chip-svc" style={{ '--c': SERVICE_COLORS[s.colorId] || SERVICE_COLORS.green }}>
                    {s.name}{s.price > 0 ? ` · ${s.price} ${m.sym}` : ''}
                  </span>
                ))}
              </div>
            )}
            <button
              className="fg-btn fg-btn--primary" disabled={!m.slug}
              onClick={() => window.location.assign(DEMO
                ? `${import.meta.env.BASE_URL}${window.location.search}` // демо: усі майстри ведуть у демо-кабінет (/i/{slug} у демо не резолвиться — був білий екран)
                : `${import.meta.env.BASE_URL}i/${encodeURIComponent(m.slug)}`)}
            >{m.slug ? 'Записатись' : 'Скоро'}</button>
          </div>
        ))}
        <div className="pub-foot">Juno · {APP_VERSION}</div>
        {viewer && <PhotoViewer {...viewer} onClose={() => setViewer(null)} />}
      </div>
    </div>
  )
}
