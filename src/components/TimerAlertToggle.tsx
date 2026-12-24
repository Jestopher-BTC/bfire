import { useState } from 'react'
import {
  notificationPermission,
  notificationsSupported,
  requestTimerAlertPermission,
  setTimerAlertsEnabled,
  timerAlertsEnabled,
} from '../lib/notifications'

export function TimerAlertToggle({ compact = false }: { compact?: boolean }) {
  const [enabled, setEnabled] = useState(() => timerAlertsEnabled() && notificationPermission() === 'granted')
  const [status, setStatus] = useState('')
  const supported = notificationsSupported()

  async function toggle() {
    if (!supported) return
    if (enabled) {
      setTimerAlertsEnabled(false)
      setEnabled(false)
      setStatus('Low-timer alerts are off.')
      return
    }
    const permission = await requestTimerAlertPermission()
    if (permission !== 'granted') {
      setTimerAlertsEnabled(false)
      setEnabled(false)
      setStatus(
        permission === 'denied'
          ? 'Alerts are blocked in this browser. You can still add a calendar reminder.'
          : 'Alerts were not turned on.',
      )
      return
    }
    setTimerAlertsEnabled(true)
    setEnabled(true)
    setStatus('Low-timer alerts are on for this phone.')
  }

  if (!supported) {
    return (
      <p className="muted">
        This browser can’t show phone alerts. Add a calendar reminder on a locked trade so your phone still warns you
        before the deadline.
      </p>
    )
  }

  return (
    <div className={compact ? 'timer-alert-toggle compact' : 'timer-alert-toggle'}>
      <button type="button" className={enabled ? 'chip on tap' : 'ghost tap'} onClick={() => void toggle()}>
        {enabled ? 'Low-Timer Alerts On' : 'Turn On Low-Timer Alerts'}
      </button>
      {status ? <p className="muted">{status}</p> : null}
      {!compact ? (
        <p className="muted">
          BFire can warn you on this phone while the app is open. For a warning days later, add the deadline to your
          calendar.
        </p>
      ) : null}
    </div>
  )
}
