import { useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

// Перегляд фото на весь екран: свайп / стрілки / клавіші ← →, Esc або тап по фону — закрити
export default function PhotoViewer({ photos, index = 0, title, onClose }) {
  const [i, setI] = useState(index)
  const x0 = useRef(null)
  const n = photos.length
  const go = (d) => setI(v => (v + d + n) % n)
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') { e.preventDefault(); onClose() } else if (e.key === 'ArrowRight') go(1); else if (e.key === 'ArrowLeft') go(-1) }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })
  const arrow = (side) => ({
    position: 'absolute', top: '50%', [side]: 10, transform: 'translateY(-50%)', width: 44, height: 44, borderRadius: '50%', border: 'none',
    background: 'rgba(255,255,255,0.14)', color: '#fff', fontSize: 22, cursor: 'pointer',
  })
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={title || 'Фото'} onClick={onClose}
      onTouchStart={(e) => { x0.current = e.touches[0].clientX }}
      onTouchEnd={(e) => { if (x0.current == null) return; const dx = e.changedTouches[0].clientX - x0.current; x0.current = null; if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1) }}
      style={{ position: 'fixed', inset: 0, zIndex: 3000, background: 'rgba(0,0,0,0.92)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <img src={photos[i]} alt="" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '100%', maxHeight: '86dvh', objectFit: 'contain', userSelect: 'none' }} />
      <div style={{ position: 'absolute', top: 'calc(12px + env(safe-area-inset-top, 0px))', left: 16, right: 64, color: '#fff', fontSize: 14, fontWeight: 700 }}>
        {title}{n > 1 && <span style={{ opacity: 0.6, fontWeight: 500 }}> · {i + 1} / {n}</span>}
      </div>
      <button aria-label="Закрити" onClick={onClose} style={{ position: 'absolute', top: 'calc(6px + env(safe-area-inset-top, 0px))', right: 10, width: 44, height: 44, borderRadius: '50%', border: 'none', background: 'rgba(255,255,255,0.14)', color: '#fff', fontSize: 18, cursor: 'pointer' }}>✕</button>
      {n > 1 && <>
        <button aria-label="Попереднє фото" onClick={(e) => { e.stopPropagation(); go(-1) }} style={arrow('left')}>‹</button>
        <button aria-label="Наступне фото" onClick={(e) => { e.stopPropagation(); go(1) }} style={arrow('right')}>›</button>
      </>}
    </div>,
    document.body,
  )
}
