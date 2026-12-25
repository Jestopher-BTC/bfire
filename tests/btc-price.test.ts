/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  fetchBtcUsdSpot,
  formatSatsWithUsd,
  formatUsdFromSats,
  getCachedUsdPerBtc,
  resetBtcPriceCacheForTests,
  satsFromUsd,
} from '../src/lib/btcPrice'

afterEach(() => {
  resetBtcPriceCacheForTests()
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('BTC/USD pricing', () => {
  it('formats a beginner-friendly USD equivalent beside sats', () => {
    expect(formatUsdFromSats(18_000, 100_000)).toBe('~$18.00')
    expect(formatSatsWithUsd(18_000, 100_000)).toBe('~$18.00 · 18,000 sats')
    expect(formatSatsWithUsd(18_000, null)).toBe('18,000 sats')
    expect(satsFromUsd(18, 100_000)).toBe(18_000)
  })

  it('falls back from Coinbase to mempool.space and caches the last good rate', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('coinbase')) {
        return { ok: false, status: 503, json: async () => ({}) }
      }
      if (String(url).includes('mempool.space')) {
        return { ok: true, json: async () => ({ USD: 97_500 }) }
      }
      throw new Error(`unexpected ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const quote = await fetchBtcUsdSpot()
    expect(quote.usdPerBtc).toBe(97_500)
    expect(quote.source).toBe('mempool')
    expect(getCachedUsdPerBtc()).toBe(97_500)
  })

  it('keeps the cached rate when every live source fails', async () => {
    localStorage.setItem('bfire:btcUsd', JSON.stringify({ usdPerBtc: 88_000, fetchedAt: 1, source: 'coinbase' }))
    resetBtcPriceCacheForTests()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline')
      }),
    )
    const quote = await fetchBtcUsdSpot()
    expect(quote.usdPerBtc).toBe(88_000)
  })
})
