import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { agreementFromOffer, applyAmend } from '../../src/protocol/v1/agreement'
import type { Agreement } from '../../src/protocol/v1/types'
import { buildBondContract, type BondContract } from '../../src/ark/bondEscrow1/contract'
import { bondEscrow1, bondParams } from '../../src/ark/bondEscrow1/terms'
import {
  assertPeerSignature, buildAmendTx, buildExpireTx, buildLockTx, buildSettleTx, coinSigners, combineSignatures,
  lockInputIndexes, signFor, type LockShare,
} from '../../src/ark/bondEscrow1/transactions'
import type { UnsignedOffchainTx } from '../../src/ark/offchain'
import type { Role } from '../../src/protocol/v1/types'
import { DEADLINE, LedgerOperator, makeWorld, type Person, type World } from './world'

let w: World
let first: Agreement
let contract: BondContract
let ledger: LedgerOperator
let shares: Record<Role, LockShare>
let traders: string[]
beforeAll(async () => {
  w = await makeWorld()
  first = agreementFromOffer('cc'.repeat(32), w.offerBody(), w.sellerParty)
  contract = await buildBondContract(first, w.client)
  traders = [w.buyer.contractKey, w.seller.contractKey]
})
afterAll(() => w.client.dispose())
beforeEach(() => {
  ledger = new LedgerOperator(w.operatorKey)
  shares = {
    buyer: { coins: [w.coin(w.buyer, 90_000, 'b1'), w.coin(w.buyer, 70_000, 'b2')], change: w.buyer.payout },
    seller: { coins: [w.coin(w.seller, 100_000, 'c1')], change: w.seller.payout },
  }
  shares.buyer.coins.forEach((coin) => ledger.mint(coin, w.buyer.payout))
  shares.seller.coins.forEach((coin) => ledger.mint(coin, w.seller.payout))
})

const coinKeys = (role: Role) => new Map(lockInputIndexes(shares, role).map((index, i) => [index, coinSigners(shares[role].coins[i]!, w.operatorKey)]))
async function lock(): Promise<string> {
  const tx = buildLockTx(contract, shares, w.info)
  const [b, s] = await Promise.all([
    signFor(tx, w.buyer.identity, lockInputIndexes(shares, 'buyer')),
    signFor(tx, w.seller.identity, lockInputIndexes(shares, 'seller')),
  ])
  assertPeerSignature({ expected: tx, received: b, signers: coinKeys('buyer') })
  assertPeerSignature({ expected: tx, received: s, signers: coinKeys('seller') })
  return ledger.submit(combineSignatures(tx, [b, s]), [[w.seller.contractKey], [w.buyer.contractKey], [w.buyer.contractKey]])
}
const both = async (tx: UnsignedOffchainTx) =>
  combineSignatures(tx, [await signFor(tx, w.buyer.identity, [0]), await signFor(tx, w.seller.identity, [0])])
const check = (tx: UnsignedOffchainTx, received: unknown, signer: Person) =>
  assertPeerSignature({ expected: tx, received, signers: new Map([[0, [signer.contractKey]]]) })
async function amended(value: unknown, from = first) {
  const next = applyAmend(from, value, bondEscrow1)
  if (!next.ok) throw new Error(next.error)
  return buildBondContract(next.value, w.client)
}

describe('contract', () => {
  it('commits to every term', async () => {
    const same = await buildBondContract(structuredClone(first), w.client)
    expect(same.address).toBe(contract.address)
    const other = agreementFromOffer('cd'.repeat(32), w.offerBody(), w.sellerParty)
    expect((await buildBondContract(other, w.client)).address).not.toBe(contract.address)
    expect((await amended({ params: { deadline: DEADLINE + 1 } })).address).not.toBe(contract.address)
  })
})

