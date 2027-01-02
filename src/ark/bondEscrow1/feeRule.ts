/**
 * The operator charges 0.2% when `expiry - now()` is greater than this many seconds.
 * Renewing only coins at or under the threshold keeps the batch free.
 * Mutinynet: `expiry - now() > 518656.0 ? amount * 0.002 : 0.0`
 * Mainnet: `expiry - now() > 2505216.0 ? amount * 0.002 : 0.0`
 */
export function freeRenewalRemainingSec(expression: string | null | undefined): number | null {
  if (!expression) return null
  const match = expression.match(/expiry\s*-\s*now\(\)\s*>\s*([0-9]+(?:\.[0-9]+)?)/i)
  if (!match) return null
  const value = Math.floor(Number(match[1]))
  return Number.isSafeInteger(value) && value > 0 ? value : null
}
