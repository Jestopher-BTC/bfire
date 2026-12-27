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

const LISTING_PUBKEY_HEX_RE = /^[0-9a-f]{64}$/

function decodeShareSegment(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function listingShareIdFromPublicPath(pathname: string): string {
  const match = pathname.match(/\/l\/([^/]+)\/([^/]+)/)
  if (!match?.[1] || !match[2]) return ''
  const pubkey = decodeShareSegment(match[1]).trim().toLowerCase()
  const dTag = decodeShareSegment(match[2])
  if (!LISTING_PUBKEY_HEX_RE.test(pubkey) || !dTag) return ''
  return `${pubkey}:${dTag}`
}

export function listingSharePath(listing: { d: string; naddr?: string; pubkey?: string }): string {
  const pubkey = listing.pubkey?.trim().toLowerCase() ?? ''
  if (LISTING_PUBKEY_HEX_RE.test(pubkey) && listing.d) {
    return `/l/${pubkey}/${encodeURIComponent(listing.d)}`
  }
  return `/item/${encodeURIComponent(listing.naddr || listing.d)}`
}

export function listingShareIdFromPath(pathname: string): string {
  if (pathname.startsWith('/item/')) {
    return decodeShareSegment(pathname.slice('/item/'.length))
  }
  return listingShareIdFromPublicPath(pathname)
}

export function listingIdFromShareInput(value: string): string {
  const raw = value.trim()
  if (!raw) return ''
  try {
    const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://bfire.org'
    const url = new URL(raw, origin)
    const publicId = listingShareIdFromPublicPath(url.pathname)
    if (publicId) return publicId
    const match = url.pathname.match(/\/item\/([^/]+)/)
    if (match?.[1]) return decodeURIComponent(match[1])
  } catch {
    // Treat the paste as a raw listing id.
  }
  const publicId = listingShareIdFromPublicPath(raw.startsWith('/') ? raw : `/${raw}`)
  if (publicId) return publicId
  return raw.replace(/^\/item\//, '')
}

export function listingPathFromShareInput(value: string): string {
  const id = listingIdFromShareInput(value)
  if (!id) return ''
  const colon = id.indexOf(':')
  if (colon === 64 && LISTING_PUBKEY_HEX_RE.test(id.slice(0, 64).toLowerCase()) && id.slice(65)) {
    return listingSharePath({ pubkey: id.slice(0, 64), d: id.slice(65) })
  }
  return `/item/${encodeURIComponent(id)}`
}
