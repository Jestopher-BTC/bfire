import { EXPIRY_MARGIN_SEC } from './terms'

/** Latest deadline that still leaves the 48-hour safety margin before the coins expire. */
export function latestDeadlineSec(expiry: number, slackSec = 0): number {
  return expiry - EXPIRY_MARGIN_SEC - slackSec
}

/** Short local time, for example `Jan 6, 3:10 PM`. */
export function deadlineWhenWords(unix: number): string {
  return new Date(unix * 1000).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

/**
 * Why a deadline is refused, with the latest time that still works.
 * `slackSec` is used only on paths that already subtract listing slack.
 */
export function expiryDeadlineMessage(expiry: number, slackSec = 0): string {
  const latest = latestDeadlineSec(expiry, slackSec)
  return `Latest possible deadline: ${deadlineWhenWords(latest)}, because the locked coins expire ${deadlineWhenWords(expiry)} (we keep 2 days to get your money out safely).`
}

/** Remaining room to move the deadline later, from the locked coins' expiry. */
export function extensionHeadroomWords(latest: number, currentDeadline: number): string {
  const left = latest - currentDeadline
  if (left <= 0) return 'The deadline cannot move later, because the locked coins expire too soon.'
  const hours = Math.floor(left / 3600)
  if (hours < 1) return 'Can extend by less than 1 hour.'
  if (hours < 48) return `Can extend by up to ${hours} h.`
  const days = Math.floor(hours / 24)
  const rem = hours % 24
  return rem ? `Can extend by up to ${days} d ${rem} h.` : `Can extend by up to ${days} days.`
}

/** `datetime-local` value in this device's time zone. */
export function toDatetimeLocal(unix: number): string {
  const date = new Date(unix * 1000)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Unix seconds from a `datetime-local` value, or null when the value is empty. */
export function fromDatetimeLocal(value: string): number | null {
  if (!value) return null
  const ms = new Date(value).getTime()
  if (!Number.isFinite(ms)) return null
  return Math.floor(ms / 1000)
}

/** Keep a chosen deadline after the current one and at or before the latest allowed time. */
export function clampDeadline(chosen: number, current: number, latest: number | null): number {
  const min = current + 60
  const capped = latest == null ? chosen : Math.min(chosen, latest)
  return Math.max(capped, min)
}
