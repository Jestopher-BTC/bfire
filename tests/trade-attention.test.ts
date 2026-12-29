/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  isRedundantFundingRetry,
  isSilentTradeSyncEvent,
  isViewingTradeInForeground,
  shouldSurfaceActionableAlert,
  shouldSurfaceTradeUpdate,
  tradeIdFromPath,
} from '../src/lib/tradeAttention'
import type { StoredTrade } from '../src/types'

function setPath(path: string) {
  window.history.replaceState({}, '', path)
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  })
}

function stubTrade(overrides: Partial<StoredTrade['trade']> = {}): StoredTrade {
  return {
    id: 'trade_abc',
    demo: false,
    trade: {
      stage: 'boarding',
      buyerBoarded: true,
      sellerBoarded: false,
      timeoutAt: null,
      ...overrides,
    },
  } as StoredTrade
}

afterEach(() => {
  setPath('/')
  setVisibility('visible')
})

describe('isViewingTradeInForeground', () => {
  it('matches the exact trade route while the tab is visible', () => {
    setVisibility('visible')
    setPath('/trades/trade_abc')
    expect(tradeIdFromPath('/trades/trade_abc')).toBe('trade_abc')
    expect(isViewingTradeInForeground('trade_abc')).toBe(true)
    expect(isViewingTradeInForeground('trade_other')).toBe(false)
  })

  it('is false on a different page or when the tab is hidden', () => {
    setPath('/trades')
    expect(isViewingTradeInForeground('trade_abc')).toBe(false)
    setPath('/listings')
    expect(isViewingTradeInForeground('trade_abc')).toBe(false)
    setPath('/trades/trade_abc')
    setVisibility('hidden')
    expect(isViewingTradeInForeground('trade_abc')).toBe(false)
  })
})

describe('shouldSurfaceTradeUpdate', () => {
  it('never surfaces ack or resync chatter', () => {
    setPath('/listings')
    setVisibility('visible')
    const next = stubTrade()
    expect(isSilentTradeSyncEvent('trade.ack')).toBe(true)
    expect(isSilentTradeSyncEvent('trade.resync')).toBe(true)
    expect(
      shouldSurfaceTradeUpdate({
        tradeId: next.id,
        eventType: 'trade.ack',
        applied: true,
        next,
      }),
    ).toBe(false)
    expect(
      shouldSurfaceTradeUpdate({
        tradeId: next.id,
        eventType: 'trade.resync',
        applied: true,
        next,
      }),
    ).toBe(false)
  })

  it('skips funding retries that do not change lock state', () => {
    setPath('/wallet')
    const previous = stubTrade()
    const next = stubTrade()
    expect(isRedundantFundingRetry('trade.fund_psbt', previous, next)).toBe(true)
    expect(isRedundantFundingRetry('trade.fund_input', previous, next)).toBe(true)
    expect(isRedundantFundingRetry('trade.fund_finalize', previous, next)).toBe(true)
    expect(
      shouldSurfaceTradeUpdate({
        tradeId: next.id,
        eventType: 'trade.fund_psbt',
        applied: true,
        previous,
        next,
      }),
    ).toBe(false)
  })

  it('still surfaces a real funding lock and a chat message when away from the trade', () => {
    setPath('/listings')
    const previous = stubTrade({ buyerBoarded: false, stage: 'accepted' })
    const locked = stubTrade({ buyerBoarded: true, stage: 'boarding' })
    expect(
      shouldSurfaceTradeUpdate({
        tradeId: locked.id,
        eventType: 'trade.fund_psbt',
        applied: true,
        previous,
        next: locked,
      }),
    ).toBe(true)
    expect(
      shouldSurfaceTradeUpdate({
        tradeId: locked.id,
        eventType: 'trade.chat',
        applied: true,
        previous: locked,
        next: locked,
      }),
    ).toBe(true)
  })

  it('suppresses updates for the trade currently on screen, but not a different trade', () => {
    setVisibility('visible')
    setPath('/trades/trade_abc')
    const next = stubTrade()
    expect(
      shouldSurfaceTradeUpdate({
        tradeId: 'trade_abc',
        eventType: 'trade.chat',
        applied: true,
        next,
      }),
    ).toBe(false)
    expect(
      shouldSurfaceTradeUpdate({
        tradeId: 'trade_other',
        eventType: 'trade.chat',
        applied: true,
        next: { ...next, id: 'trade_other' },
      }),
    ).toBe(true)
  })

  it('still surfaces trade updates when the tab is hidden', () => {
    setPath('/trades/trade_abc')
    setVisibility('hidden')
    const next = stubTrade()
    expect(
      shouldSurfaceTradeUpdate({
        tradeId: 'trade_abc',
        eventType: 'trade.accept',
        applied: true,
        next,
      }),
    ).toBe(true)
  })

  it('surfaces an ignored payout proposal when the user is not looking at that trade', () => {
    setPath('/listings')
    setVisibility('visible')
    const next = stubTrade()
    expect(
      shouldSurfaceTradeUpdate({
        tradeId: next.id,
        eventType: 'trade.split_propose',
        applied: false,
        next,
      }),
    ).toBe(true)
  })

  it('does not gate actionable error or reload alerts', () => {
    setPath('/trades/trade_abc')
    expect(shouldSurfaceActionableAlert()).toBe(true)
  })
})
