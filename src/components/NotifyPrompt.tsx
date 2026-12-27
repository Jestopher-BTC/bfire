import { useState } from 'react'
import {
  notificationPermission,
  notificationsSupported,
  requestTimerAlertPermission,
  setTimerAlertsEnabled,
  timerAlertsEnabled,
} from '../lib/notifications'
import { LineIcon } from './LineIcon'

/** Asks at the moment a reply matters. BFire has no push server, so alerts need the app open in the background. */
export function NotifyPrompt({ waitingFor }: { waitingFor: string }) {
  const [permission, setPermission] = useState(() => notificationPermission())
  const [enabled, setEnabled] = useState(() => timerAlertsEnabled())
  if (!notificationsSupported()) return null

  if (permission === 'granted' && enabled) {
    return (
      <p className="notify-on" role="status">
        <LineIcon name="check" />
        <span>
          <strong>Notifications are on.</strong> Keep BFire open in a tab, and we will tell you when {waitingFor}.
        </span>
      </p>
    )
  }
  if (permission === 'denied') {
    return <p className="muted">Notifications are blocked in this browser. Allow them in the browser settings, or check back here.</p>
  }
  return (
    <section className="notify-card" data-notify-prompt="true">
      <LineIcon name="bell" />
      <h2>Know the moment they reply</h2>
      <p>We tell you when {waitingFor} and when your next step is due. Keep BFire open in a tab for alerts to arrive.</p>
      <button
        type="button"
        className="glow-button"
        onClick={() => {
          void requestTimerAlertPermission().then((result) => {
            setPermission(result)
            if (result !== 'granted') return
            setTimerAlertsEnabled(true)
            setEnabled(true)
          })
        }}
      >
        Turn on notifications
      </button>
    </section>
  )
}
