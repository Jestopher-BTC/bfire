import { loadJson, saveJson } from './storage'
import { alertStorageKey, type AlertThreshold } from './timers'

const PREF_KEY = 'timerAlerts'
const FIRED_KEY = 'timerAlertsFired'

export function notificationsSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window
}

export function notificationPermission(): NotificationPermission | 'unsupported' {
  if (!notificationsSupported()) return 'unsupported'
  return Notification.permission
}

export function timerAlertsEnabled(): boolean {
  return loadJson(PREF_KEY, false)
}

export function setTimerAlertsEnabled(value: boolean): void {
  saveJson(PREF_KEY, value)
}

/** Offer and trade alerts are ready when the browser granted permission and the seller turned them on. */
export function offerAlertsReady(): boolean {
  return notificationsSupported() && notificationPermission() === 'granted' && timerAlertsEnabled()
}

function firedMap(): Record<string, number> {
  return loadJson<Record<string, number>>(FIRED_KEY, {})
}

export function hasFiredAlert(tradeId: string, threshold: AlertThreshold, deadline: number): boolean {
  return Boolean(firedMap()[alertStorageKey(tradeId, threshold, deadline)])
}

export function markFiredAlert(tradeId: string, threshold: AlertThreshold, deadline: number): void {
  const next = { ...firedMap(), [alertStorageKey(tradeId, threshold, deadline)]: Math.floor(Date.now() / 1000) }
  saveJson(FIRED_KEY, next)
}

export async function requestTimerAlertPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (!notificationsSupported()) return 'unsupported'
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission
  }
  return Notification.requestPermission()
}

export { isViewingTradeInForeground, shouldSurfaceTradeUpdate } from './tradeAttention'

export async function showTradeNotification(title: string, body: string, tag: string, url?: string): Promise<void> {
  await showTimerNotification(title, body, tag, url)
}

export async function showSwapRefundNotification(title: string, body: string, tag: string, url?: string): Promise<void> {
  await showTimerNotification(title, body, tag, url)
}

export async function showTimerNotification(title: string, body: string, tag: string, url?: string): Promise<void> {
  if (!notificationsSupported() || Notification.permission !== 'granted') return
  const options: NotificationOptions & { renotify: boolean } = {
    body,
    tag,
    // One notice per trade, but each update must still make a sound.
    renotify: true,
    icon: '/icon-192.png',
    badge: '/badge-96.png',
    data: url ? { url } : undefined,
  }
  try {
    const registration = await navigator.serviceWorker?.ready
    if (registration?.showNotification) {
      await registration.showNotification(title, options)
      return
    }
  } catch {
    // Fall through to the page Notification constructor.
  }
  const notice = new Notification(title, options)
  if (url) {
    notice.onclick = () => {
      window.focus()
      window.location.assign(url)
      notice.close()
    }
  }
}

export function stepAlertCopy(alert: 'step-soon' | 'step-late', step: string, title: string): { title: string; body: string } {
  return alert === 'step-late'
    ? { title: 'A trade step is late', body: `${title}: ${step}. Open the trade to send an update or agree on a refund.` }
    : { title: 'Your trade step is due soon', body: `${title}: ${step}. Less than 12 hours left for this step.` }
}

export function alertCopy(threshold: AlertThreshold, remainingLabel: string, title: string): { title: string; body: string } {
  if (threshold === 'boarding-2m') {
    return {
      title: 'Less than 2 minutes left',
      body: `Less than 2 minutes left to lock deposits for ${title}—pay now or this trade will auto-refund.`,
    }
  }
  return {
    title: 'Timer running low',
    body: `Timer running low (${remainingLabel}) for ${title}—finish the trade or agree on a refund before then.`,
  }
}
