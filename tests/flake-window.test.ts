import { describe, expect, it } from 'vitest'
import { FLAKE_SEC, flakeWindowAdjective, flakeWindowPhrase } from '../src/protocol/constants'
import { formatCountdownLabel, readTradeTimer } from '../src/lib/timers'
import { depositBackCopy } from '../src/lib/tradeLedger'
import { DOC_GLOSSARY } from '../src/docs/glossary'
import { createActors, createTrade, startBoarding } from '../src/sandbox/engine'
import { sampleListings } from '../src/sandbox/samples'

describe('12-hour lock window', () => {
  it('sets FLAKE_SEC to 12 hours and derives matching copy', () => {
    expect(FLAKE_SEC).toBe(12 * 60 * 60)
    expect(flakeWindowPhrase()).toBe('12 hours')
    expect(flakeWindowAdjective()).toBe('12-hour')
    expect(DOC_GLOSSARY.find((item) => item.term === 'flake window')?.definition).toMatch(/12 hours/)
    expect(DOC_GLOSSARY.find((item) => item.term === 'flake window')?.aliases).toContain('12-hour')
  })

  it('formats a fresh boarding countdown in hours instead of mm:ss', async () => {
    const listing = sampleListings()[0]!
    const trade = await startBoarding(createTrade(listing, createActors(listing), 'buyer@wallet.com', 'seller@wallet.com', false))
    const timer = readTradeTimer(trade, trade.clock)
    expect(timer?.kind).toBe('boarding')
    expect(timer?.remaining).toBe(FLAKE_SEC)
    expect(timer?.label).toBe('12h 0m left to lock deposits')
    expect(formatCountdownLabel(90, 'boarding')).toBe('01:30 left to lock deposits')
    expect(depositBackCopy(trade, 'buyer')).toMatch(/12 hours/)
  })
})
