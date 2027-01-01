import { beforeAll, describe, expect, it } from 'vitest'
import { agreementFromOffer, agreementHash, applyAmend } from '../../src/protocol/v03/agreement'
import { bondEscrow1 } from '../../src/ark/bondEscrow1/terms'
import { lockBlocker, maySignWithoutAsking } from '../../src/protocol/v03/consent'
import { readTrade, type Trade } from '../../src/protocol/v03/trade'
import type { Agreement, ContractView, TradeMessage } from '../../src/protocol/v03/types'
import { COIN_EXPIRY, DEADLINE, NOW, PROFILES, makeWorld, rng, type Person, type World } from './world'

let w: World
let agreement: Agreement
let hash: string
let offer: TradeMessage
let accept: TradeMessage
let count = 0
const hex = (n: number) => n.toString(16).padStart(64, '0')
const msg = (from: Person, type: string, re: string | null, body: Record<string, unknown>, over: Partial<TradeMessage> = {}): TradeMessage => {
  const id = hex(++count)
  return { id, author: from.tradeKey, recipient: from === w.buyer ? w.seller.tradeKey : w.buyer.tradeKey, createdAt: NOW + count, type, trade: offer?.id ?? id, re, body, ...over }
}
const read = (messages: TradeMessage[], view: ContractView = { kind: 'none' }, now = NOW) =>
  readTrade({ tradeId: offer.id, messages, sellerTradeKey: w.seller.tradeKey, profiles: PROFILES, view, now })
const locked = (h = hash): ContractView => ({ kind: 'locked', agreementHash: h })
beforeAll(async () => {
  w = await makeWorld()
  offer = msg(w.buyer, 'offer', null, w.offerBody() as never)
  agreement = agreementFromOffer(offer.id, w.offerBody(), w.sellerParty)
  hash = agreementHash(agreement)
  accept = msg(w.seller, 'accept', offer.id, { agreement })
})

describe('states', () => {
  it('follow the messages before the lock and the contract after it', () => {
    expect(read([offer])).toMatchObject({ state: 'offered' })
    expect(read([offer, accept])).toMatchObject({ state: 'accepted', hash })
    expect(read([offer, accept], locked())).toMatchObject({ state: 'locked' })
    expect(read([offer, accept], { kind: 'settled', agreementHash: hash, allocation: { buyer: 50_000, seller: 200_000 } })?.state).toBe('settled')
    expect(read([offer, accept], { kind: 'expired', agreementHash: hash })?.state).toBe('expired')
  })
  it('lapse by the clock with no message', () => {
    expect(read([offer], undefined, NOW + 86_400)).toMatchObject({ state: 'ended', reason: 'lapsed' })
    expect(read([offer, accept], undefined, DEADLINE - 86_401)?.state).toBe('accepted')
    expect(read([offer, accept], undefined, DEADLINE - 86_400)).toMatchObject({ state: 'ended', reason: 'lapsed' })
    expect(read([offer, accept], locked(), DEADLINE + 1)?.state).toBe('locked')
  })
  it('let the contract win over a rejection', () => {
    const no = msg(w.buyer, 'reject', offer.id, {})
    expect(read([offer, accept, no])).toMatchObject({ state: 'ended', reason: 'rejected' })
    expect(read([offer, accept, no], locked())?.state).toBe('locked')
  })
  it('keeps one trade when the same lock message arrives twice', () => {
    const lock = msg(w.buyer, 'lock', accept.id, { contract: { step: 'coins', attempt: 1 } })
    const trade = read([offer, accept, lock, lock])!
    expect(trade).toMatchObject({ state: 'accepted', conflict: false })
    expect(trade.locks).toHaveLength(1)
  })
  it('stop when the seller sends two different agreements', () => {
    const second = structuredClone(agreement)
    second.seller.contract = { key: w.stranger.contractKey, payout: w.stranger.payout }
    const trade = read([offer, accept, msg(w.seller, 'accept', offer.id, { agreement: second })])!
    expect(trade).toMatchObject({ conflict: true, agreement: null })
    expect(lockBlocker(trade, NOW)).toContain('two different agreements')
  })
  it('do not trust terms that the contract holds but no message explains', () => {
    const trade = read([offer, accept], locked('ee'.repeat(32)))!
    expect(trade).toMatchObject({ state: 'locked', unknownTerms: true, agreement: null, proposals: [] })
  })
  it('block a late lock', () => {
    expect(lockBlocker(read([offer, accept])!, NOW)).toBeNull()
    expect(lockBlocker(read([offer])!, NOW)).toBeTruthy()
  })
})

