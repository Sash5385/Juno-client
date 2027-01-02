import { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { auth } from "../../firebase/config";
import { getCurrentIid } from "../../firebase/db";
import { DEMO } from "../../demo/demoMode";
import { APP_VERSION } from "../../version.js";
import { MetalIcon } from "../../MetalIcon";
import { useFeedbackReplies, markRepliesRead, myFeedbackUid } from "../../feedbackReplies";
import "./ConfirmDialog.css";

const KINDS = [["complaint", "Скарга"], ["idea", "Ідея"], ["bug", "Помилка"]];

// Скарга / ідея / помилка → function submitFeedback → команда Juno (майстер цього не бачить)
async function sendFeedback(kind, message) {
  if (DEMO) return "ok"; // демо нічого не надсилає
  try {
    const token = await auth.currentUser.getIdToken();
    const r = await fetch("https://europe-west1-juno-booking.cloudfunctions.net/submitFeedback", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ app: "client", kind, message, iid: getCurrentIid(), version: APP_VERSION }),
    });
    return r.ok ? "ok" : r.status === 429 ? "rate" : "error";
  } catch { return "error"; }
}

export default function FeedbackButton({ showToast }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState("idea");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const uid = myFeedbackUid();
  const replies = useFeedbackReplies(uid);
  const unread = replies.filter((r) => !r.read).length;
  const close = () => { if (!busy) setOpen(false); };
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); if (!busy) setOpen(false); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy]);
  const send = async () => {
    setBusy(true); setErr("");
    const r = await sendFeedback(kind, text.trim());
    setBusy(false);
    if (r === "ok") { setOpen(false); setText(""); showToast("Дякуємо! Повідомлення надіслано", "success"); }
    else setErr(r === "rate" ? "Забагато повідомлень. Спробуйте пізніше" : "Не вдалося надіслати. Спробуйте ще раз");
  };
  return (
    <>
      <button type="button" className="pf-btn" onClick={() => { setOpen(true); markRepliesRead(uid, replies); }}><MetalIcon name="speak" size={24} />Скарги та пропозиції{unread > 0 && <span className="pf-fb-badge">{unread}</span>}</button>
      {open && createPortal(
        <div className="cfm-backdrop" onClick={close} role="presentation">
          <div className="cfm-box" role="dialog" aria-modal="true" aria-label="Скарги та пропозиції" onClick={e => e.stopPropagation()}>
            <div className="cfm-title">Скарги та пропозиції</div>
            {replies.length > 0 && (
              <div className="pf-fb-replies">
                {replies.slice(0, 10).map((r) => (
                  <div key={r.id} className="pf-fb-reply">
                    <b>Відповідь команди Juno</b>
                    <div className="pf-fb-reply-text" data-no-i18n>{r.reply}</div>
                    <div className="cfm-text">{`Ви писали: ${String(r.message || "").slice(0, 160)}`}</div>
                  </div>
                ))}
              </div>
            )}
            <div className="edit-tiles pf-fb-kinds" role="group" aria-label="Тип повідомлення">
              {KINDS.map(([id, label]) => (
                <button key={id} type="button" className={`edit-tile${kind === id ? " selected" : ""}`} aria-pressed={kind === id} onClick={() => setKind(id)}>{label}</button>
              ))}
            </div>
            <textarea className="edit-input pf-fb-text" rows={5} maxLength={2000} value={text} onChange={e => setText(e.target.value)} placeholder="Що сталося або що покращити?" aria-label="Ваше повідомлення" />
            <div className="cfm-text">Отримає команда Juno, а не майстер. Додамо ваше ім'я й телефон, щоб відповісти</div>
            {err && <div className="cfm-text pf-fb-err" role="alert">{err}</div>}
            <div className="cfm-actions modal-footer">
              <button type="button" className="cfm-btn" onClick={close} disabled={busy}>Скасувати</button>
              <button type="button" className="cfm-btn cfm-btn--primary" onClick={send} disabled={busy || text.trim().length < 5}>{busy ? "Надсилаємо…" : "Надіслати"}</button>
            </div>
          </div>
        </div>, document.body)}
    </>
  );
}
