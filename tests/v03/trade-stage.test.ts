import { describe, expect, it } from 'vitest'
import { alertsFor } from '../../src/components/v03/alerts'
import { stageOf, type ViewerState } from '../../src/components/v03/stage'
import { errorWords, faultWords, leftWords } from '../../src/components/v03/words'
import { CHAT_TEXT_TYPE } from '../../src/protocol/v03/chat'
import type { TradeSummary } from '../../src/state/v03/desk'

const release = { buyer: 1_000, seller: 6_000 }
const refund = { buyer: 6_000, seller: 1_000 }
const locked = (more: Partial<ViewerState> = {}): ViewerState => ({ state: 'locked', reason: null, placeKind: 'locked', handOver: 'ship', release, refund, ...more })
const settle = (from: 'buyer' | 'seller', allocation = release, approved = false) => ({ from, approved, rejected: false, action: { kind: 'settle' as const, allocation } })

const every: ViewerState[] = [
  { state: 'offered', reason: null },
  { state: 'accepted', reason: null, lockApproved: true },
  { state: 'accepted', reason: null, lockApproved: false },
  { state: 'accepted', reason: null, conflict: true },
  ...(['ship', 'meet', 'digital', 'none'] as const).flatMap((handOver) => [
    locked({ handOver }), locked({ handOver, hasPlace: true }), locked({ handOver, hasPlace: true, sent: true }), locked({ handOver, hasPlace: true, sent: true, arrived: true }),
  ]),
  locked({ proposals: [settle('buyer')] }), locked({ proposals: [settle('buyer', refund)] }), locked({ proposals: [settle('seller', refund)] }),
  locked({ proposals: [settle('seller', refund, true)] }),
  locked({ placeKind: 'published' }), locked({ placeKind: 'unknown' }),
  { state: 'settled', reason: null, paid: release, release, refund }, { state: 'settled', reason: null, paid: refund, release, refund },
  { state: 'expired', reason: null }, { state: 'ended', reason: 'rejected' }, { state: 'ended', reason: 'lapsed' },
]

describe('v0.3 stages', () => {
  it('gives every state a headline in plain words, for both people', () => {
    for (const state of every) {
      for (const role of ['buyer', 'seller'] as const) {
        const stage = stageOf(role, state)
        const all = [stage.headline, stage.lead, stage.label, stage.alert?.title, stage.alert?.body].join(' ')
        expect(stage.headline.length).toBeGreaterThan(5)
        expect(all).not.toMatch(/operator|fallback|relay|nostr|escrow|vtxo|sats|phone|—/i)
      }
    }
  })

  it('asks at most one person to act on a shipped trade', () => {
    for (const state of [locked(), locked({ hasPlace: true }), locked({ hasPlace: true, sent: true }), locked({ hasPlace: true, sent: true, arrived: true })]) {
      expect([stageOf('buyer', state).turn, stageOf('seller', state).turn].sort()).toEqual(['them', 'you'])
    }
  })

  it('never asks the seller to approve the full payment, because the app signs it', () => {
    expect(stageOf('seller', locked({ proposals: [settle('buyer')] })).key).toBe('finishing')
    // Less than the full payment is a question.
    expect(stageOf('seller', locked({ proposals: [settle('buyer', { buyer: 1_001, seller: 5_999 })] })).key).toBe('answer')
  })

  it('explains errors and faults without internal text, and keeps an unknown reason of a user step', () => {
    expect(errorWords('fetch failed')).toMatch(/Check your connection/)
    expect(errorWords('The offer has ended')).toBe('The offer has ended')
    expect(faultWords('This device has no exit copy')).not.toMatch(/exit/)
    expect(faultWords(undefined)).toBeNull()
    expect(leftWords(7_200, 0)).toBe('2 hours left.')
    expect(leftWords(86_400 * 5, 0)).toBe('5 days left.')
    expect(leftWords(1, 2)).toBe('The time is up.')
  })
})

describe('v0.3 alerts', () => {
  const now = 1_000_000
  const trade = (over: { state?: string; role?: 'buyer' | 'seller'; deadline?: number; chats?: number }): TradeSummary => ({
    record: {
      id: 't1', role: over.role ?? 'seller', peer: 'p', sent: [], lockApproved: true, place: { kind: over.state === 'locked' ? 'locked' : 'none' },
      received: Array.from({ length: over.chats ?? 0 }, () => ({ type: CHAT_TEXT_TYPE })), listing: { tags: [['title', 'Secret lamp']] },
    },
    trade: {
      state: over.state ?? 'offered', reason: null, conflict: false, proposals: [], offer: { ext: {}, buyer: { key: 'b' } },
      agreement: over.state === 'locked' ? { ext: {}, seller: { key: 's' } } : null,
      profile: { deadline: () => over.deadline ?? now + 10 * 86_400, release: () => release, refund: () => refund },
    },
  }) as unknown as TradeSummary

  it('tells a seller about a new offer once, and never names the item or the price', () => {
    const first = alertsFor({}, [trade({})], now)
    expect(first.alerts.map((item) => item.title)).toEqual(['You have an offer'])
    expect(JSON.stringify(first.alerts)).not.toMatch(/lamp|\d{3}/)
    expect(alertsFor(first.seen, [trade({})], now).alerts).toEqual([])
  })

  it('is silent for older trades that a restore brings back', () => {
    expect(alertsFor({}, [trade({ state: 'locked' })], now).alerts).toEqual([])
  })

  it('tells about a message', () => {
    const { seen } = alertsFor({}, [trade({ state: 'locked' })], now)
    expect(alertsFor(seen, [trade({ state: 'locked', chats: 1 })], now).alerts[0]?.title).toBe('You have a message')
  })

  it('warns at 48, 24 and 6 hours, one time each, and again after the last day moves', () => {
    const deadline = now + 60 * 3600
    let seen = alertsFor({}, [trade({ state: 'locked', deadline })], now).seen
    const at = (hours: number, end = deadline) => {
      const result = alertsFor(seen, [trade({ state: 'locked', deadline: end })], end - hours * 3600)
      seen = result.seen
      return result.alerts.length
    }
    expect([at(50), at(47), at(46), at(23), at(22), at(5), at(4)]).toEqual([0, 1, 0, 1, 0, 1, 0])
    expect([at(60, deadline + 7 * 86_400), at(47, deadline + 7 * 86_400)]).toEqual([0, 1])
  })
})