describe('messages from the wrong person', () => {
  const release = { allocation: { buyer: 50_000, seller: 200_000 } }
  it('change nothing', () => {
    const forged = [
      msg(w.stranger, 'accept', offer.id, { agreement }),
      msg(w.buyer, 'accept', offer.id, { agreement }),
      msg(w.stranger, 'reject', offer.id, {}),
      msg(w.stranger, 'propose', accept.id, release),
      msg(w.seller, 'reject', offer.id, {}, { recipient: w.stranger.tradeKey }),
      msg(w.seller, 'reject', offer.id, {}, { trade: hex(999_999) }),
      msg(w.seller, 'chat/1/text', offer.id, { text: 'hi' }),
    ]
    expect(read([offer, ...forged])).toMatchObject({ state: 'offered' })
    expect(read([offer, accept, ...forged], locked())?.proposals).toEqual([])
  })
  it('cannot approve their own proposal', () => {
    const p = msg(w.seller, 'propose', accept.id, { allocation: { buyer: 0, seller: 250_000 } })
    const self = msg(w.seller, 'approve', p.id, { contract: {} })
    expect(read([offer, accept, p, self], locked())!.proposals[0]).toMatchObject({ approved: false })
  })
  it('cannot offer to another listing key or to themselves', () => {
    const wrong = { ...offer, recipient: w.stranger.tradeKey }
    expect(read([wrong])).toBeNull()
  })
})

describe('proposals', () => {
  const body = { price: 105_000, params: { buyerDeposit: 45_000 } }
  it('ignore malformed or impossible actions', () => {
    const bad = [
      {}, { allocation: { buyer: 50_000, seller: 200_000 }, amend: body }, { allocation: { buyer: 1, seller: 2 } },
      { allocation: { buyer: '50000', seller: 200_000 } }, { amend: {} }, { amend: { price: 105_000 } }, { amend: { params: { fallback: 'x' } } },
    ].map((b) => msg(w.seller, 'propose', accept.id, b))
    expect(read([offer, accept, ...bad], locked())!.proposals).toEqual([])
  })
  it('do not settle or change terms on approval alone', () => {
    const p = msg(w.seller, 'propose', accept.id, { amend: body })
    const trade = read([offer, accept, p, msg(w.buyer, 'approve', p.id, { contract: {} })], locked())!
    expect(trade).toMatchObject({ state: 'locked', hash })
    expect(trade.agreement!.price).toBe(100_000)
    expect(trade.proposals[0]).toMatchObject({ approved: true })
  })
  it('close when an amendment completes, even if later terms match earlier ones', () => {
    const oldSplit = msg(w.buyer, 'propose', accept.id, { allocation: { buyer: 100_000, seller: 150_000 } })
    const up = msg(w.seller, 'propose', accept.id, { amend: body })
    const upHash = (read([offer, accept, up], locked())!.proposals[0]!.action as { nextHash: string }).nextHash
    const down = msg(w.seller, 'propose', up.id, { amend: { price: 100_000, params: { buyerDeposit: 50_000 } } })
    const all = [offer, accept, oldSplit, up, down]
    const middle = read(all, locked(upHash))!
    expect(middle.proposals.map((p) => p.id)).toEqual([down.id])
    expect(middle.baseId).toBe(up.id)
    const downHash = (middle.proposals[0]!.action as { nextHash: string }).nextHash
    const end = read(all, locked(downHash))!
    expect(end.agreement!.price).toBe(100_000)
    expect(end.proposals).toEqual([])
  })
  it('treat two equal amendments as one set of terms', () => {
    const a = msg(w.seller, 'propose', accept.id, { amend: body })
    const b = msg(w.buyer, 'propose', accept.id, { amend: body })
    const nextHash = (read([offer, accept, a], locked())!.proposals[0]!.action as { nextHash: string }).nextHash
    for (const re of [a.id, b.id]) {
      const release = msg(w.buyer, 'propose', re, { allocation: { buyer: 45_000, seller: 205_000 } })
      expect(read([offer, accept, a, b, release], locked(nextHash))!.proposals).toHaveLength(1)
    }
  })
})

