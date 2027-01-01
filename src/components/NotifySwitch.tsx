import { useEffect, useState } from 'react'
import {
  notificationPermission,
  notificationsSupported,
  requestTimerAlertPermission,
  setTimerAlertsEnabled,
  timerAlertsEnabled,
} from '../lib/notifications'
import { LineIcon } from './LineIcon'

/** One switch for all trade notifications. It shows the real state, and how to unblock a browser that refuses. */
export function NotifySwitch() {
  const [permission, setPermission] = useState(notificationPermission)
  const [wanted, setWanted] = useState(timerAlertsEnabled)

  // A person unblocks notifications outside BFire, then comes back.
  useEffect(() => {
    const look = () => {
      setPermission(notificationPermission())
      setWanted(timerAlertsEnabled())
    }
    window.addEventListener('focus', look)
    document.addEventListener('visibilitychange', look)
    return () => {
      window.removeEventListener('focus', look)
      document.removeEventListener('visibilitychange', look)
    }
  }, [])

  const blocked = permission === 'denied'
  const on = permission === 'granted' && wanted

  async function toggle() {
    if (on) {
      setTimerAlertsEnabled(false)
      setWanted(false)
      return
    }
    const answer = await requestTimerAlertPermission()
    setPermission(answer)
    if (answer !== 'granted') return
    setTimerAlertsEnabled(true)
    setWanted(true)
  }

  if (!notificationsSupported()) {
    return (
      <p className="muted" data-notify-state="unsupported">
        This browser cannot show trade notifications. On an iPhone or iPad, add BFire to the Home Screen and open it from there.
      </p>
    )
  }
  return (
    <div className="notify-switch" data-notify-state={blocked ? 'blocked' : on ? 'on' : 'off'}>
      <button type="button" role="switch" aria-checked={on} aria-label="Trade notifications" className="tap" disabled={blocked} onClick={() => void toggle()}>
        <LineIcon name="bell" />
        <strong>Trade notifications</strong>
        <span className={on ? 'notify-state on' : 'notify-state'}>{blocked ? 'Blocked' : on ? 'On' : 'Off'}</span>
      </button>
      <p className="muted">
        {blocked
          ? 'To allow them, open the site settings of your browser, allow notifications for BFire, then come back here.'
          : 'BFire tells you about offers, answers and last days while it is open, also in the background. When BFire is closed, it cannot.'}
      </p>
    </div>
  )
}
