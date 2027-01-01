import { describe, expect, it } from 'vitest'
import {
  isV03TradeCompleted,
  newestFirst,
  v02TradeActivityAt,
  v03TradeActivityAt,
} from '../src/lib/tradesList'
import type { TradeSummary } from '../src/state/v03/desk'
import type { StoredTrade } from '../src/types'

function v03(state: string, extras: Partial<TradeSummary['record']> = {}): TradeSummary {
  return {
    record: {
      v: 1,
      id: extras.id ?? 'aa'.repeat(32),
      role: 'buyer',
      peer: '66'.repeat(32),
      relays: [],
      tradeKeyName: 'trade',
      contractKeyName: 'contract',
      listing: {},
      sent: extras.sent ?? [],
      received: extras.received ?? [],
      lockApproved: true,
      attempts: [],
      fallbacks: {},
      place: extras.place ?? { kind: 'none' },
      fees: {},
      lookAt: 0,
      slowAt: 0,
      offeredAt: extras.offeredAt,
      closed: extras.closed,
    },
    trade: { state } as TradeSummary['trade'],
  }
}

describe('trades list classification and order', () => {
  it('treats only known finished v0.3 states as completed', () => {
    expect(isV03TradeCompleted(v03('settled', { closed: false }))).toBe(true)
    expect(isV03TradeCompleted(v03('expired'))).toBe(true)
    expect(isV03TradeCompleted(v03('ended'))).toBe(true)
    expect(isV03TradeCompleted(v03('offered'))).toBe(false)
    expect(isV03TradeCompleted(v03('accepted'))).toBe(false)
    expect(isV03TradeCompleted(v03('locked'))).toBe(false)
  })

  it('keeps ambiguous v0.3 states active, including closed:true with a live state', () => {
    expect(isV03TradeCompleted(v03('locked', { closed: true, place: { kind: 'published', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) } }))).toBe(false)
    expect(isV03TradeCompleted(v03('locked', { place: { kind: 'unknown', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) } }))).toBe(false)
    expect(isV03TradeCompleted(v03('mystery'))).toBe(false)
    expect(isV03TradeCompleted({ record: v03('locked').record, trade: { state: undefined } as unknown as TradeSummary['trade'] })).toBe(false)
  })

  it('sorts by the latest sent or received message, then creation time', () => {
    const older = v03('locked', {
      id: 'old',
      sent: [{ rumor: { id: '1', pubkey: 'a', created_at: 10, kind: 1, tags: [], content: '' }, tries: 1, sentAt: 10, nextAt: 11 }],
    })
    const newer = v03('offered', {
      id: 'new',
      received: [{ id: '2', author: 'b', recipient: 'a', createdAt: 50, type: 'offer', trade: '2', re: null, body: {} }],
    })
    const created = v03('accepted', { id: 'created', offeredAt: 20 })
    expect(newestFirst([older, newer, created], v03TradeActivityAt).map((item) => item.record.id)).toEqual(['new', 'created', 'old'])
  })

  it('sorts v0.2 trades by latest handshake or chat time', () => {
    const older = { id: 'old', updatedAt: 5, trade: { handshake: [{ createdAt: 10 }], chat: [], listing: {} } } as unknown as StoredTrade
    const newer = { id: 'new', updatedAt: 5, trade: { handshake: [{ createdAt: 8 }], chat: [{ createdAt: 40 }], listing: {} } } as unknown as StoredTrade
    expect(newestFirst([older, newer], v02TradeActivityAt).map((item) => item.id)).toEqual(['new', 'old'])
  })
})