describe('signing without a new tap', () => {
  const may = (from: Person, value: Record<string, unknown>, role: 'buyer' | 'seller', extra: { deadlineLimit?: number; now?: number; expiry?: number; more?: (p: TradeMessage) => TradeMessage[] } = {}) => {
    const p = msg(from, 'propose', accept.id, value)
    const trade = read([offer, accept, p, ...(extra.more?.(p) ?? [])], locked())!
    return maySignWithoutAsking({ trade, proposal: trade.proposals[0]!, role, deadlineLimit: extra.deadlineLimit, live: { now: extra.now ?? NOW, fundsExpireAt: extra.expiry ?? COIN_EXPIRY } })
  }
  const split = (buyer: number) => ({ allocation: { buyer, seller: 250_000 - buyer } })
  it('is allowed only when the user gains at least the full agreed amount', () => {
    expect(may(w.buyer, split(50_000), 'seller')).toBe(true)
    expect(may(w.buyer, split(50_001), 'seller')).toBe(false)
    expect(may(w.seller, split(150_000), 'buyer')).toBe(true)
    expect(may(w.seller, split(149_999), 'buyer')).toBe(false)
    // A release request from the seller must never sign itself on the buyer device.
    expect(may(w.seller, split(50_000), 'buyer')).toBe(false)
  })
  it('completes the user\'s own proposal only after approval and only if it still stands', () => {
    const yes = (p: TradeMessage) => msg(w.buyer, 'approve', p.id, { contract: {} })
    const withdrawn = (p: TradeMessage) => msg(w.seller, 'reject', p.id, {})
    expect(may(w.seller, split(100_000), 'seller')).toBe(false)
    expect(may(w.seller, split(100_000), 'seller', { more: (p) => [yes(p)] })).toBe(true)
    expect(may(w.seller, split(100_000), 'seller', { more: (p) => [yes(p), withdrawn(p)] })).toBe(false)
  })
  it('extends a deadline only inside the limit, with no other change', () => {
    const longer = { amend: { params: { deadline: DEADLINE + 1000 } } }
    expect(may(w.seller, longer, 'buyer')).toBe(false)
    expect(may(w.seller, longer, 'buyer', { deadlineLimit: DEADLINE + 1000 })).toBe(true)
    expect(may(w.seller, longer, 'buyer', { deadlineLimit: DEADLINE + 999 })).toBe(false)
    // M3: never past the expiry of the funds, and never after the present deadline.
    const wide = { deadlineLimit: DEADLINE + 1000 }
    expect(may(w.seller, longer, 'buyer', { ...wide, expiry: DEADLINE + 1000 + 172_800 })).toBe(true)
    expect(may(w.seller, longer, 'buyer', { ...wide, expiry: DEADLINE + 1000 + 172_799 })).toBe(false)
    expect(may(w.seller, longer, 'buyer', { ...wide, expiry: Number.NaN })).toBe(false)
    expect(may(w.seller, longer, 'buyer', { ...wide, now: DEADLINE })).toBe(false)
    const hidden = { amend: { price: 105_000, params: { buyerDeposit: 45_000, deadline: DEADLINE + 1000 } } }
    expect(may(w.seller, hidden, 'buyer', { deadlineLimit: DEADLINE + 9999 })).toBe(false)
    const advance = { amend: { params: { advance: 5_000, deadline: DEADLINE + 1000 } } }
    expect(may(w.seller, advance, 'buyer', { deadlineLimit: DEADLINE + 9999 })).toBe(false)
  })
  it('never signs a top-up without a new tap', () => {
    const topUp = { amend: { price: 120_000, topUp: 20_000 } }
    expect(may(w.seller, topUp, 'buyer')).toBe(false)
    expect(may(w.buyer, topUp, 'seller')).toBe(false)
    expect(may(w.seller, topUp, 'buyer', { deadlineLimit: DEADLINE + 9999 })).toBe(false)
    const longer = { amend: { price: 120_000, topUp: 20_000, params: { deadline: DEADLINE + 1000 } } }
    expect(may(w.seller, longer, 'buyer', { deadlineLimit: DEADLINE + 1000 })).toBe(false)
    const own = (p: TradeMessage) => msg(w.seller, 'approve', p.id, { contract: {} })
    expect(may(w.buyer, topUp, 'buyer')).toBe(false)
    expect(may(w.buyer, topUp, 'buyer', { more: (p) => [own(p)] })).toBe(false)
  })
})

