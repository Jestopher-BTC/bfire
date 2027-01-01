import { ArkAddress } from '@arkade-os/sdk'
import { beforeAll, describe, expect, it } from 'vitest'
import { canonicalize, hashHex } from '../../src/protocol/v03/canonical'
import { agreementFromOffer, agreementHash, applyAmend, parseAccept, parseOfferBody } from '../../src/protocol/v03/agreement'
import { readV03Listing, v03ListingTags } from '../../src/protocol/v03/listing'
import type { Agreement } from '../../src/protocol/v03/types'
import { bondEscrow1, bondParams, expiryError, liveOperatorError, lockedTotal } from '../../src/ark/bondEscrow1/terms'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { bytesToHex } from '../../src/lib/bytes'
import { BFIRE_MAINTAINERS_FORFEIT_ARK, operatorUrlFor } from '../../src/protocol/constants'
import { DEADLINE, NOW, PROFILES, makeWorld, rng, type World } from './world'

let w: World
let first: Agreement
beforeAll(async () => {
  w = await makeWorld()
  first = agreementFromOffer('cc'.repeat(32), w.offerBody(), w.sellerParty)
})

describe('canonical form', () => {
  it('sorts keys by code unit and refuses values that differ between languages', () => {
    expect(canonicalize({ b: 1, B: 2, a: [true, null, 'é"'] })).toBe('{"B":2,"a":[true,null,"é\\""],"b":1}')
    for (const bad of [1.5, -1, -0, NaN, Infinity, 2 ** 53, undefined, () => 1, '\ud800', { a: undefined }]) {
      expect(() => canonicalize(bad)).toThrow()
    }
  })
  it('gives one hash for any key order', () => {
    expect(hashHex({ a: 1, b: { c: 2, d: 3 } })).toBe(hashHex({ b: { d: 3, c: 2 }, a: 1 }))
  })
})

describe('offer', () => {
  it('accepts valid terms', () => expect(parseOfferBody(w.offerBody(), PROFILES).ok).toBe(true))

  const params = (over: Record<string, unknown>) => () => w.offerBody({ params: { ...w.params, ...over } as never })
  const cases: [string, () => unknown][] = [
    ['an unknown field', () => ({ ...w.offerBody(), tip: 1 })],
    ['a missing field', () => { const { relays: _, ...rest } = w.offerBody(); return rest }],
    ['an unknown contract', () => w.offerBody({ contract: 'other/1' })],
    ['an extension that this app lacks', () => w.offerBody({ ext: { 'arbiter/1': {} } })],
    ['a price of zero', () => w.offerBody({ price: 0 })],
    ['a fractional price', () => w.offerBody({ price: 1.5 })],
    ['a text price', () => w.offerBody({ price: '100000' as never })],
    ['an insecure relay', () => w.offerBody({ relays: ['ws://relay.example.com'] })],
    ['a deposit below dust', params({ buyerDeposit: 329 })],
    ['no seller deposit', params({ sellerDeposit: 0 })],
    ['an early payout in the offer', params({ advance: 1000 })],
    ['a second param set', params({ bond_ratio: 1 })],
    ['a deadline in milliseconds', params({ deadline: DEADLINE * 1000 })],
    ['an insecure operator', params({ operator: 'http://mutinynet.arkade.sh' })],
    ['an operator that is not pinned', params({ operator: 'https://arkade.example.com' })],
    ['an operator key that is not pinned', params({ operatorKey: 'ff'.repeat(32) })],
    ['a second wallet of the buyer as fallback (H2)', () => w.offerBody({ params: { ...w.params, fallback: w.stranger.payout } })],
    ['a fallback for another operator', params({ fallback: 'tark1qqqq' })],
    ['a Lightning Address as fallback', params({ fallback: 'bfire@ambosspay.com' })],
    ['a fallback in upper case', () => w.offerBody({ params: { ...w.params, fallback: w.fallback.toUpperCase() } })],
    ['a fallback that pays the buyer', () => w.offerBody({ params: { ...w.params, fallback: w.buyer.payout } })],
    ['a mainnet label on a test address', params({ network: 'bitcoin' })],
    ['the operator key as buyer key', () => w.offerBody({ buyer: { key: w.buyer.tradeKey, contract: { key: w.operatorKey, payout: w.buyer.payout } } })],
  ]
  it.each(cases)('refuses %s', (_, body) => expect(parseOfferBody(body(), PROFILES).ok).toBe(false))
})

