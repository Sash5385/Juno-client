// vite.config.js підміняє імпорт "firebase/database" на цей модуль: він реекспортує все з
// @firebase/database, а в демо-режимі (?demo=1, див. demo/demoMode.js) усе читання/запис
// спрямовує у фейкову базу в пам'яті — до справжнього Firebase запити не доходять.
// Код демо вантажиться окремим чанком лише в демо; без ?demo=1 функції — прозорі обгортки.
import {
  set as realSet, update as realUpdate, remove as realRemove,
  push as realPush, runTransaction as realRunTransaction,
  onValue as realOnValue, get as realGet, off as realOff,
} from "@firebase/database";
import { DEMO } from "./demo/demoMode.js";

export * from "@firebase/database";

let demoMod = null;
let demoP = null;
const demo = () => (demoP ||= import("./demo/demoDb.js").then((m) => (demoMod = m)));

// Код застосунку відписується як off(ref, 'value', handler), де handler — те, що повернув onValue (функція відписки),
// а не сам колбек. Справжній off такий виклик ігнорує, і підписка жила до кінця сесії (дані качались далі).
// Тому позначаємо функцію відписки, і off викликає саме її.
export const onValue = (r, cb, ...rest) => {
  if (!DEMO) { const stop = realOnValue(r, cb, ...rest); stop.__demoStop = true; return stop; }
  let unsub = () => {}, dead = false;
  demo().then((m) => { if (!dead) unsub = m.onValue(r, cb); });
  const stop = () => { dead = true; unsub(); };
  stop.__demoStop = true; // off(ref, 'value', stop) знімає саме цю підписку
  return stop;
};
export const get = (r) => (DEMO ? demo().then((m) => m.get(r)) : realGet(r));
export const off = (r, evt, cb) => {
  if (typeof cb === "function" && cb.__demoStop) return cb();
  if (!DEMO) return realOff(r, evt, cb);
  else if (demoMod) demoMod.off(r, evt, cb);
};
// Помилки запису часто «ковтаються» в коді через .catch(() => {}). Відмови доступу (PERMISSION_DENIED) — ознака
// розбіжності між клієнтом і правилами бази, тож шлемо їх у журнал помилок (reportError, з лімітом на сесію).
// Сама обіцянка повертається без змін.
const pathOf = (r) => { try { return decodeURIComponent(new URL(String(r)).pathname).replace(/^\/+|\/+$/g, ""); } catch { return ""; } };
function watchWrite(p, r, op) {
  p.then(undefined, (e) => {
    if (!/permission.denied/i.test(`${e?.code || ""} ${e?.message || ""}`)) return;
    const err = new Error(`permission_denied: ${op} ${pathOf(r)}`);
    err.stack = `${err.message}\n${e?.stack || ""}`;
    import("./errorReporter.js").then((m) => m.reportError(err)).catch(() => {});
  });
  return p;
}
export const set = (r, value) => (DEMO ? demo().then((m) => m.set(r, value)) : watchWrite(realSet(r, value), r, "set"));
export const update = (r, values) => (DEMO ? demo().then((m) => m.update(r, values)) : watchWrite(realUpdate(r, values), r, "update"));
export const remove = (r) => (DEMO ? demo().then((m) => m.remove(r)) : watchWrite(realRemove(r), r, "remove"));
export const runTransaction = (r, fn, opts) => (DEMO ? demo().then((m) => m.runTransaction(r, fn)) : watchWrite(realRunTransaction(r, fn, opts), r, "transaction"));
export const push = (r, value) => {
  if (!DEMO) { const pr = realPush(r, value); if (value !== undefined) watchWrite(pr, r, "push"); return pr; }
  // push(ref) лише генерує ключ; із значенням — пишемо в пам'ять
  const pr = realPush(r);
  if (value !== undefined) demo().then((m) => m.set(pr, value));
  return pr;
};