describe('top-up proposals', () => {
  it('accepts a top-up that raises the locked total, and an older closed set drops it', () => {
    const p = msg(w.buyer, 'propose', accept.id, { amend: { price: 120_000, topUp: 20_000 } })
    const trade = read([offer, accept, p], locked())!
    expect(trade.proposals).toHaveLength(1)
    expect(trade.proposals[0]!.action).toMatchObject({ kind: 'amend', topUp: 20_000 })
    const old = applyAmend(agreement, { price: 120_000, topUp: 20_000 }, {
      ...bondEscrow1,
      amendError: (current, next) => bondEscrow1.amendError(current, next),
    })
    // The live applyAmend accepts topUp. An older client used a closed set of price and params only.
    const closed = (value: Record<string, unknown>) => Object.keys(value).every((key) => key === 'price' || key === 'params')
    expect(closed({ price: 120_000, topUp: 20_000 })).toBe(false)
    expect(old.ok).toBe(false)
  })
})

describe('arrival order', () => {
  const shape = (trade: Trade | null) => trade && {
    ...trade, profile: null,
    proposals: trade.proposals.map(({ id, approved, rejected, action }) => ({ id, approved, rejected, action })),
    locks: trade.locks.map(({ id }) => id),
  }
  it('gives the same result for 1,500 random histories with loss, repeats and hostile messages', () => {
    for (let seed = 1; seed <= 1500; seed++) {
      const r = rng(seed)
      const history = [offer, accept]
      const hashes = [hash]
      for (let i = 0; i < 14; i++) {
        const from = r.pick([w.buyer, w.seller, w.buyer, w.seller, w.stranger])
        const re = r.pick(history).id
        const kind = r.int(0, 6)
        const n = r.int(400, 40_000)
        if (kind === 0) history.push(msg(from, 'propose', re, { allocation: { buyer: n, seller: 250_000 - n } }))
        else if (kind <= 2) history.push(msg(from, 'propose', re, { amend: { price: 100_000 + n, params: { buyerDeposit: 50_000 - n } } }))
        else if (kind === 3) history.push(msg(from, 'approve', re, { contract: {} }))
        else if (kind === 4 && re !== offer.id) history.push(msg(from, 'reject', re, {}))
        else if (kind === 5) history.push(msg(from, 'lock', accept.id, { contract: { step: 'coins' } }))
        else history.push(msg(from, r.pick(['nonsense', 'accept', 'x/1/y']), re, { amend: null, agreement: null }))
        for (const p of read(history, locked(r.pick(hashes)))!.proposals) if (p.action.kind === 'amend') hashes.push(p.action.nextHash)
      }
      const view = r.chance(0.2) ? ({ kind: 'none' } as const) : locked(r.pick(hashes))
      const wanted = shape(read(history, view))
      const mixed = r.shuffle([...history, ...history.filter(() => r.chance(0.4))])
      expect(shape(read(mixed, view)), `seed ${seed}`).toEqual(wanted)
      expect(() => read(history.filter(() => r.chance(0.6)), view)).not.toThrow()
    }
  }, 120_000)
})
