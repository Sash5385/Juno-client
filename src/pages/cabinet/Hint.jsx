import { MetalIcon } from '../../MetalIcon'
// Пояснювальний надпис на всю ширину в «бульбашці» з іконкою «i» (метал + глянець).
// tone="warn" — жовта «бульбашка» зі знаком «!» для попереджень.
export default function Hint({ children, style = {}, tone }) {
  const warn = tone === 'warn'
  return (
    <div style={{
      width: '100%', boxSizing: 'border-box', display: 'flex', alignItems: 'flex-start', gap: 'var(--sp-3)',
      padding: 'var(--sp-3)', borderRadius: 'var(--r-md)', fontSize:'var(--fs-sm)', lineHeight: 'var(--lh)', color: 'var(--dim)', textAlign: 'left',
      background: warn ? 'color-mix(in srgb, var(--gold) 10%, transparent)' : 'var(--glass)',
      border: warn ? '1px solid color-mix(in srgb, var(--gold) 40%, transparent)' : '1px solid var(--glass-bd)',
      ...style,
    }}>
      <MetalIcon name={warn ? 'warn' : 'info'} size={22} square/>
      <div style={{ flex: 1, minWidth: 0, paddingTop: 2 }}>{children}</div>
    </div>
  )
}
