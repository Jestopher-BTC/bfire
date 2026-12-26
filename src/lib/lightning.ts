export function normalizeLightningAddress(value: string): string {
  return value.trim().toLowerCase()
}

export function isLightningAddress(value: string): boolean {
  const next = normalizeLightningAddress(value)
  return /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(next)
}

export function lightningInvoiceUri(invoice: string): string {
  const trimmed = invoice.trim()
  if (!trimmed) return ''
  return trimmed.toLowerCase().startsWith('lightning:') ? trimmed : `lightning:${trimmed}`
}

export function listingSharePath(listing: { d: string; naddr?: string }): string {
  return `/item/${encodeURIComponent(listing.naddr || listing.d)}`
}

export function listingIdFromShareInput(value: string): string {
  const raw = value.trim()
  if (!raw) return ''
  try {
    const url = new URL(raw, window.location.origin)
    const match = url.pathname.match(/\/item\/([^/]+)/)
    if (match?.[1]) return decodeURIComponent(match[1])
  } catch {
    // Treat the paste as a raw listing id.
  }
  return raw.replace(/^\/item\//, '')
}
