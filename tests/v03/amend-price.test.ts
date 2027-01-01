import { beforeAll, describe, expect, it } from 'vitest'
import { agreementFromOffer, agreementHash, applyAmend } from '../../src/protocol/v03/agreement'
import { maySignWithoutAsking } from '../../src/protocol/v03/consent'
import { readTrade, type Trade } from '../../src/protocol/v03/trade'
import type { Agreement, ContractView, TradeMessage } from '../../src/protocol/v03/types'
import { AMEND_LOCKED_FUNDS, DUST_SATS, bondEscrow1, bondParams, lockedTotal } from '../../src/ark/bondEscrow1/terms'
import { amendLockedFundsWords, amendOverCapWords } from '../../src/components/v03/words'
import { matchedBuyerDeposit, maxPriceIncreaseSats, priceIncreaseCapError } from '../../src/components/v03/amendPrice'
import { COIN_EXPIRY, DEADLINE, NOW, PROFILES, makeWorld, type Person, type World } from './world'

const stub = (price: number, buyerDeposit: number, sellerDeposit = 100_000): Agreement => ({
  bf: '0.3',
  offer: 'aa'.repeat(32),
  listing: { id: 'bb'.repeat(32), address: `30402:${'cc'.repeat(32)}:item` },
  price,
  contract: bondEscrow1.id,
  params: { buyerDeposit, sellerDeposit, advance: 0, deadline: DEADLINE },
  buyer: { key: '11'.repeat(32), contract: {} },
  seller: { key: '22'.repeat(32), contract: {} },
  ext: {},
})

describe('matched price amendments', () => {
  it('accepts a matched raise and leaves the pot unchanged', () => {
    const current = stub(40_694, 40_694)
    const next = stub(45_694, 35_694)
    expect(bondEscrow1.amendError(current, next)).toBeNull()
    expect(lockedTotal(current)).toBe(lockedTotal(next))
    expect(current.price + bondParams(current).buyerDeposit).toBe(next.price + bondParams(next).buyerDeposit)
  })

  it('rejects a raise alone with the locked-funds rule', () => {
    const current = stub(40_694, 40_694)
    const raised = stub(45_694, 40_694)
    expect(bondEscrow1.amendError(current, raised)).toBe(AMEND_LOCKED_FUNDS)
    expect(amendLockedFundsWords()).toBe(AMEND_LOCKED_FUNDS)
  })

  it('lowers the price with a matching deposit raise and keeps the release and refund splits', () => {
    const current = stub(100_000, 50_000, 100_000)
    const next = stub(95_000, 55_000, 100_000)
    expect(bondEscrow1.amendError(current, next)).toBeNull()
    expect(lockedTotal(next)).toBe(lockedTotal(current))
    expect(bondEscrow1.release(next)).toEqual({ buyer: 55_000, seller: 195_000 })
    expect(bondEscrow1.refund(next)).toEqual({ buyer: 150_000, seller: 100_000 })
    expect(bondEscrow1.release(current)).toEqual({ buyer: 50_000, seller: 200_000 })
    expect(bondEscrow1.refund(current)).toEqual({ buyer: 150_000, seller: 100_000 })
  })
})

describe('price increase cap', () => {
  const price = 40_694
  const deposit = 40_694

  it('allows the sanity-check increase of 20,347 to 61,041 with 20,347 left', () => {
    expect(maxPriceIncreaseSats({ originalBuyerDeposit: deposit, buyerDeposit: deposit, price })).toBe(20_347)
    expect(matchedBuyerDeposit(price, deposit, 61_041)).toBe(20_347)
    expect(priceIncreaseCapError({
      originalBuyerDeposit: deposit, buyerDeposit: deposit, price, newPrice: 61_041,
    })).toBeNull()
    expect(bondEscrow1.amendError(stub(price, deposit), stub(61_041, 20_347))).toBeNull()
  })

  it('rejects one sat over the cap in the form, and still lets amendError accept a matched pair', () => {
    const over = priceIncreaseCapError({
      originalBuyerDeposit: deposit, buyerDeposit: deposit, price, newPrice: 61_042,
    })
    expect(over).toBe(amendOverCapWords({ role: 'seller', maxMove: 20_347, canAddFunds: true }))
    expect(over).toMatch(/The most you can move from the buyer deposit without adding funds is 20347 sats/)
    expect(bondEscrow1.amendError(stub(price, deposit), stub(61_042, 20_346))).toBeNull()
  })

  it('never leaves the remaining deposit below dust or 25% of the new price', () => {
    const cases = [
      { price: 40_694, deposit: 40_694, original: 40_694 },
      { price: 100_000, deposit: 30_000, original: 30_000 },
      { price: 400, deposit: 500, original: 500 },
      { price: 10_000, deposit: 8_000, original: 12_000 },
    ]
    for (const item of cases) {
      const max = maxPriceIncreaseSats({
        originalBuyerDeposit: item.original,
        buyerDeposit: item.deposit,
        price: item.price,
      })
      if (max > 0) {
        const remaining = item.deposit - max
        const newPrice = item.price + max
        expect(remaining).toBeGreaterThanOrEqual(DUST_SATS)
        expect(remaining).toBeGreaterThanOrEqual(Math.ceil(0.25 * newPrice))
        expect(max).toBeLessThanOrEqual(Math.floor(0.5 * item.original))
      }
      const over = max + 1
      const remainingOver = item.deposit - over
      const newPriceOver = item.price + over
      const floor = Math.max(DUST_SATS, Math.ceil(0.25 * newPriceOver))
      expect(
        over > Math.floor(0.5 * item.original) || remainingOver < floor,
      ).toBe(true)
    }
  })
})

