import { useMemo } from "react";
import "./ProgressTab.css";
import { money } from '../../currency'
import { salonNow } from '../../tz'
import { debtOf, lessonEndMs } from '../../hooks/useBookings'
import { MetalIcon } from '../../MetalIcon'
import { plural, BOOKINGS } from '../../utils/units.js'

export default function ProgressTab({ user, profile, bookingsData }) {
  const { bookings } = bookingsData || { bookings: [] };

  const completed = useMemo(
    () => bookings.filter(b => b.status === "confirmed" && lessonEndMs(b) <= Date.now()),
    [bookings]
  );

  const totalLessons = completed.length;
  const schoolLessons = completed.filter(b => b.serviceType === "school").length;
  const privateLessons = completed.filter(b => b.serviceType === "private").length;
  const noShowCount = useMemo(() => bookings.filter(b => b.status === 'noshow').length, [bookings]);
  const attendanceRate = totalLessons + noShowCount > 2
    ? Math.round(totalLessons / (totalLessons + noShowCount) * 100)
    : null;
  const totalSpent = useMemo(() => completed.filter(b => b.isPaid && (b.manualPrice ?? b.price) > 0).reduce((s, b) => s + (Number(b.manualPrice ?? b.price) || 0), 0), [completed]);
  const totalDebt = useMemo(() => completed.reduce((s, b) => s + debtOf(b), 0), [completed]);


  return (
    <div className="progress-tab">
      {(() => {
        const today = salonNow().toLocaleDateString('sv-SE'); // дата салону, не UTC
        const next = bookings
          .filter(b => b.status === 'confirmed' && lessonEndMs(b) > Date.now())
          .sort((a,b) => a.date.localeCompare(b.date) || (a.time||'').localeCompare(b.time||''))[0];
        if (!next) return null;
        const [,mm,dd] = next.date.split('-');
        const tomorrowDate = salonNow(); tomorrowDate.setDate(tomorrowDate.getDate()+1);
        const isToday = next.date === today;
        const isTomorrow = next.date === tomorrowDate.toLocaleDateString('sv-SE');
        const dayLabel = isToday ? 'Сьогодні' : isTomorrow ? 'Завтра' : `${parseInt(dd)}.${parseInt(mm)}`;
        return (
          <div className="fg-card fg-card--accent">
            <div className="fg-row">
              <MetalIcon name="calendar" size={28}/>
              <div className="fg-grow">
                <div className="fg-label">Наступний запис</div>
                <div className="fg-h2">{dayLabel}{next.time ? ` · ${next.time}` : ''}</div>
                {next.serviceName && <div className="fg-muted">{next.serviceName}</div>}
              </div>
            </div>
          </div>
        );
      })()}
      {(profile?.lessonBalance || 0) > 0 && (
        <div className="fg-card cab-note--green">
          <div className="fg-row">
            <MetalIcon name="medal" size={28}/>
            <div className="fg-grow">
              <div className="fg-label">Залишок записів</div>
              <div className="fg-h2">
                {profile.lessonBalance} {plural(profile.lessonBalance, BOOKINGS)}
              </div>
              <div className="fg-muted">Передоплачених записів</div>
            </div>
          </div>
        </div>
      )}
      {completed.length > 0 && (() => {
        const last = [...completed].sort((a,b_) => b_.date.localeCompare(a.date) || (b_.time||'').localeCompare(a.time||''))[0];
        const [,mm,dd] = last.date.split('-');
        return (
          <div className="fg-card">
            <div className="fg-row">
              <MetalIcon name="medal" size={28}/>
              <div className="fg-grow">
                <div className="fg-label">Останній запис</div>
                <div className="fg-h2">{parseInt(dd)}.{parseInt(mm)}{last.time ? ` · ${last.time}` : ''}</div>
                {last.serviceName && <div className="fg-muted" style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{last.serviceName}</div>}
              </div>
              {last.rating > 0 && (
                <div style={{flexShrink:0}}>
                  <span style={{fontSize:'var(--fs-md)',color:'var(--warn)'}}>{'★'.repeat(last.rating)}</span>
                </div>
              )}
            </div>
          </div>
        );
      })()}
      <div className="fg-card">
        <div className="fg-label">Статистика записів</div>
        <div className="stat-row">
          <div className="stat-btn">
            <div className="num">{totalLessons}</div>
            <div className="lbl">всього</div>
          </div>
          <div className="stat-btn">
            <div className="num">{schoolLessons}</div>
            <div className="lbl">стандарт</div>
          </div>
          <div className="stat-btn">
            <div className="num">{privateLessons}</div>
            <div className="lbl">індивідуальні</div>
          </div>
          {attendanceRate !== null && (
            <div className="stat-btn">
              <div className="num" style={{color: attendanceRate >= 90 ? 'var(--ok)' : attendanceRate >= 70 ? 'var(--warn)' : 'var(--bad)'}}>{attendanceRate}%</div>
              <div className="lbl">явка</div>
            </div>
          )}
        </div>
      </div>

      {(totalSpent > 0 || totalDebt > 0) && (
        <div className="fg-card">
          <div className="fg-label">Фінанси</div>
          <div className="stat-row">
            {totalSpent > 0 && (
              <div className="stat-btn">
                <div className="num" style={{ color:'var(--ok)', fontSize:'var(--fs-md)' }}>{money(totalSpent.toLocaleString(), ' ')}</div>
                <div className="lbl">оплачено</div>
              </div>
            )}
            {totalDebt > 0 && (
              <div className="stat-btn">
                <div className="num" style={{ color:'var(--bad)', fontSize:'var(--fs-md)' }}>{money(totalDebt.toLocaleString(), ' ')}</div>
                <div className="lbl">борг</div>
              </div>
            )}
          </div>
        </div>
      )}

    </div>
  );
}
