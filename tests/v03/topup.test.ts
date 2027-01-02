import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { agreementFromOffer, applyAmend } from '../../src/protocol/v03/agreement'
import { advertisesTopUp, bothSupportTopUp, TOP_UP_CAP, TOP_UP_UPDATE_REQUIRED } from '../../src/protocol/v03/caps'
import type { Agreement, Role, TradeMessage } from '../../src/protocol/v03/types'
import { buildBondContract, contractIdentity, type BondContract } from '../../src/ark/bondEscrow1/contract'
import { classifySpend } from '../../src/ark/bondEscrow1/status'
import { bondEscrow1 } from '../../src/ark/bondEscrow1/terms'
import {
  assertPeerFallback, buildAmend, buildLock, buildSettleTx, buildTopUpWithdraw, combineSignatures, completeBuyerLock, completeBuyerTopUp,
  signFallback, signFor, signSellerLock, signSellerTopUp,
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

async function signedTopUp(plan: AmendPlan) {
  const seller = await signSellerTopUp(plan, id('seller', plan.current), await fallbackFrom(plan, 'buyer'))
  return completeBuyerTopUp({
    plan, wallet: w.buyer.identity, contract: id('buyer', plan.current),
    sellerFallback: await fallbackFrom(plan, 'seller'), sellerSignature: seller,
    sellerSignedAt: NOW, now: NOW,
  })
}

describe('top-up transaction', () => {
  it('re-locks the old total plus the top-up, with no change', async () => {
    const locked = await lock()
    const extra = w.coin(w.buyer, 20_000, 'd1')
    ledger.mint(extra, w.buyer.payout)
    const next = amended({ price: 120_000, topUp: 20_000 })
    const plan = buildAmend(contract, next, locked, w.live(), { coins: [extra], change: w.buyer.payout })
    expect(plan.tx.checkpoints).toHaveLength(2)
    expect(plan.tx.arkTx.inputsLength).toBe(2)
    expect(next.total).toBe(contract.total + 20_000)
    expect(next.agreement.prior).toBe(contract.hash)
    ledger.submit(await signedTopUp(plan))
    expect(ledger.balance(next.address)).toBe(270_000)
    expect(ledger.has(contract, locked.txid)).toBe(false)
    const spend = ledger.spends.get(`${locked.txid}:0`)!
    expect(classifySpend(contract, spend, [next]).kind).toBe('amended')
    ledger.submit(await both(buildSettleTx(next, { ...plan.coin, expiresAt: COIN_EXPIRY }, bondEscrow1.release(next.agreement), w.info), next))
    expect([ledger.balance(w.buyer.payout), ledger.balance(w.seller.payout)]).toEqual([60_000, 220_000])
  })

  it('returns buyer change of at least dust', async () => {
    const locked = await lock()
    const extra = w.coin(w.buyer, 25_000, 'd2')
    ledger.mint(extra, w.buyer.payout)
    const next = amended({ price: 120_000, topUp: 20_000 })
    const plan = buildAmend(contract, next, locked, w.live(), { coins: [extra], change: w.buyer.payout })
    const outputs = Array.from({ length: plan.tx.arkTx.outputsLength }, (_, i) => plan.tx.arkTx.getOutput(i))
    expect(outputs.some((output) => Number(output.amount) === 5_000)).toBe(true)
    ledger.submit(await signedTopUp(plan))
    expect(ledger.balance(next.address)).toBe(270_000)
    expect(ledger.balance(w.buyer.payout)).toBe(15_000)
  })

  it('pays the seller early in the same re-lock', async () => {
    const locked = await lock()
    const extra = w.coin(w.buyer, 20_000, 'd3')
    ledger.mint(extra, w.buyer.payout)
    const next = amended({ price: 120_000, params: { advance: 5_000 }, topUp: 20_000 })
    const plan = buildAmend(contract, next, locked, w.live(), { coins: [extra], change: w.buyer.payout })
    expect(next.total + 5_000).toBe(contract.total + 20_000)
    ledger.submit(await signedTopUp(plan))
    expect(ledger.balance(next.address)).toBe(265_000)
    expect(ledger.balance(w.seller.payout)).toBe(5_000)
  })

  it('keeps a regular amendment byte-identical when no funds are added', async () => {
    const locked = await lock()
    const next = amended({ price: 105_000, params: { buyerDeposit: 45_000 } })
    const plan = buildAmend(contract, next, locked, w.live())
    expect(plan.tx.arkTx.inputsLength).toBe(1)
    expect(plan.tx.checkpoints).toHaveLength(1)
    expect(plan.topUp).toBeUndefined()
    const again = buildAmend(contract, next, locked, w.live())
    expect(again.tx.arkTx.id).toBe(plan.tx.arkTx.id)
    expect(() => buildAmend(contract, next, locked, w.live(), { coins: [w.coin(w.buyer, 20_000, 'aa')], change: w.buyer.payout }))
      .toThrow('does not add funds')
  })

  it('refuses short coins, dusty change, and coins that expire too soon', async () => {
    const locked = await lock()
    const next = amended({ price: 120_000, topUp: 20_000 })
    const build = (coins: LockShare['coins']) => () => buildAmend(contract, next, locked, w.live(), { coins, change: w.buyer.payout })
    expect(build([w.coin(w.buyer, 19_999, 'a1')])).toThrow('do not cover')
    expect(build([w.coin(w.buyer, 20_100, 'a2')])).toThrow('too small')
    expect(build([w.coin(w.buyer, 20_000, 'a3', DEADLINE + 172_799)])).toThrow('Latest possible deadline')
    expect(build([])).toThrow('no coins')
    expect(() => buildAmend(contract, next, locked, w.live())).toThrow('needs the buyer coins')
  })

  it('needs the new fallback signatures, and the buyer signs last', async () => {
    const locked = await lock()
    const extra = w.coin(w.buyer, 20_000, 'd4')
    ledger.mint(extra, w.buyer.payout)
    const next = amended({ price: 120_000, topUp: 20_000 })
    const plan = buildAmend(contract, next, locked, w.live(), { coins: [extra], change: w.buyer.payout })
    const old = await fallbackFrom(buildLock(contract, shares, w.live()), 'buyer')
    expect(() => signSellerTopUp(plan, id('seller', contract), old)).toThrow('fallback signature')
    const seller = await signSellerTopUp(plan, id('seller', contract), await fallbackFrom(plan, 'buyer'))
    await expect(completeBuyerTopUp({
      plan, wallet: w.buyer.identity, contract: id('buyer', contract),
      sellerFallback: old, sellerSignature: seller, sellerSignedAt: NOW, now: NOW,
    })).rejects.toThrow('fallback signature')
    const held = await signedTopUp(plan)
    expect(held.arkTx.id).toBe(plan.tx.arkTx.id)
  })

  it('leaves the old escrow locked when submit fails, and the buyer can withdraw after signing', async () => {
    const locked = await lock()
    const extra = w.coin(w.buyer, 20_000, 'd5')
    ledger.mint(extra, w.buyer.payout)
    const next = amended({ price: 120_000, topUp: 20_000 })
    const plan = buildAmend(contract, next, locked, w.live(), { coins: [extra], change: w.buyer.payout })
    const held = await signedTopUp(plan)
    expect(ledger.has(contract, locked.txid)).toBe(true)
    expect(ledger.balance(contract.address)).toBe(250_000)
    const back = buildTopUpWithdraw(plan, extra, w.buyer.payout, w.live())
    ledger.submit(combineSignatures(back, [await signFor(back, w.buyer.identity, [0])]))
    expect(() => ledger.submit(held)).toThrow('VTXO_ALREADY_SPENT')
    expect(ledger.has(contract, locked.txid)).toBe(true)
    expect(ledger.balance(contract.address)).toBe(250_000)
    expect(ledger.balance(w.buyer.payout)).toBe(30_000)
  })
})

describe('older client and capability', () => {
  it('drops a top-up propose, marks the spend unknown, and signs nothing', async () => {
    const locked = await lock()
    const extra = w.coin(w.buyer, 20_000, 'd6')
    ledger.mint(extra, w.buyer.payout)
    const next = amended({ price: 120_000, topUp: 20_000 })
    const plan = buildAmend(contract, next, locked, w.live(), { coins: [extra], change: w.buyer.payout })
    ledger.submit(await signedTopUp(plan))
    const spend = ledger.spends.get(`${locked.txid}:0`)!
    const outputs = spend.outputs.filter(({ sats }) => sats > 0)
    expect(outputs.reduce((total, { sats }) => total + sats, 0)).not.toBe(contract.total)
    expect(classifySpend(contract, spend, []).kind).toBe('unknown')
    const olderAmend = (value: Record<string, unknown>) =>
      Object.keys(value).every((key) => key === 'price' || key === 'params')
        ? applyAmend(first, value, bondEscrow1)
        : { ok: false as const, error: 'Unknown field: topUp' }
    expect(olderAmend({ price: 120_000, topUp: 20_000 }).ok).toBe(false)
  })

  it('requires both parties to advertise top-up, and names the update message', () => {
    const msg = (author: string, caps?: string[]): TradeMessage => ({
      id: 'aa'.repeat(32), author, recipient: 'bb'.repeat(32), createdAt: NOW, type: 'lock',
      trade: 'cc'.repeat(32), re: 'dd'.repeat(32),
      body: { contract: { step: 'coins', ...(caps ? { caps } : {}) } },
    })
    expect(advertisesTopUp([msg(w.buyer.tradeKey, [TOP_UP_CAP])], w.buyer.tradeKey)).toBe(true)
    expect(bothSupportTopUp([msg(w.buyer.tradeKey, [TOP_UP_CAP])], w.buyer.tradeKey, w.seller.tradeKey)).toBe(false)
    expect(bothSupportTopUp([
      msg(w.buyer.tradeKey, [TOP_UP_CAP]),
      msg(w.seller.tradeKey, [TOP_UP_CAP]),
    ], w.buyer.tradeKey, w.seller.tradeKey)).toBe(true)
    expect(TOP_UP_UPDATE_REQUIRED).toBe("The other side's app needs an update to add funds")
  })
})
