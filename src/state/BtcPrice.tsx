import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  BTC_PRICE_REFRESH_MS,
  fetchBtcUsdSpot,
  getCachedBtcUsdQuote,
  subscribeBtcUsd,
  type BtcUsdQuote,
} from '../lib/btcPrice'

interface BtcPriceContextValue {
  quote: BtcUsdQuote | null
  usdPerBtc: number | null
  refresh: () => Promise<void>
}

const BtcPriceContext = createContext<BtcPriceContextValue>({
  quote: getCachedBtcUsdQuote(),
  usdPerBtc: getCachedBtcUsdQuote()?.usdPerBtc ?? null,
  refresh: async () => {},
})

export function BtcPriceProvider({ children }: { children: ReactNode }) {
  const [quote, setQuote] = useState<BtcUsdQuote | null>(() => getCachedBtcUsdQuote())

  useEffect(() => subscribeBtcUsd(setQuote), [])

  useEffect(() => {
    let cancelled = false
    async function refresh() {
      try {
        const next = await fetchBtcUsdSpot()
        if (!cancelled) setQuote(next)
      } catch {
        if (!cancelled) setQuote(getCachedBtcUsdQuote())
      }
    }
    void refresh()
    const timer = window.setInterval(() => {
      void refresh()
    }, BTC_PRICE_REFRESH_MS)
    const onOnline = () => {
      void refresh()
    }
    window.addEventListener('online', onOnline)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('online', onOnline)
    }
  }, [])

  const value = useMemo<BtcPriceContextValue>(
    () => ({
      quote,
      usdPerBtc: quote?.usdPerBtc ?? null,
      refresh: async () => {
        try {
          setQuote(await fetchBtcUsdSpot())
        } catch {
          setQuote(getCachedBtcUsdQuote())
        }
      },
    }),
    [quote],
  )

  return <BtcPriceContext.Provider value={value}>{children}</BtcPriceContext.Provider>
}

export function useBtcPrice(): BtcPriceContextValue {
  return useContext(BtcPriceContext)
}
