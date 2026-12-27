import { useSyncExternalStore } from 'react'
import { loadJson, saveJson } from './storage'
import { formatSats } from './format'
import { getCachedUsdPerBtc } from './btcPrice'

export type PriceUnit = 'usd' | 'sats'

const KEY = 'priceUnit'
const listeners = new Set<() => void>()

export function priceUnit(): PriceUnit {
  return loadJson<PriceUnit>(KEY, 'usd') === 'sats' ? 'sats' : 'usd'
}

export function setPriceUnit(unit: PriceUnit): void {
  saveJson(KEY, unit)
  for (const listener of listeners) listener()
}

export function usePriceUnit(): PriceUnit {
  return useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }, priceUnit)
}

/** Dollars without needless cents: $78, $78.40, $1,850. */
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

/** One currency, the one the person chose. Falls back to sats when there is no live rate. */
export function formatAmount(sats: number, usdPerBtc: number | null = getCachedUsdPerBtc(), unit: PriceUnit = priceUnit()): string {
  if (unit === 'sats' || !usdPerBtc) return formatSats(sats)
  return formatDollars((sats / 100_000_000) * usdPerBtc)
}
