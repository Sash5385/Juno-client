import LangSwitch from "../../i18n/LangSwitch";
import Hint from './Hint'
import { tr } from "../../i18n";
import { useState, useEffect } from "react";
import { updateUserProfile, getAdminSettings, getCurrentSlug } from "../../firebase/db";
import { useTheme, PALETTES, UI_SCALES } from "../../hooks/useTheme";
import { useToast } from "../../hooks/useToast";
import { getInitials, formatPhone } from "../../utils/format";
import { APP_VERSION } from "../../version.js";
import { auth } from "../../firebase/config";
import { getCurrentIid } from "../../firebase/db";
import { signOut } from "../../firebase/auth";
import PasskeySettings from "../../PasskeySettings";
import { skipAutoPasskeyOnce } from "../../passkeys";
import { useSalonMode } from "../../hooks/useSalonMode";
import PhotoCropModal from "./PhotoCropModal";
import ConfirmDialog from "./ConfirmDialog";
import "./ProfileTab.css";
import { money } from '../../currency'
import { MetalIcon } from '../../MetalIcon'

export default function ProfileTab({ user, profile, onProfileUpdate }) {
  const { palette, setPalette, uiScale, setUiScale } = useTheme();
  const { showToast, ToastEl } = useToast();

  const salonOn = useSalonMode();
  const [instructorProfile, setInstructorProfile] = useState(null);
  useEffect(() => {
    getAdminSettings().then(s => setInstructorProfile(s.profile || null)).catch(() => {});
  }, []);
  const iPhone = instructorProfile?.phone || '';
  const iAddress = instructorProfile?.address || '';
  const iPhoneDigits = iPhone.replace(/\D/g, '');

  // Видалення власного акаунта (дані записів, чатів, сповіщень + обліковий запис). Незворотно.
  const [delOpen, setDelOpen] = useState(false);
  const [delText, setDelText] = useState("");
  const [deleting, setDeleting] = useState(false);
  const handleDeleteAccount = async () => {
    setDeleting(true);
    try {
      const token = await auth.currentUser.getIdToken(true);
      const resp = await fetch(import.meta.env.BASE_URL + "api/delete-account", {
        method: "POST",
        headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ type: "student", iid: getCurrentIid(), uid: user.uid }),
      });
      if (!resp.ok) throw new Error("server");
      try { localStorage.clear(); } catch { /* ignore */ }
      await signOut().catch(() => {});
      window.location.href = import.meta.env.BASE_URL;
    } catch {
      setDeleting(false);
      showToast("Не вдалося видалити акаунт. Спробуйте пізніше");
    }
  };

  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(null);

  const startEdit = () => {
    setForm({
      name: profile.name || "",
      studentType: profile.studentType || "school",
    });
    setEditing(true);
  };

  const cancelEdit = () => {
    setEditing(false);
    setForm(null);
  };

  const handleSave = async () => {
    if (!form.name.trim()) {
      showToast("Введи імʼя");
      return;
    }
    setSaving(true);
    try {
      await updateUserProfile(user.uid, {
        name: form.name.trim(),
        studentType: form.studentType,
      });
      await onProfileUpdate?.();
      setEditing(false);
      setForm(null);
    } catch (e) {
      showToast("Помилка: " + e.message);
    } finally {
      setSaving(false);
    }
  };

  // Фото профілю: кадрування (рух + масштаб) → 160×160 JPEG (≈6 КБ) прямо в users/{uid}/profile/photo
  const [photoBusy, setPhotoBusy] = useState(false);
  const savePhoto = async (photo) => {
    setPhotoBusy(true);
    try {
      await updateUserProfile(user.uid, { photo });
      await onProfileUpdate?.();
    } catch (e) {
      showToast("Не вдалося зберегти фото");
    } finally {
      setPhotoBusy(false);
    }
  };
  const [cropFile, setCropFile] = useState(null);
  const onPhotoPick = (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) setCropFile(file);
  };
  const removePhoto = () => savePhoto(null);

  const forceUpdate = async () => {
    try {
      const regs = await navigator.serviceWorker?.getRegistrations?.() || [];
      await Promise.all(regs.map(r => r.unregister()));
      if (window.caches) {
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k)));
      }
    } finally {
      window.location.reload();
    }
  };

  const [logoutOpen, setLogoutOpen] = useState(false);
  const handleLogout = async () => {
    setLogoutOpen(false);
    skipAutoPasskeyOnce();
    try { await signOut(); } catch { /* ігноруємо */ }
    window.location.href = import.meta.env.BASE_URL || "/";
  };

  if (!profile) {
    return (
      <div style={{ padding: 40, textAlign: "center", color: "var(--dim)" }}>
        Завантаження профілю...
      </div>
    );
  }

  return (
    <div className="profile-tab">
      <div className="profile-banner">
        <label className={`profile-avatar profile-avatar--edit${profile.photo ? ' has-photo' : ''}`} title="Змінити фото">
          {profile.photo ? <img src={profile.photo} alt="" /> : <MetalIcon square size={84} color="#c2410c">{getInitials(profile.name)}</MetalIcon>}
          <span className="profile-avatar-cam" aria-hidden="true"><MetalIcon name="camera" size={22}/></span>
          <input type="file" accept="image/*" hidden disabled={photoBusy} onChange={onPhotoPick} />
        </label>
        {profile.photo && <button type="button" className="profile-photo-del" onClick={removePhoto} disabled={photoBusy}>Видалити фото</button>}
        <div className="profile-name">{profile.name}</div>
        <div className="profile-phone">{formatPhone(profile.phone || user?.phoneNumber)}</div>
      </div>

      {(profile?.discount || 0) > 0 && (
        <div style={{textAlign:'center',padding:'0 16px 12px'}}>
          <div style={{display:'inline-flex',alignItems:'center',gap:6,padding:'5px 14px',borderRadius:10,background:'rgba(246,178,27,0.1)',border:'1px solid rgba(246,178,27,0.25)',fontSize:13,fontWeight:700,color:'var(--warn)'}}>
            <span style={{display:'inline-flex',alignItems:'center',gap:7}}><MetalIcon name="tag" size={18}/>Ваша знижка: {`${money(profile.discount)}/год`}</span>
          </div>
        </div>
      )}
      <div className="profile-section">
        <div className="section-head">
          <div className="section-title">Анкета</div>
          {!editing && (
            <button className="edit-btn" onClick={startEdit}><span style={{display:'inline-flex',alignItems:'center',gap:7}}><MetalIcon name="edit" size={20}/>Редагувати</span></button>
          )}
        </div>

        {!editing ? (
          <>
            <div className="profile-row">
              <span className="key">Імʼя</span>
              <span className="val">{profile.name || "—"}</span>
            </div>
          </>
        ) : (
          <div className="profile-edit">
            <label className="edit-label">Імʼя та прізвище</label>
            <input
              className="edit-input"
              type="text"
              value={form.name}
              onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
            />

            <div className="edit-actions">
              <button className="edit-cancel" onClick={cancelEdit} disabled={saving}>Скасувати</button>
              <button className="edit-save" onClick={handleSave} disabled={saving}>
                {saving ? "Збереження…" : "Зберегти"}
              </button>
            </div>
          </div>
        )}
      </div>


      {(instructorProfile?.name || iPhone) && (
        <div className="profile-section">
        {instructorProfile?.name && (
          <>
          <div className="section-title">{salonOn ? <span style={{display:'inline-flex',alignItems:'center',gap:8}}><MetalIcon name="home" size={28}/>Салон</span> : <span style={{display:'inline-flex',alignItems:'center',gap:8}}><MetalIcon name="user" size={28}/>Мій майстер</span>}</div>
          <div style={{display:'flex',alignItems:'center',gap:12}}>
            {(instructorProfile.photoUrl || instructorProfile.photo)
              ? <img src={instructorProfile.photoUrl || instructorProfile.photo} alt="" style={{width:52,height:52,borderRadius:'50%',objectFit:'cover',flexShrink:0}} />
              : <MetalIcon square size={52} color="#2563eb">{getInitials(instructorProfile.name)}</MetalIcon>}
            <div style={{minWidth:0}}>
              <div style={{fontSize:15,fontWeight:800,color:'var(--text)',wordBreak:'break-word'}}>{instructorProfile.name}</div>
              {Number(instructorProfile.experience) > 0 && (
                <div style={{fontSize:11,color:'var(--dim)',marginTop:2}}>{`Досвід: ${instructorProfile.experience} р.`}</div>
              )}
            </div>
          </div>
          </>
        )}
        {iPhone && (
          <>
          <div className="section-title" style={instructorProfile?.name ? {marginTop:16} : undefined}>Контакти майстра</div>
          <div className="contact-phone-block">
            <div className="contact-btns">
              <a href={`tel:${iPhone}`} className="contact-btn contact-btn--call" aria-label="Зателефонувати">
                <svg viewBox="0 0 24 24" fill="currentColor"><path d="M6.62 10.79a15.05 15.05 0 006.59 6.59l2.2-2.2a1 1 0 011.01-.24c1.12.37 2.33.57 3.58.57a1 1 0 011 1V20a1 1 0 01-1 1C10.61 21 3 13.39 3 4a1 1 0 011-1h3.5a1 1 0 011 1c0 1.25.2 2.45.57 3.57a1 1 0 01-.24 1.01l-2.21 2.21z"/></svg>
              </a>
              <a href={`https://t.me/+${iPhoneDigits}`} target="_blank" rel="noopener noreferrer" className="contact-btn contact-btn--tg" aria-label="Telegram">
                <svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm4.64 6.8l-1.7 8c-.12.57-.46.71-.93.44l-2.58-1.9-1.24 1.19c-.14.14-.25.25-.51.25l.18-2.62 4.72-4.26c.2-.18-.05-.28-.32-.1L7.6 14.47l-2.54-.79c-.55-.17-.56-.55.12-.82l9.93-3.83c.46-.17.86.11.53.77z"/></svg>
              </a>
              <a href={`viber://chat?number=%2B${iPhoneDigits}`} className="contact-btn contact-btn--viber" aria-label="Viber">
                <svg viewBox="0 0 24 24" fill="currentColor"><path d="M11.4 1.5C7.5 1.7 4 4.4 3.2 8.2c-.4 2-.3 3.9.4 5.7.5 1.3 1.4 2.5 2.4 3.5l.3 3.3c.1.6.8.8 1.2.4l2.4-2.1c.6.1 1.2.2 1.8.2 4.3 0 7.9-3.2 8.3-7.4.5-4.8-3-9.6-8.6-10.3zm4.5 13.2c-.4.4-1 .7-1.6.8-.3.1-.7.1-1 0-.9-.2-1.7-.6-2.5-1.1-1.5-1-2.8-2.3-3.6-3.9-.4-.8-.7-1.6-.7-2.5 0-.6.2-1.2.6-1.6.3-.4.8-.6 1.3-.6.2 0 .4 0 .5.1.2.1.3.2.4.4l1.3 1.8c.1.2.2.4.2.6 0 .2-.1.4-.3.6l-.4.4c-.1.1-.2.2-.2.3s0 .2.1.3c.4.7 1 1.3 1.6 1.8.3.2.5.2.7 0l.4-.4c.2-.2.4-.3.6-.3.2 0 .4.1.6.2l1.8 1.2c.2.1.3.3.4.5.1.4-.1.8-.2 1.4z"/></svg>
              </a>
              <a href={`https://wa.me/${iPhoneDigits}`} target="_blank" rel="noopener noreferrer" className="contact-btn contact-btn--wa" aria-label="WhatsApp">
                <svg viewBox="0 0 24 24" fill="currentColor"><path d="M17.47 14.38c-.28-.14-1.64-.81-1.9-.9-.25-.1-.44-.14-.62.14-.18.28-.72.9-.88 1.09-.16.19-.32.21-.6.07-.28-.14-1.18-.44-2.25-1.39-.83-.74-1.39-1.66-1.56-1.94-.16-.28-.02-.43.12-.57.13-.12.28-.32.42-.48.14-.16.18-.28.28-.46.09-.18.05-.34-.02-.48-.07-.14-.62-1.5-.85-2.05-.22-.54-.45-.47-.62-.47-.16 0-.35-.02-.53-.02s-.48.07-.73.34c-.25.28-.96.94-.96 2.3 0 1.35.98 2.66 1.12 2.84.14.18 1.93 2.94 4.67 4.13.65.28 1.16.45 1.56.57.65.21 1.25.18 1.72.11.52-.08 1.64-.67 1.87-1.32.23-.65.23-1.2.16-1.32-.07-.12-.25-.19-.53-.33z"/><path d="M12.04 2C6.48 2 2 6.48 2 12.04c0 1.85.5 3.58 1.37 5.06L2 22l5.08-1.33A10.02 10.02 0 0012.04 22C17.6 22 22 17.52 22 12.04 22 6.48 17.6 2 12.04 2zm0 18.16c-1.7 0-3.28-.46-4.64-1.26l-.33-.2-3.42.9.91-3.34-.22-.34a8.15 8.15 0 01-1.28-4.38c0-4.5 3.66-8.16 8.16-8.16 4.5 0 8.16 3.66 8.16 8.16 0 4.5-3.66 8.16-8.16 8.16z"/></svg>
              </a>
            </div>
          </div>
          {iAddress && (
            <a
              href={`https://maps.google.com/?q=${encodeURIComponent(iAddress)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="contact-link"
            >
              <div className="ico"><MetalIcon name="pin" size={28}/></div>
              <div className="info">
                <div className="lbl">Адреса</div>
                <div className="val">{iAddress}</div>
              </div>
            </a>
          )}
          </>
        )}
        </div>
      )}

      <div className="profile-section">
        <div className="section-title"><span style={{display:'inline-flex',alignItems:'center',gap:8}}><MetalIcon name="gift" size={28}/>Запросити друга</span></div>
        <Hint style={{marginBottom:10}}>
          Поділіться посиланням — коли друг запишеться на перший запис, ви отримаєте бонусний запис!
        </Hint>
        <div style={{display:"flex",gap:8,marginBottom:8}}>
          <button
            onClick={() => {
              const slug = getCurrentSlug();
              const origin = window.location.origin;
              const link = slug ? `${origin}${import.meta.env.BASE_URL}i/${slug}/?ref=${user.uid}` : `${origin}${import.meta.env.BASE_URL}?ref=${user.uid}`;
              navigator.clipboard.writeText(link)
                .then(() => showToast("Посилання скопійовано!"))
                .catch(() => showToast("Скопіюйте: " + link));
            }}
            className="edit-save"
            style={{flex:1}}
          >
            <span style={{display:'inline-flex',alignItems:'center',gap:7}}><MetalIcon name="copy" size={20}/>Копіювати</span>
          </button>
          {typeof navigator !== 'undefined' && navigator.share && (
            <button
              onClick={() => {
                const slug = getCurrentSlug();
                const origin = window.location.origin;
                const link = slug ? `${origin}${import.meta.env.BASE_URL}i/${slug}/?ref=${user.uid}` : `${origin}${import.meta.env.BASE_URL}?ref=${user.uid}`;
                navigator.share({ title: 'Juno', text: 'Запишись онлайн!', url: link }).catch(() => {});
              }}
              className="edit-save"
              style={{flex:1,background:'color-mix(in srgb, var(--info) 18%, transparent)',color:'var(--info)',boxShadow:'none'}}
            >
              <span style={{display:'inline-flex',alignItems:'center',gap:7}}><MetalIcon name="share" size={20}/>Поділитись</span>
            </button>
          )}
        </div>
        {(profile.referralBonusLessons || 0) > 0 && (
          <div style={{textAlign:"center",fontSize:13,color:"var(--warn)",fontWeight:700,padding:"6px 0"}}>
            <span style={{display:'inline-flex',alignItems:'center',gap:7}}><MetalIcon name="gift" size={18}/>Ваш бонус: {profile.referralBonusLessons} бонусний запис{profile.referralBonusLessons > 1 ? "и" : ""}</span>
          </div>
        )}
        {(profile.lessonBalance || 0) > 0 && (
          <div style={{textAlign:"center",fontSize:13,color:"var(--ok)",fontWeight:700,padding:"6px 0"}}>
            <span style={{display:'inline-flex',alignItems:'center',gap:7}}><MetalIcon name="ticket" size={18}/>Залишок записів: {profile.lessonBalance}</span>
          </div>
        )}
      </div>

      <div className="profile-section">
        <div className="section-title"><span style={{display:'inline-flex',alignItems:'center',gap:8}}><MetalIcon name="globe" size={28}/>Мова</span></div>
        <LangSwitch style={{ width: "100%" }} />
      </div>

      <div className="profile-section">
        <div className="section-title"><span style={{display:'inline-flex',alignItems:'center',gap:8}}><MetalIcon name="paint" size={28}/>Оформлення</span></div>
        <div className="edit-tiles">
          {PALETTES.map(p => (
            <button key={p.id} type="button" className={`edit-tile${palette === p.id ? " selected" : ""}`} onClick={() => setPalette(p.id)}>
              <span style={{display:"flex",justifyContent:"center",gap:4,marginBottom:6}}>
                {p.colors.map(c => <i key={c} style={{width:14,height:14,borderRadius:"50%",background:c,display:"block",boxShadow:"0 0 0 1.5px rgba(255,255,255,0.35)"}}/>)}
              </span>
              {p.name}
            </button>
          ))}
        </div>
        <div className="section-title" style={{marginTop:16}}><span style={{display:'inline-flex',alignItems:'center',gap:8}}><MetalIcon name="zoom" size={28}/>Розмір інтерфейсу</span></div>
        <div className="edit-tiles">
          {UI_SCALES.map(sc => (
            <button key={sc.id} type="button" className={`edit-tile${uiScale === sc.id ? " selected" : ""}`} onClick={() => setUiScale(sc.id)}>
              <span style={{display:"block",fontWeight:800,fontSize:sc.id === "s" ? 13 : sc.id === "l" ? 20 : 16,marginBottom:2}}>Аа</span>
              {sc.name}
            </button>
          ))}
        </div>
      </div>

      <button type="button" className="pf-version" onClick={forceUpdate} title="Натисніть, щоб перевірити оновлення">
        <span>{APP_VERSION}</span> · <span>перевірити оновлення</span>
      </button>

      <div className="pf-account">
        <PasskeySettings/>
        <button className="pf-btn" onClick={() => setLogoutOpen(true)}>Вийти з акаунта</button>
        {!delOpen ? (
          <button className="pf-btn pf-btn--danger" onClick={() => setDelOpen(true)}>Видалити акаунт</button>
        ) : (
          <div style={{padding:"14px",borderRadius:14,border:"1px solid color-mix(in srgb, var(--bad) 40%, transparent)",background:"color-mix(in srgb, var(--bad) 8%, transparent)",textAlign:"left"}}>
            <div style={{fontSize:14,fontWeight:800,color:"var(--bad)",marginBottom:6}}>Видалити акаунт назавжди?</div>
            <div style={{fontSize:13,color:"var(--dim)",lineHeight:1.5,marginBottom:10}}>
              Будуть видалені ваш профіль, записи, чат і сповіщення, а майбутні записи скасовані. Це неможливо скасувати.
              Щоб підтвердити, введіть слово <b style={{color:"var(--text)"}}>ВИДАЛИТИ</b>.
            </div>
            <input value={delText} onChange={e => setDelText(e.target.value)} placeholder="ВИДАЛИТИ" className="edit-input" style={{marginBottom:10}}/>
            <div style={{display:"flex",gap:8}}>
              <button className="pf-btn pf-btn--danger-solid" onClick={handleDeleteAccount} disabled={deleting || ![ "ВИДАЛИТИ", tr("ВИДАЛИТИ").toUpperCase() ].includes(delText.trim().toUpperCase())}>
                {deleting ? "Видалення…" : "Видалити"}
              </button>
              <button className="pf-btn" onClick={() => { setDelOpen(false); setDelText(""); }} disabled={deleting}>Скасувати</button>
            </div>
          </div>
        )}
      </div>

      {cropFile && (
        <PhotoCropModal
          file={cropFile} round outSize={160} title="Фото профілю"
          onCancel={() => setCropFile(null)}
          onDone={(dataUrl) => { setCropFile(null); savePhoto(dataUrl); }}
        />
      )}
      <ConfirmDialog open={logoutOpen} title="Вийти з акаунту?" confirmLabel="Вийти" danger onConfirm={handleLogout} onCancel={() => setLogoutOpen(false)} />
      {ToastEl}
    </div>
  );
}
