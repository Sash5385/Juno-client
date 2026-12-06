import Hint from './Hint'
// Показується замість форми запису, коли підписка майстра не оплачена (режим читання)
export default function BookingPaused() {
  return (
    <div className="fg-card fg-center">
      <div style={{ fontSize:'var(--fs-2xl)' }}>⏸️</div>
      <Hint tone="warn">Запис тимчасово недоступний</Hint>
      <div className="fg-muted">
        Майстер зараз не приймає нові записи. Ваші заплановані записи можна переглянути у вкладці «Мої записи».
        За потреби зв'яжіться з майстром.
      </div>
    </div>
  )
}
