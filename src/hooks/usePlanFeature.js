// Чи входить можливість у тариф майстра. Сервер дзеркалить тариф у публічний вузол instructors/{iid}/plan
// (ліцензію клієнт читати не може). Немає дзеркала — пробний період або старий тариф: доступно все.
// null — ще читаємо.
import { useEffect, useState } from 'react'
import { onValue } from 'firebase/database'
import { iRef } from '../firebase/db'
import { DEMO } from '../demo/demoMode'
import { hasFeature, planMirrorLicense } from '../plans'

export function usePlanFeature(feature) {
  const [mirror, setMirror] = useState(DEMO ? null : undefined)
  useEffect(() => (DEMO ? undefined : onValue(iRef('plan'), s => setMirror(s.val()), () => setMirror(null))), [])
  if (mirror === undefined) return null
  return hasFeature(planMirrorLicense(mirror), feature)
}
