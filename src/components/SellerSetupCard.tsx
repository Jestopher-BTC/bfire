import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  notificationPermission,
  notificationsSupported,
  offerAlertsReady,
  requestTimerAlertPermission,
  setTimerAlertsEnabled,
} from '../lib/notifications'
import {
  dismissPwaInstall,
  getPwaInstallServerState,
  getPwaInstallState,
  listenForPwaInstall,
  promptPwaInstall,
  subscribePwaInstall,
} from '../lib/pwaInstall'
import { LineIcon } from './LineIcon'

export function SellerSetupCard({ onDismiss }: { onDismiss?: () => void }) {
  const pwa = useSyncExternalStore(subscribePwaInstall, getPwaInstallState, getPwaInstallServerState)
  const [permission, setPermission] = useState(() => notificationPermission())
  const [alertsReady, setAlertsReady] = useState(() => offerAlertsReady())
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    listenForPwaInstall()
  }, [])

  // Only a one-tap install helps here. An app installed by hand on an iPhone starts empty, without this account.
  const needsInstall = !pwa.standalone && !pwa.dismissed && pwa.canNativeInstall
  const supported = notificationsSupported()
  const needsAlerts = supported && !alertsReady

  // After the seller turns on notifications here, the card stays to confirm it.
  if (dismissed || (!needsInstall && !needsAlerts && !status)) return null

  async function enableNotifications() {
    if (!supported || busy) return
    setBusy(true)
    setStatus('')
    try {
      const result = await requestTimerAlertPermission()
      setPermission(result)
      if (result !== 'granted') {
        setTimerAlertsEnabled(false)
        setAlertsReady(false)
        setStatus(result === 'denied' ? '' : 'Notifications were not turned on.')
        return
      }
      setTimerAlertsEnabled(true)
      setAlertsReady(true)
      setStatus('Notifications are on for this device.')
    } finally {
      setBusy(false)
    }
  }

  function dismiss() {
    if (needsInstall) dismissPwaInstall()
    setDismissed(true)
    onDismiss?.()
  }

  return (
    <aside className="seller-setup" role="region" aria-label="Don't miss offers" data-seller-setup="true">
      <div className="seller-setup-copy">
        <p className="kicker">Listing live — finish setup</p>
        <h2>Don’t miss offers</h2>
        <p>Buyers can send offers now. BFire can tell you when one arrives while it is open in the background.</p>
      </div>

      {needsInstall ? (
        <section className="seller-setup-step" data-seller-setup-step="install">
          <h3>Install the BFire app</h3>
          <p>Open it like any other app.</p>
          <button type="button" className="primary tap" onClick={() => void promptPwaInstall()}>
            Install BFire
          </button>
        </section>
      ) : null}

      {needsAlerts ? (
        <section className="seller-setup-step" data-seller-setup-step="notifications">
          <h3>Turn on notifications</h3>
          <p>Get a ping when a buyer sends an offer or a trade needs you.</p>
          {permission === 'denied' ? (
            <p className="muted">Notifications are blocked. Allow them in this browser’s site settings, then come back.</p>
          ) : (
            <button type="button" className="primary tap" disabled={busy} onClick={() => void enableNotifications()}>
              {busy ? 'Turning on…' : 'Turn on notifications'}
            </button>
          )}
          {status ? <p className="muted">{status}</p> : null}
        </section>
      ) : alertsReady ? (
        <p className="seller-setup-done" role="status">
          <LineIcon name="check" />
          Notifications are on.
        </p>
      ) : null}

      <button type="button" className="ghost tap" onClick={dismiss}>
        Not now
      </button>
    </aside>
  )
}
