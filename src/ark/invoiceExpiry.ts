export const SOLVER_EXPIRY_HINT = 'Paste a BOLT11 invoice or try another Lightning Address.'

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

/** Keep the solver's own expiry error and add a short recovery hint. */
export function solverExpiryErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message.trim() : String(error ?? '').trim()
  const message = raw || 'invoice_expired'
  if (message.includes(SOLVER_EXPIRY_HINT)) return message
  const punctuated = /[.!?]$/.test(message) ? message : `${message}.`
  return `${punctuated} ${SOLVER_EXPIRY_HINT}`
}
