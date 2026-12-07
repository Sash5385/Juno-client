// Легенда кольорів днів у календарі запису/перенесення: вільно / мало місць / зайнято
const dot = (c) => ({ width: 9, height: 9, borderRadius: '50%', background: c, display: 'inline-block', flexShrink: 0 })
export default function CalLegend() {
  const item = { display: 'inline-flex', alignItems: 'center', gap: 5 }
  return (
    <div style={{ display: 'flex', justifyContent: 'center', flexWrap: 'wrap', gap: '4px 14px', marginTop: 'var(--sp-3)', fontSize:'var(--fs-xs)', color: 'var(--dim)' }}>
      <span style={item}><span style={dot('var(--fg-free)')} />Вільно</span>
      <span style={item}><span style={dot('var(--fg-part)')} />Мало місць</span>
      <span style={item}><span style={dot('var(--fg-full)')} />Зайнято</span>
    </div>
  )
}