describe('pinned operators and fallbacks (H2)', () => {
  it('apply to every agreement, not only to offers', () => {
    expect(bondEscrow1.termsError(first)).toBeNull()
    for (const change of [{ fallback: w.stranger.payout }, { operator: 'https://arkade.example.com' }, { operatorKey: w.stranger.contractKey }]) {
      expect(bondEscrow1.termsError({ ...first, params: { ...first.params, ...change } })).toContain('not one that this contract accepts')
    }
  })
  it('keep the mainnet pin equal to the published maintainer address', () => {
    const [pin] = OPERATOR_PINS.bitcoin
    expect(pin!.fallback).toBe(BFIRE_MAINTAINERS_FORFEIT_ARK)
    expect(pin!.operator).toBe(operatorUrlFor('bitcoin'))
    for (const pins of Object.values(OPERATOR_PINS)) {
      for (const { operatorKey, fallback } of pins) expect(bytesToHex(ArkAddress.decode(fallback).serverPubKey)).toBe(operatorKey)
    }
  })
})

describe('accept', () => {
  const accept = (agreement: unknown) =>
    parseAccept({ body: { agreement }, offerId: 'cc'.repeat(32), offer: w.offerBody(), profile: bondEscrow1, sellerTradeKey: w.seller.tradeKey })
  it('accepts the offered terms', () => expect(accept(first).ok).toBe(true))
  it('refuses a change to any offered value', () => {
    const changes: ((a: Agreement) => unknown)[] = [
      (a) => ({ ...a, price: a.price + 1 }),
      (a) => ({ ...a, offer: 'dd'.repeat(32) }),
      (a) => ({ ...a, listing: { ...a.listing, id: 'dd'.repeat(32) } }),
      (a) => ({ ...a, buyer: { ...a.buyer, contract: { ...a.buyer.contract, payout: w.stranger.payout } } }),
      (a) => ({ ...a, params: { ...a.params, fallback: w.stranger.payout } }),
      (a) => ({ ...a, params: { ...a.params, buyerDeposit: 50_001 } }),
      (a) => ({ ...a, params: { ...a.params, deadline: DEADLINE - 1 } }),
      (a) => ({ ...a, seller: { ...a.seller, key: w.stranger.tradeKey } }),
      (a) => ({ ...a, seller: { ...a.seller, contract: { ...a.seller.contract, key: w.buyer.contractKey } } }),
      (a) => ({ ...a, seller: { ...a.seller, contract: { ...a.seller.contract, payout: w.fallback } } }),
      (a) => ({ ...a, prior: 'dd'.repeat(32) }),
      (a) => ({ ...a, note: 'hello' }),
      (a) => ({ ...a, bf: '2' }),
    ]
    for (const change of changes) expect(accept(change(first)).ok, change.toString()).toBe(false)
  })
})

