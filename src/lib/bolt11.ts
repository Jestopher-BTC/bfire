const HRP_AMOUNT = /^(lnbc|lntb|lnbcrt|lntbs)(\d+)([munp]?)1/i
const BOLT11_PREFIX = /^(lightning:)?(lnbc|lntb|lnbcrt|lntbs)/i

export function isBolt11Invoice(value: string): boolean {
  return BOLT11_PREFIX.test(value.trim())
}

export function normalizeBolt11Invoice(value: string): string {
  return value.trim().replace(/^lightning:/i, '')
}

const MULTIPLIER_BTC: Record<string, number> = {
  '': 1,
  m: 1e-3,
  u: 1e-6,
  n: 1e-9,
  p: 1e-12,
}

/** Read the invoice amount from a BOLT11 human-readable prefix. Returns null when the invoice has no amount. */
export function bolt11AmountSats(invoice: string): number | null {
  const match = HRP_AMOUNT.exec(invoice.trim())
  if (!match) return null
  const amount = Number(match[2])
  const multiplier = MULTIPLIER_BTC[match[3]?.toLowerCase() ?? '']
  if (!Number.isFinite(amount) || multiplier == null) return null
  const sats = amount * multiplier * 100_000_000
  if (!Number.isFinite(sats) || sats < 0) return null
  return Math.round(sats)
}

const MSATS_PER_BTC = 100_000_000_000n
const DIVISOR: Record<string, bigint> = { '': 1n, m: 1_000n, u: 1_000_000n, n: 1_000_000_000n, p: 1_000_000_000_000n }

/** Exact invoice amount in millisats, for payment checks. Returns null for amountless or sub-millisat invoices. */
export function bolt11AmountMsats(invoice: string): bigint | null {
  const match = HRP_AMOUNT.exec(invoice.trim())
  const divisor = DIVISOR[match?.[3]?.toLowerCase() ?? '']
  if (!match || !divisor) return null
  const scaled = BigInt(match[2]) * MSATS_PER_BTC
  return scaled % divisor === 0n ? scaled / divisor : null
}

export function swapInQuote(netSats: number, invoice: string): {
  netSats: number
  invoiceSats: number
  feeSats: number
} {
  const invoiceSats = bolt11AmountSats(invoice) ?? netSats
  return {
    netSats,
    invoiceSats,
    feeSats: Math.max(0, invoiceSats - netSats),
  }
}
