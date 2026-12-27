import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { notificationPermission, showSwapRefundNotification, timerAlertsEnabled } from '../lib/notifications'
import {
  claimUnnotifiedRefundReadySwaps,
  PENDING_SWAPS_CHANGED_EVENT,
  secondsUntilNextRefundUnlock,
  SWAP_REFUND_WALLET_PATH,
  swapRefundCopy,
} from '../lib/swapRefundNotify'

const PERIODIC_CHECK_MS = 30_000
const MAX_TIMEOUT_MS = 2_147_000_000

interface SwapRefundToastState {
  title: string
  body: string
}

/**
 * Announces, once per swap, when an open Lightning swap passes its refund locktime and
 * Resume / refund can recover it. Checks on mount, when swaps change, when the app comes
 * back to the foreground, on a timer aimed at the next unlock, and periodically.
 */
export function SwapRefundWatcher() {
  const [toast, setToast] = useState<SwapRefundToastState | null>(null)

  useEffect(() => {
    let cancelled = false
    let unlockTimer: number | null = null

    function scheduleUnlock() {
      if (unlockTimer != null) window.clearTimeout(unlockTimer)
      unlockTimer = null
      const seconds = secondsUntilNextRefundUnlock()
      if (seconds == null) return
      unlockTimer = window.setTimeout(check, Math.min(seconds * 1000 + 500, MAX_TIMEOUT_MS))
    }

    function check() {
      if (cancelled) return
      const fresh = claimUnnotifiedRefundReadySwaps()
      if (fresh.length) {
        const copy = swapRefundCopy(fresh)
        setToast(copy)
        // Phone alerts follow the same setting as the other BFire alerts.
        if (timerAlertsEnabled() && notificationPermission() === 'granted') {
          void showSwapRefundNotification(
            copy.title,
            copy.body,
            'swap-refund:' + fresh.map((swap) => swap.id).join(','),
            window.location.origin + SWAP_REFUND_WALLET_PATH,
          )
        }
      }
      scheduleUnlock()
    }

    function onVisible() {
      if (document.visibilityState === 'visible') check()
    }

    check()
    const interval = window.setInterval(check, PERIODIC_CHECK_MS)
    window.addEventListener(PENDING_SWAPS_CHANGED_EVENT, check)
    window.addEventListener('focus', check)
    window.addEventListener('pageshow', check)
    window.addEventListener('storage', check)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.clearInterval(interval)
      if (unlockTimer != null) window.clearTimeout(unlockTimer)
      window.removeEventListener(PENDING_SWAPS_CHANGED_EVENT, check)
      window.removeEventListener('focus', check)
      window.removeEventListener('pageshow', check)
      window.removeEventListener('storage', check)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  if (!toast) return null
  return (
    <div className="trade-toast" role="status" aria-live="polite" data-swap-refund-toast="true">
      <div>
        <strong>{toast.title}</strong>
        <p>{toast.body}</p>
      </div>
      <div className="trade-toast-actions">
        <Link className="primary tap" to={SWAP_REFUND_WALLET_PATH} onClick={() => setToast(null)}>
          Open Wallet
        </Link>
        <button type="button" className="ghost tap" onClick={() => setToast(null)}>
          Dismiss
        </button>
      </div>
    </div>
  )
}