describe('amendments', () => {
  const amend = (value: unknown, from = first) => applyAmend(from, value, bondEscrow1)
  it('raises the payout from the buyer deposit and leaves the locked total alone', () => {
    const result = amend({ price: 105_000, params: { buyerDeposit: 45_000 } })
    if (!result.ok) throw new Error(result.error)
    expect(lockedTotal(result.value)).toBe(250_000)
    expect(bondEscrow1.release(result.value)).toEqual({ buyer: 45_000, seller: 205_000 })
    expect(bondEscrow1.refund(result.value)).toEqual(bondEscrow1.refund(first))
  })
  it('pays only the stated part early', () => {
    const result = amend({ price: 105_000, params: { buyerDeposit: 45_000, advance: 5_000 } })
    if (!result.ok) throw new Error(result.error)
    expect(lockedTotal(result.value)).toBe(245_000)
    expect(bondEscrow1.release(result.value)).toEqual({ buyer: 45_000, seller: 200_000 })
    expect(bondEscrow1.refund(result.value)).toEqual({ buyer: 145_000, seller: 100_000 })
  })
  it.each([
    ['nothing', {}],
    ['the same values', { price: 100_000 }],
    ['new funds', { price: 105_000 }],
    ['a smaller total', { params: { buyerDeposit: 45_000 } }],
    ['the seller deposit', { params: { sellerDeposit: 1_000 } }],
    ['the fallback', { params: { fallback: 'x' } }],
    ['the operator', { params: { operatorKey: 'aa'.repeat(32) } }],
    ['a party', { seller: {} }],
    ['an earlier deadline', { params: { deadline: DEADLINE - 1 } }],
    ['a buyer deposit below dust', { price: 149_701, params: { buyerDeposit: 299 } }],
    ['an early payout below dust', { params: { advance: 329 } }],
    ['an early payout equal to the seller deposit', { params: { advance: 100_000 } }],
    ['a negative early payout', { params: { advance: -1 } }],
    ['new funds without a top-up', { price: 120_000 }],
    ['a top-up that does not match the terms', { price: 120_000, topUp: 10_000 }],
    ['a top-up below dust', { price: 100_329, topUp: 329 }],
  ])('refuses to change %s', (_, value) => expect(amend(value).ok).toBe(false))

  it('adds funds when the buyer tops up, and keeps the prior hash', () => {
    const result = amend({ price: 120_000, topUp: 20_000 })
    if (!result.ok) throw new Error(result.error)
    expect(lockedTotal(result.value)).toBe(270_000)
    expect(result.value.prior).toBe(agreementHash(first))
    expect(bondEscrow1.release(result.value)).toEqual({ buyer: 50_000, seller: 220_000 })
    const split = amend({ price: 110_000, params: { buyerDeposit: 60_000 }, topUp: 20_000 })
    if (!split.ok) throw new Error(split.error)
    expect(lockedTotal(split.value)).toBe(270_000)
  })

  it('gives new terms a new hash even when the values return to an earlier set', () => {
    const up = amend({ price: 105_000, params: { buyerDeposit: 45_000 } })
    if (!up.ok) throw new Error(up.error)
    const back = amend({ price: 100_000, params: { buyerDeposit: 50_000 } }, up.value)
    if (!back.ok) throw new Error(back.error)
    expect(bondParams(back.value)).toEqual(bondParams(first))
    expect(agreementHash(back.value)).not.toBe(agreementHash(first))
  })

  it('keeps every sat through 2,000 random amendment chains', () => {
    let applied = 0
    for (let seed = 1; seed <= 2000; seed++) {
      const r = rng(seed)
      let current = first
      let paid = 0
      for (let step = 0; step < 6; step++) {
        const p = bondParams(current)
        const n = r.int(-60_000, 60_000)
        const result = amend({
          ...(r.chance(0.6) ? { price: current.price + n } : {}),
          params: {
            ...(r.chance(0.6) ? { buyerDeposit: p.buyerDeposit - n + (r.chance(0.1) ? 1 : 0) } : {}),
            ...(r.chance(0.4) ? { advance: p.advance + r.int(-500, 40_000) } : {}),
            ...(r.chance(0.3) ? { deadline: p.deadline + r.int(-100, 100_000) } : {}),
          },
        }, current)
        if (!result.ok) continue
        applied++
        paid += bondParams(result.value).advance - p.advance
        current = result.value
        const release = bondEscrow1.release(current)
        const refund = bondEscrow1.refund(current)
        expect(lockedTotal(current) + paid, `seed ${seed}`).toBe(250_000)
        expect(release.buyer + release.seller).toBe(lockedTotal(current))
        expect(refund.buyer + refund.seller).toBe(lockedTotal(current))
        expect(paid, `seed ${seed}`).toBeLessThan(bondParams(current).sellerDeposit)
        expect(Math.min(release.buyer, release.seller, refund.buyer, refund.seller)).toBeGreaterThanOrEqual(330)
        expect(bondEscrow1.allocationError(current, release)).toBeNull()
        expect(bondEscrow1.allocationError(current, refund)).toBeNull()
      }
    }
    expect(applied).toBeGreaterThan(1000)
  }, 60_000)
})

describe('live checks', () => {
  it('refuses coins that expire too soon and an operator that changed', () => {
    expect(expiryError(DEADLINE, DEADLINE + 172_800)).toBeNull()
    expect(expiryError(DEADLINE, DEADLINE + 172_799)).toBeTruthy()
    expect(expiryError(DEADLINE, undefined)).toBeTruthy()
    const live = { signerPubkey: `03${w.operatorKey}`, unilateralExitDelay: 2048n, dust: 330n, network: 'mutinynet' }
    expect(liveOperatorError(first, live)).toBeNull()
    for (const change of [{ signerPubkey: `03${'aa'.repeat(32)}` }, { unilateralExitDelay: 1024n }, { dust: 1000n }, { network: 'bitcoin' }]) {
      expect(liveOperatorError(first, { ...live, ...change })).toBeTruthy()
    }
  })
})

describe('listings', () => {
  const event = (over: string[][] = [], drop: string[] = []) => ({
    kind: 30402,
    tags: [
      ['d', 'x'], ['status', 'active'], ['expiration', String(NOW + 100)],
      ...v03ListingTags({ tradeKey: w.seller.tradeKey, relays: ['wss://r.example'], contracts: [{ id: bondEscrow1.id, params: {} }], requiredExt: [], expiration: 0 }),
    ].filter(([name]) => !drop.includes(name!)).concat(over),
  })
  it('leave the market when they expire', () => {
    expect(readV03Listing(event(), NOW)).toMatchObject({ tradeKey: w.seller.tradeKey, expiration: NOW + 100 })
    expect(readV03Listing(event(), NOW + 100)).toBeNull()
  })
  it('need an expiry, a trade key, a relay and a contract', () => {
    for (const name of ['expiration', 'bf', 'relays', 'contract']) expect(readV03Listing(event([], [name]), NOW), name).toBeNull()
    expect(readV03Listing(event([['expiration', 'never']], ['expiration']), NOW)).toBeNull()
    expect(readV03Listing(event([['status', 'sold']], ['status']), NOW)).toBeNull()
  })
})
