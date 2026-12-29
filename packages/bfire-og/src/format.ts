export function formatSats(sats: number): string {
  return `${Math.round(sats).toLocaleString('en-US')} sats`
}

export function formatDollars(usd: number): string {
  if (usd > 0 && usd < 0.01) return '<$0.01'
  const rounded = Math.round(usd * 100) / 100
  const whole = rounded >= 1000 || Number.isInteger(rounded)
  return rounded.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  })
}

export function usdFromSats(sats: number, usdPerBtc: number): number {
  return (sats / 100_000_000) * usdPerBtc
}

export interface PriceDisplay {
  hero: string
  secondary: string | null
  og: string
}

export function formatListingPrice(sats: number, usdPerBtc: number | null): PriceDisplay {
  const satsLabel = formatSats(sats)
  if (usdPerBtc && Number.isFinite(usdPerBtc) && usdPerBtc > 0) {
    const usd = formatDollars(usdFromSats(sats, usdPerBtc))
    return { hero: usd, secondary: `~${satsLabel}`, og: usd }
  }
  return { hero: satsLabel, secondary: null, og: satsLabel }
}

export function clampText(value: string, maxChars: number): string {
  const trimmed = value.replace(/\s+/g, ' ').trim()
  if (trimmed.length <= maxChars) return trimmed
  return `${trimmed.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