describe('lock', () => {
  it('moves both deposits together and returns change', async () => {
    const txid = await lock()
    expect(ledger.has(contract, txid)).toBe(true)
    expect(ledger.balance(contract.address)).toBe(250_000)
    expect(ledger.balance(w.buyer.payout)).toBe(10_000)
    expect(ledger.balance(w.seller.payout)).toBe(0)
  })
  it('cannot complete with one trader', async () => {
    const tx = buildLockTx(contract, shares, w.info)
    const b = await signFor(tx, w.buyer.identity, lockInputIndexes(shares, 'buyer'))
    expect(() => ledger.submit(combineSignatures(tx, [b]), [[w.seller.contractKey], [w.buyer.contractKey], [w.buyer.contractKey]])).toThrow()
    expect(() => assertPeerSignature({ expected: tx, received: b, signers: coinKeys('seller') })).toThrow()
    expect(ledger.balance(contract.address)).toBe(0)
  })
  it('refuses a short, dusty, repeated or empty coin list', () => {
    const build = (buyer: LockShare) => () => buildLockTx(contract, { ...shares, buyer }, w.info)
    const change = w.buyer.payout
    expect(build({ coins: [w.coin(w.buyer, 149_999, 'b1')], change })).toThrow('do not cover')
    expect(build({ coins: [w.coin(w.buyer, 150_100, 'b1')], change })).toThrow('too small')
    expect(build({ coins: [w.coin(w.buyer, 80_000, 'b1'), w.coin(w.buyer, 80_000, 'b1')], change })).toThrow('two times')
    expect(build({ coins: [w.coin(w.buyer, 150_000, 'c1')], change })).toThrow('two times')
    expect(build({ coins: [], change })).toThrow('no coins')
  })
  it('lets only one of two attempts succeed when they share a coin', async () => {
    const old = buildLockTx(contract, shares, w.info)
    const sign = async (tx: UnsignedOffchainTx, s: typeof shares) =>
      combineSignatures(tx, [await signFor(tx, w.buyer.identity, lockInputIndexes(s, 'buyer')), await signFor(tx, w.seller.identity, lockInputIndexes(s, 'seller'))])
    const oldSigned = await sign(old, shares)
    const extra = w.coin(w.buyer, 100_000, 'b3')
    ledger.mint(extra, w.buyer.payout)
    const retry = { ...shares, buyer: { ...shares.buyer, coins: [shares.buyer.coins[0]!, extra] } }
    const paths = [[w.seller.contractKey], [w.buyer.contractKey], [w.buyer.contractKey]]
    ledger.submit(await sign(buildLockTx(contract, retry, w.info), retry), paths)
    expect(() => ledger.submit(oldSigned, paths)).toThrow('VTXO_ALREADY_SPENT')
    expect(ledger.balance(contract.address)).toBe(250_000)
  })
})

describe('settlement', () => {
  it.each([
    ['release', { buyer: 50_000, seller: 200_000 }],
    ['refund', { buyer: 150_000, seller: 100_000 }],
    ['all to the seller', { buyer: 0, seller: 250_000 }],
  ])('pays a %s exactly', async (_, allocation) => {
    const coin = { txid: await lock(), vout: 0 }
    ledger.submit(await both(buildSettleTx(contract, coin, allocation, w.info)), [traders])
    expect(ledger.balance(w.buyer.payout)).toBe(10_000 + allocation.buyer)
    expect(ledger.balance(w.seller.payout)).toBe(allocation.seller)
    expect(ledger.balance(contract.address)).toBe(0)
  })
  it('needs both traders', async () => {
    const tx = buildSettleTx(contract, { txid: await lock(), vout: 0 }, { buyer: 50_000, seller: 200_000 }, w.info)
    for (const person of [w.buyer, w.seller, w.stranger]) {
      const one = combineSignatures(tx, [await signFor(tx, person.identity, [0]).catch(() => ({ tx: '', checkpoints: [] }))].filter((s) => s.tx))
      expect(() => ledger.submit(one, [traders])).toThrow()
    }
  })
  it('refuses amounts that do not match the locked total', () => {
    const coin = { txid: 'ab'.repeat(32), vout: 0 }
    for (const allocation of [{ buyer: 50_000, seller: 200_001 }, { buyer: 50_000, seller: 199_999 }, { buyer: 100, seller: 249_900 }, { buyer: -1, seller: 250_001 }]) {
      expect(() => buildSettleTx(contract, coin, allocation, w.info)).toThrow()
    }
  })
})

