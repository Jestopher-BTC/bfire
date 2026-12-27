import { useEffect, useState } from 'react'
import { PENDING_SWAPS_CHANGED_EVENT } from '../ark/recoveryStore'
import { secondsUntilNextRefundUnlock } from '../lib/swapRefundNotify'

const PERIODIC_CHECK_MS = 30_000
const MAX_TIMEOUT_MS = 2_147_000_000

/** Re-renders a component when saved swaps change, the clock crosses a refund locktime, or the app returns to the foreground. */
export function useSwapRefundClock(): number {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let unlockTimer: number | null = null
    const refresh = () => setTick((value) => value + 1)
    function schedule() {
      if (unlockTimer != null) window.clearTimeout(unlockTimer)
      unlockTimer = null
      const seconds = secondsUntilNextRefundUnlock()
      if (seconds == null) return
      unlockTimer = window.setTimeout(() => {
        refresh()
        schedule()
      }, Math.min(seconds * 1000 + 500, MAX_TIMEOUT_MS))
    }
    const onChange = () => {
      refresh()
      schedule()
    }
    schedule()
    const interval = window.setInterval(refresh, PERIODIC_CHECK_MS)
    window.addEventListener(PENDING_SWAPS_CHANGED_EVENT, onChange)
    window.addEventListener('focus', onChange)
    window.addEventListener('storage', onChange)
    document.addEventListener('visibilitychange', onChange)
    return () => {
      window.clearInterval(interval)
      if (unlockTimer != null) window.clearTimeout(unlockTimer)
      window.removeEventListener(PENDING_SWAPS_CHANGED_EVENT, onChange)
      window.removeEventListener('focus', onChange)
      window.removeEventListener('storage', onChange)
      document.removeEventListener('visibilitychange', onChange)
    }
  }, [])
  return tick
}
