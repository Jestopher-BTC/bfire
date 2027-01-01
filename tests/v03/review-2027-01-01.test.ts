import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { agreementFromOffer, applyAmend } from '../../src/protocol/v03/agreement'
import type { Agreement, Role } from '../../src/protocol/v03/types'
import { buildBondContract, contractIdentity, type BondContract } from '../../src/ark/bondEscrow1/contract'
import { classifySpend } from '../../src/ark/bondEscrow1/status'
import { bondEscrow1, bondParams } from '../../src/ark/bondEscrow1/terms'
import {
  assertPeerFallback, buildAmend, buildLock, buildSettleTx, buildTopUpWithdraw, combineSignatures, completeBuyerLock, completeBuyerTopUp,
  LOCK_WINDOW_SEC, signFallback, signFor, signSellerLock, signSellerTopUp, TOP_UP_WINDOW_SEC,
  type AmendPlan, type LiveOutpoint, type LockPlan, type LockShare,
} from '../../src/ark/bondEscrow1/transactions'
import { COIN_EXPIRY, DEADLINE, LedgerOperator, NOW, makeWorld, type World } from './world'

let w: World
let first: Agreement
let contract: BondContract
let ledger: LedgerOperator
let shares: Record<Role, LockShare>
beforeAll(async () => {
  w = await makeWorld()
  first = agreementFromOffer('cc'.repeat(32), w.offerBody(), w.sellerParty)
  contract = buildBondContract(first)
})
beforeEach(() => {
  ledger = new LedgerOperator(w.operatorKey)
  shares = {
    buyer: { coins: [w.coin(w.buyer, 90_000, 'b1'), w.coin(w.buyer, 70_000, 'b2')], change: w.buyer.payout },
    seller: { coins: [w.coin(w.seller, 100_000, 'c1')], change: w.seller.payout },
  }
  shares.buyer.coins.forEach((coin) => ledger.mint(coin, w.buyer.payout))
  shares.seller.coins.forEach((coin) => ledger.mint(coin, w.seller.payout))
})

const id = (role: Role, c: BondContract) => contractIdentity(w[role].secret, c)
const fallbackFrom = async (plan: LockPlan | AmendPlan, role: Role) =>
  assertPeerFallback(plan.fallback, await signFallback(plan.fallback, id(role, plan.fallback.contract)), role)
const amended = (value: unknown, from = first) => {
  const next = applyAmend(from, value, bondEscrow1)
  if (!next.ok) throw new Error(next.error)
  return buildBondContract(next.value)
}
async function signedLock(plan: LockPlan) {
  const seller = await signSellerLock(plan, w.seller.identity, await fallbackFrom(plan, 'buyer'))
  return completeBuyerLock({
    plan, wallet: w.buyer.identity, sellerFallback: await fallbackFrom(plan, 'seller'),
    sellerSignature: seller, sellerSignedAt: NOW, now: NOW,
  })
}
async function lock(): Promise<LiveOutpoint> {
  const plan = buildLock(contract, shares, w.live())
  expect(ledger.submit(await signedLock(plan))).toBe(plan.coin.txid)
  return { ...plan.coin, expiresAt: COIN_EXPIRY }
}
const both = async (tx: ReturnType<typeof buildSettleTx>, c: BondContract) =>
  combineSignatures(tx, [await signFor(tx, id('buyer', c), [0]), await signFor(tx, id('seller', c), [0])])

async function signedTopUp(plan: AmendPlan, now = NOW) {
  const seller = await signSellerTopUp(plan, id('seller', plan.current), await fallbackFrom(plan, 'buyer'))
  return completeBuyerTopUp({
    plan, wallet: w.buyer.identity, contract: id('buyer', plan.current),
    sellerFallback: await fallbackFrom(plan, 'seller'), sellerSignature: seller,
    sellerSignedAt: NOW, now,
  })
}


