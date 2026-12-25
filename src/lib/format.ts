export function formatSats(sats: number): string {
  return `${Math.round(sats).toLocaleString('en-US')} sats`
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h`
  return `${Math.round(seconds / 86400)} d`
}

export function shortKey(value: string, size = 8): string {
  if (value.length <= size * 2) return value
  return `${value.slice(0, size)}…${value.slice(-size)}`
}

export function shortNpub(npub: string): string {
  if (npub.length <= 18) return npub
  return `${npub.slice(0, 10)}…${npub.slice(-6)}`
}

export function formatWhen(unix: number): string {
  return new Date(unix * 1000).toLocaleString()
}

export function formatChatWhen(unix: number): string {
  return new Date(unix * 1000).toLocaleString(undefined, {
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export function lud16Handle(lud16: string | undefined | null): string {
  const value = (lud16 ?? '').trim()
  if (!value) return ''
  return value.split('@')[0] || value
}
