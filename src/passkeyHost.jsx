// Адаптер до тостів/підтвердження/демо-режиму цього застосунку (в адмінці й клієнті різні) — решта passkey-UI спільна.
import { useState, useCallback } from "react";
import { useToast } from "./hooks/useToast";
import ConfirmDialog from "./pages/cabinet/ConfirmDialog";
export { DEMO as PK_DEMO } from "./demo/demoMode.js";

// toast(текст, isErr) + node для рендера
export function useHostToast() {
  const { showToast, ToastEl } = useToast();
  return { toast: (m, isErr) => showToast(m, isErr ? "error" : "success"), node: ToastEl };
}
// confirm({ title, okLabel, danger }) → Promise<boolean> + node для рендера
export function useHostConfirm() {
  const [st, setSt] = useState(null);
  const confirm = useCallback((o) => new Promise(res => setSt({ o, res })), []);
  const done = (v) => { st?.res(v); setSt(null); };
  const node = <ConfirmDialog open={!!st} title={st?.o.title} confirmLabel={st?.o.okLabel || "Так"} danger={!!st?.o.danger} onConfirm={() => done(true)} onCancel={() => done(false)} />;
  return { confirm, node };
}
