export const AMBOSS_CHECKOUT_ORIGIN = 'https://ambosspay.com'
export const AMBOSS_CHECKOUT_DEFAULT_HEIGHT = 760
export const AMBOSS_CHECKOUT_MIN_HEIGHT = 280

export type AmbossCheckoutStatus = 'paid' | 'expired' | 'failed'

export interface AmbossCheckoutHeightMessage {
  type: 'amboss:checkout:height'
  checkoutId?: string
  height: number
}

export interface AmbossCheckoutStatusMessage {
  type: 'amboss:checkout:status'
  checkoutId?: string
  status: AmbossCheckoutStatus
}

export type AmbossCheckoutMessage = AmbossCheckoutHeightMessage | AmbossCheckoutStatusMessage

export function isAmbossCheckoutUrl(value: string): boolean {
  try {
    const parsed = new URL(value.trim())
    return parsed.protocol === 'https:' && parsed.origin === AMBOSS_CHECKOUT_ORIGIN
  } catch {
    return false
  }
}

export function parseAmbossCheckoutMessage(event: Pick<MessageEvent, 'origin' | 'data'>): AmbossCheckoutMessage | null {
  if (event.origin !== AMBOSS_CHECKOUT_ORIGIN) return null
  const data = event.data
  if (!data || typeof data !== 'object') return null
  const record = data as Record<string, unknown>
  if (record.type === 'amboss:checkout:height') {
    const height = Number(record.height)
    if (!Number.isFinite(height) || height <= 0) return null
    return {
      type: 'amboss:checkout:height',
      checkoutId: typeof record.checkoutId === 'string' ? record.checkoutId : undefined,
      height,
    }
  }
  if (record.type === 'amboss:checkout:status') {
    const status = record.status
    if (status !== 'paid' && status !== 'expired' && status !== 'failed') return null
    return {
      type: 'amboss:checkout:status',
      checkoutId: typeof record.checkoutId === 'string' ? record.checkoutId : undefined,
      status,
    }
  }
  return null
}

export function clampAmbossIframeHeight(
  height: number,
  viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight,
  chromePx = 56,
): number {
  const max = Math.max(AMBOSS_CHECKOUT_MIN_HEIGHT, Math.round(viewportHeight - chromePx))
  return Math.min(max, Math.max(AMBOSS_CHECKOUT_MIN_HEIGHT, Math.round(height)))
}