describe('applyAmend and consent', () => {
  let w: World
  let first: Agreement
  let hash: string
  let offer: TradeMessage
  let accept: TradeMessage
  let count = 0
  const hex = (n: number) => n.toString(16).padStart(64, '0')
  const msg = (from: Person, type: string, re: string | null, body: Record<string, unknown>): TradeMessage => {
    const id = hex(++count)
    return { id, author: from.tradeKey, recipient: from === w.buyer ? w.seller.tradeKey : w.buyer.tradeKey, createdAt: NOW + count, type, trade: offer?.id ?? id, re, body }
  }
  const locked = (h = hash): ContractView => ({ kind: 'locked', agreementHash: h })
  const read = (messages: TradeMessage[], view: ContractView = locked()) =>
    readTrade({ tradeId: offer.id, messages, sellerTradeKey: w.seller.tradeKey, profiles: PROFILES, view, now: NOW })

  beforeAll(async () => {
    w = await makeWorld()
    first = agreementFromOffer('cc'.repeat(32), w.offerBody(), w.sellerParty)
    hash = agreementHash(first)
    offer = msg(w.buyer, 'offer', null, w.offerBody() as never)
    accept = msg(w.seller, 'accept', offer.id, { agreement: first })
  })

  it('applyAmend accepts a matched raise and refuses a raise alone', () => {
    const matched = applyAmend(first, { price: 105_000, params: { buyerDeposit: 45_000 } }, bondEscrow1)
    expect(matched.ok).toBe(true)
    if (matched.ok) expect(lockedTotal(matched.value)).toBe(lockedTotal(first))
    const alone = applyAmend(first, { price: 105_000 }, bondEscrow1)
    expect(alone.ok).toBe(false)
    if (!alone.ok) expect(alone.error).toBe(AMEND_LOCKED_FUNDS)
    const down = applyAmend(first, { price: 95_000, params: { buyerDeposit: 55_000 } }, bondEscrow1)
    expect(down.ok).toBe(true)
    if (down.ok) {
      expect(bondEscrow1.release(down.value)).toEqual({ buyer: 55_000, seller: 195_000 })
      expect(bondEscrow1.refund(down.value)).toEqual({ buyer: 150_000, seller: 100_000 })
    }
  })

  it('never auto-signs a price or deposit amendment', () => {
    const may = (from: Person, value: Record<string, unknown>, role: 'buyer' | 'seller', deadlineLimit?: number) => {
      const proposal = msg(from, 'propose', accept.id, value)
      const trade = read([offer, accept, proposal]) as Trade
      return maySignWithoutAsking({
        trade,
        proposal: trade.proposals[0]!,
        role,
        deadlineLimit,
        live: { now: NOW, fundsExpireAt: COIN_EXPIRY },
      })
    }
    expect(may(w.seller, { amend: { price: 105_000, params: { buyerDeposit: 45_000 } } }, 'buyer', DEADLINE + 9_999)).toBe(false)
    expect(may(w.buyer, { amend: { price: 105_000, params: { buyerDeposit: 45_000 } } }, 'seller', DEADLINE + 9_999)).toBe(false)
    expect(may(w.seller, { amend: { params: { buyerDeposit: 49_000 } } }, 'buyer', DEADLINE + 9_999)).toBe(false)
    expect(may(w.seller, { amend: { price: 95_000, params: { buyerDeposit: 55_000 } } }, 'buyer', DEADLINE + 9_999)).toBe(false)
    expect(may(w.seller, { amend: { price: 105_000, params: { buyerDeposit: 45_000, deadline: DEADLINE + 1000 } } }, 'buyer', DEADLINE + 9_999)).toBe(false)
  })
})
