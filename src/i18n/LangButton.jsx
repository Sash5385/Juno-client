import { LANGS, LANG_NAMES, getLang, setLang } from './index.js'

// Компактна кнопка мови для шапки: код мови + невидимий нативний select поверх
export default function LangButton({ className = '' }) {
  const cur = getLang()
  return (
    <span className={className} data-no-i18n style={{ position: 'relative', fontSize: 13, fontWeight: 700, letterSpacing: '.3px' }}>
      {cur === 'uk' ? 'UA' : cur.toUpperCase()}
      <select
        aria-label="Language"
        value={cur}
        onChange={(e) => setLang(e.target.value)}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0, cursor: 'pointer', fontSize: 16 }}
      >
        {LANGS.map((l) => <option key={l} value={l}>{LANG_NAMES[l]}</option>)}
      </select>
    </span>
  )
}
