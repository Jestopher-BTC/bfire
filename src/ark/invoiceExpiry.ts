/**
 * Live mainnet `beta-solver` refused Strike LNURL invoices that expire in ~58–60s.
 * Swaps need enough remaining lifetime to quote, lock Arkade funds, and pay Lightning.
 */
export const MIN_SOLVER_INVOICE_REMAINING_SEC = 120

export const SHORT_EXPIRY_INVOICE_MESSAGE =
  "This Lightning Address returned an invoice that expires too quickly for Arkade swaps (Strike invoices often last about 60 seconds). Use another Lightning Address such as Cash App, Primal, Zeus, Phoenix, or Amboss, or paste a longer-lived BOLT11 invoice."

export interface DecodedInvoiceExpiry {
  expiresAt: number
  remainingSec: number
  expiryWindowSec: number
}

type Bolt11Decoder = {
  decodeBolt11: (invoice: string) => { expiresAt: number }
  DEFAULT_INVOICE_EXPIRY_SECONDS: number
}

let decoderPromise: Promise<Bolt11Decoder> | null = null

function nowSec(now?: number): number {
  return now ?? Math.floor(Date.now() / 1000)
}

async function loadBolt11Decoder(): Promise<Bolt11Decoder> {
  if (!decoderPromise) {
    decoderPromise = import('@arkade-os/swap/advanced').then((advanced) => ({
      decodeBolt11: advanced.decodeBolt11,
      DEFAULT_INVOICE_EXPIRY_SECONDS: advanced.DEFAULT_INVOICE_EXPIRY_SECONDS,
    }))
  }
  return decoderPromise
}

export async function decodeInvoiceExpiry(invoice: string, now?: number): Promise<DecodedInvoiceExpiry | null> {
  const trimmed = invoice.trim()
  if (!trimmed || trimmed.includes('bfiredemomockinvoice')) return null
  try {
    const decoder = await loadBolt11Decoder()
    const facts = decoder.decodeBolt11(trimmed)
    if (!Number.isSafeInteger(facts.expiresAt)) return null
    const at = nowSec(now)
    return {
      expiresAt: facts.expiresAt,
      remainingSec: facts.expiresAt - at,
      expiryWindowSec: decoder.DEFAULT_INVOICE_EXPIRY_SECONDS,
    }
  } catch {
    return null
  }
}

export async function invoiceExpiryTooShort(
  invoice: string,
  now?: number,
  minRemainingSec = MIN_SOLVER_INVOICE_REMAINING_SEC,
): Promise<boolean> {
  const decoded = await decodeInvoiceExpiry(invoice, now)
  if (!decoded) return false
  return decoded.remainingSec < minRemainingSec
}

export async function assertInvoiceExpiryLongEnough(invoice: string, now?: number): Promise<void> {
  if (await invoiceExpiryTooShort(invoice, now)) {
    throw new Error(SHORT_EXPIRY_INVOICE_MESSAGE)
  }
}

export function isInvoiceExpiredFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  const name = error instanceof Error ? error.name : ''
  return (
    /invoice[_ ]expired/i.test(message) ||
    /invoice expired/i.test(message) ||
    /expires too quickly/i.test(message) ||
    (name === 'SwapRefusal' && /invoice_expired/i.test(message))
  )
}