describe('data from the other device', () => {
  const coin = { txid: 'ab'.repeat(32), vout: 0 }
  const agreed = { buyer: 150_000, seller: 100_000 }
  it('is refused when any part of the transaction differs', async () => {
    const expected = buildSettleTx(contract, coin, agreed, w.info)
    const bad: UnsignedOffchainTx[] = [
      buildSettleTx(contract, coin, { buyer: 149_999, seller: 100_001 }, w.info),
      buildSettleTx(contract, { ...coin, vout: 1 }, agreed, w.info),
      buildSettleTx(await amended({ params: { deadline: DEADLINE + 1 } }), coin, agreed, w.info),
    ]
    for (const tx of bad) await expect((async () => check(expected, await signFor(tx, w.seller.identity, [0]), w.seller))()).rejects.toThrow()
    expect(() => check(expected, null, w.seller)).toThrow()
    expect(() => check(expected, { tx: 'x', checkpoints: [] }, w.seller)).toThrow()
  })
  it('is refused without a valid signature from the correct key', async () => {
    const expected = buildSettleTx(contract, coin, agreed, w.info)
    const good = await signFor(expected, w.seller.identity, [0])
    expect(check(expected, good, w.seller)).toEqual(good)
    expect(() => check(expected, good, w.buyer)).toThrow()
    const unsigned = await signFor(expected, w.seller.identity, [])
    expect(() => check(expected, { ...good, checkpoints: unsigned.checkpoints }, w.seller)).toThrow()
    expect(() => check(expected, { ...good, tx: unsigned.tx }, w.seller)).toThrow()
  })
})

describe('amendment', () => {
  it('adjusts the payout with no payment', async () => {
    const coin = { txid: await lock(), vout: 0 }
    const next = await amended({ price: 105_000, params: { buyerDeposit: 45_000 } })
    const txid = ledger.submit(await both(buildAmendTx(contract, next, coin, w.info)), [traders])
    expect(ledger.balance(next.address)).toBe(250_000)
    expect(ledger.balance(w.seller.payout)).toBe(0)
    ledger.submit(await both(buildSettleTx(next, { txid, vout: 0 }, bondEscrow1.release(next.agreement), w.info)), [traders])
    expect([ledger.balance(w.buyer.payout), ledger.balance(w.seller.payout)]).toEqual([55_000, 205_000])
  })
  it('pays a partial amount early, stays locked, and makes old signatures useless', async () => {
    const coin = { txid: await lock(), vout: 0 }
    const oldRelease = await both(buildSettleTx(contract, coin, bondEscrow1.release(first), w.info))
    const next = await amended({ price: 105_000, params: { buyerDeposit: 45_000, advance: 5_000, deadline: DEADLINE + 604_800 } })
    const txid = ledger.submit(await both(buildAmendTx(contract, next, coin, w.info)), [traders])
    expect(ledger.balance(w.seller.payout)).toBe(5_000)
    expect(ledger.balance(next.address)).toBe(245_000)
    expect(() => ledger.submit(oldRelease, [traders])).toThrow('VTXO_ALREADY_SPENT')
    ledger.submit(await both(buildSettleTx(next, { txid, vout: 0 }, bondEscrow1.release(next.agreement), w.info)), [traders])
    expect([ledger.balance(w.buyer.payout), ledger.balance(w.seller.payout)]).toEqual([55_000, 205_000])
  })
  it('refuses terms that do not follow the current ones', async () => {
    const one = await amended({ price: 105_000, params: { buyerDeposit: 45_000 } })
    const two = await amended({ price: 106_000, params: { buyerDeposit: 44_000 } }, one.agreement)
    expect(() => buildAmendTx(contract, two, { txid: 'ab'.repeat(32), vout: 0 }, w.info)).toThrow('does not follow')
    expect(() => buildLockTx(one, shares, w.info)).toThrow('first agreement')
  })
})

describe('deadline', () => {
  it('pays only the fallback, and only after the deadline', async () => {
    const coin = { txid: await lock(), vout: 0 }
    const rule = { deadline: DEADLINE, fallback: bondParams(first).fallback }
    expect(() => buildExpireTx(contract, coin, w.info, DEADLINE - 1)).toThrow('not reached')
    const tx = combineSignatures(buildExpireTx(contract, coin, w.info, DEADLINE), [])
    expect(() => ledger.submit(tx, [[]], rule)).toThrow('DEADLINE_NOT_REACHED')
    ledger.now = DEADLINE
    ledger.submit(tx, [[]], rule)
    expect(ledger.balance(w.fallback)).toBe(250_000)
    expect(ledger.balance(w.seller.payout)).toBe(0)
  })
})