describe('review 2027-01-01: adversarial top-up', () => {
  it('F1: refuses a top-up whose change pays the seller payout', async () => {
    const locked = await lock()
    const extra = w.coin(w.buyer, 25_000, 'e1')
    ledger.mint(extra, w.buyer.payout)
    const next = amended({ price: 120_000, topUp: 20_000 })
    expect(() => buildAmend(contract, next, locked, w.live(), { coins: [extra], change: w.seller.payout }))
      .toThrow('The top-up change cannot pay the seller')
  })

  it('F1b: refuses a top-up whose change pays the neutral fallback address', async () => {
    const locked = await lock()
    const extra = w.coin(w.buyer, 25_000, 'e2')
    ledger.mint(extra, w.buyer.payout)
    const next = amended({ price: 120_000, topUp: 20_000 })
    expect(() => buildAmend(contract, next, locked, w.live(), { coins: [extra], change: bondParams(first).fallback }))
      .toThrow('The top-up change cannot pay the fallback')
  })

  it('F1c: refuses a top-up whose change pays the current or next contract', async () => {
    const locked = await lock()
    const extra = w.coin(w.buyer, 25_000, 'e5')
    ledger.mint(extra, w.buyer.payout)
    const next = amended({ price: 120_000, topUp: 20_000 })
    expect(() => buildAmend(contract, next, locked, w.live(), { coins: [extra], change: contract.address }))
      .toThrow('The top-up change cannot pay the contract')
    expect(() => buildAmend(contract, next, locked, w.live(), { coins: [extra], change: next.address }))
      .toThrow('The top-up change cannot pay the contract')
  })

  it('F1d: a valid top-up still classifies as the expected amendment', async () => {
    const locked = await lock()
    const extra = w.coin(w.buyer, 25_000, 'e6')
    ledger.mint(extra, w.buyer.payout)
    const next = amended({ price: 120_000, topUp: 20_000 })
    const plan = buildAmend(contract, next, locked, w.live(), { coins: [extra], change: w.buyer.payout })
    ledger.submit(await signedTopUp(plan))
    const spend = ledger.spends.get(`${locked.txid}:0`)!
    expect(classifySpend(contract, spend, [next])).toEqual({ kind: 'amended', next, txid: spend.txid })
    ledger.submit(await both(buildSettleTx(next, { ...plan.coin, expiresAt: COIN_EXPIRY }, bondEscrow1.release(next.agreement), w.info), next))
  })

  it('keeps the first lock on a 10-minute window and gives a top-up 24 hours', () => {
    expect(LOCK_WINDOW_SEC).toBe(10 * 60)
    expect(TOP_UP_WINDOW_SEC).toBe(24 * 60 * 60)
  })

  it('F2: a seller top-up signature expires 24 hours after approval, or at the old deadline if that is sooner', async () => {
    const locked = await lock()
    const extra = w.coin(w.buyer, 20_000, 'e3')
    ledger.mint(extra, w.buyer.payout)
    const next = amended({ price: 120_000, topUp: 20_000 })
    const plan = buildAmend(contract, next, locked, w.live(), { coins: [extra], change: w.buyer.payout })
    const sellerSig = await signSellerTopUp(plan, id('seller', plan.current), await fallbackFrom(plan, 'buyer'))
    const sellerFallback = await fallbackFrom(plan, 'seller')
    const complete = (now: number, voided = false) => completeBuyerTopUp({
      plan, wallet: w.buyer.identity, contract: id('buyer', plan.current),
      sellerFallback, sellerSignature: sellerSig,
      sellerSignedAt: NOW, now, voided,
    })
    await expect(complete(NOW + 10 * 60)).resolves.toBeTruthy()
    await expect(complete(NOW + TOP_UP_WINDOW_SEC)).rejects.toThrow('The time to add money is over')
    await expect(complete(DEADLINE + 10)).rejects.toThrow('The deadline has passed')
    await expect(complete(NOW, true)).rejects.toThrow('This top-up was cancelled')
    const signed = await complete(NOW + TOP_UP_WINDOW_SEC - 1)
    expect(ledger.submit(signed)).toBe(plan.coin.txid)
    const sellerCoin = w.coin(w.seller, 1_000, 'e4')
    expect(() => buildTopUpWithdraw(plan, sellerCoin, w.seller.payout, w.live())).toThrow('not in the top-up')
  })

  it('check: validation (not the UI cap) rejects a price raise alone, a deposit below dust, and a zero or dusty top-up', () => {
    const p = first.price, d = bondParams(first).buyerDeposit
    const bad = [
      { price: p + 1_000 },
      { price: p + d - 329, params: { buyerDeposit: 329 } },
      { price: p + d, params: { buyerDeposit: 0 } },
      { price: p + 100, topUp: 0 },
      { price: p + 100, topUp: 100 },
      { price: p + 20_000, topUp: 19_999 },
      { price: p - 1_000, params: { buyerDeposit: d + 1_000 }, topUp: 330 },
      { params: { sellerDeposit: 1 } },
      { price: -5, params: { buyerDeposit: d + p + 5 } },
    ]
    for (const amend of bad) expect(applyAmend(first, amend, bondEscrow1).ok, JSON.stringify(amend)).toBe(false)
    // The protocol still allows moving the deposit into the price down to dust. The approval screen warns under 25%.
    expect(applyAmend(first, { price: p + d - 330, params: { buyerDeposit: 330 } }, bondEscrow1).ok).toBe(true)
  })
})
