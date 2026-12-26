const HRP_AMOUNT = /^(lnbc|lntb|lnbcrt|lntbs)(\d+)([munp]?)1/i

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
