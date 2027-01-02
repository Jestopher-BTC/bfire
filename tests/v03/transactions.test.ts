import { CLTVMultisigTapscript, CSVMultisigTapscript, MultisigTapscript, Transaction } from '@arkade-os/sdk'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { bytesToHex, hexToBytes } from '../../src/lib/bytes'
import { decodePsbt, encodePsbt, type UnsignedOffchainTx } from '../../src/ark/offchain'
import { agreementFromOffer, applyAmend } from '../../src/protocol/v03/agreement'
import type { Agreement, Role } from '../../src/protocol/v03/types'
import { buildBondContract, contractIdentity, type BondContract } from '../../src/ark/bondEscrow1/contract'
import { addressScript, bondEscrow1 } from '../../src/ark/bondEscrow1/terms'
import {
  LOCK_WINDOW_SEC, assertPeerFallback, assertPeerSignature, buildAmend, buildLock, buildSettleTx, buildWithdraw, combineSignatures,
  completeBuyerLock, finalizeOnchainFallback, mustWithdrawLock, signAmend, signFallback, signFor, signSellerLock,
  type AmendPlan, type LiveOutpoint, type LockPlan, type LockShare, type VerifiedFallback,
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
const other = (role: Role): Role => (role === 'buyer' ? 'seller' : 'buyer')
const fallbackFrom = async (plan: LockPlan | AmendPlan, role: Role) =>
  assertPeerFallback(plan.fallback, await signFallback(plan.fallback, id(role, plan.fallback.contract)), role)
const amended = (value: unknown, from = first) => {
  const next = applyAmend(from, value, bondEscrow1)
  if (!next.ok) throw new Error(next.error)
  return buildBondContract(next.value)
}
async function signedLock(plan: LockPlan) {
  const seller = await signSellerLock(plan, w.seller.identity, await fallbackFrom(plan, 'buyer'))
  return completeBuyerLock({ plan, wallet: w.buyer.identity, sellerFallback: await fallbackFrom(plan, 'seller'), sellerSignature: seller, sellerSignedAt: NOW, now: NOW })
}
async function lock(): Promise<LiveOutpoint> {
  const plan = buildLock(contract, shares, w.live())
  expect(ledger.submit(await signedLock(plan))).toBe(plan.coin.txid)
  return { ...plan.coin, expiresAt: COIN_EXPIRY }
}
const both = async (tx: UnsignedOffchainTx, c: BondContract) =>
  combineSignatures(tx, [await signFor(tx, id('buyer', c), [0]), await signFor(tx, id('seller', c), [0])])
async function amend(next: BondContract, coin: LiveOutpoint, from = contract) {
  const plan = buildAmend(from, next, coin, w.live())
  const parts = []
  for (const role of ['buyer', 'seller'] as const) parts.push(await signAmend(plan, id(role, from), await fallbackFrom(plan, other(role))))
  ledger.submit(combineSignatures(plan.tx, parts))
  return { plan, coin: { ...plan.coin, expiresAt: COIN_EXPIRY } }
}

describe('contract', () => {
  const leaf = (name: 'settle' | 'expire' | 'exit') => contract.leaves[name][1].subarray(0, -1)
  it('needs both traders on every path (C1)', () => {
    const traders = [contract.signers.buyer, contract.signers.seller]
    const keys = (pubkeys: Uint8Array[]) => pubkeys.map((key) => bytesToHex(key))
    const expire = CLTVMultisigTapscript.decode(leaf('expire')).params
    expect(keys(MultisigTapscript.decode(leaf('settle')).params.pubkeys)).toEqual([...traders, w.operatorKey])
    expect(keys(expire.pubkeys)).toEqual([...traders, w.operatorKey])
    expect(expire.absoluteTimelock).toBe(BigInt(DEADLINE))
    expect(keys(CSVMultisigTapscript.decode(leaf('exit')).params.pubkeys)).toEqual(traders)
    expect(contract.script.scripts).toHaveLength(3)
  })
  it('commits to every term', () => {
    expect(buildBondContract(structuredClone(first)).address).toBe(contract.address)
    const same = agreementFromOffer('cd'.repeat(32), w.offerBody(), w.sellerParty)
    expect(buildBondContract(same).address).not.toBe(contract.address)
    expect(amended({ price: 105_000, params: { buyerDeposit: 45_000 } }).address).not.toBe(contract.address)
    expect(contract.signers.buyer).not.toBe(w.buyer.contractKey)
  })
  it('gives the traders keys that they can sign with', async () => {
    for (const role of ['buyer', 'seller'] as const) {
      expect(bytesToHex(await id(role, contract).xOnlyPublicKey())).toBe(contract.signers[role])
    }
  })
})

describe('fallback', () => {
  it('pays only the fallback, only after the deadline, with signatures made before the lock', async () => {
    const plan = buildLock(contract, shares, w.live())
    const parts = [(await fallbackFrom(plan, 'buyer')).signature, (await fallbackFrom(plan, 'seller')).signature]
    ledger.submit(await signedLock(plan))
    const expire = combineSignatures(plan.fallback.offchain, parts.map((part) => part.offchain))
    ledger.now = DEADLINE - 1
    expect(() => ledger.submit(expire)).toThrow('TIMELOCK_NOT_REACHED')
    ledger.now = DEADLINE
    ledger.submit(expire)
    expect(ledger.balance(w.fallback)).toBe(250_000)
  })
  it('cannot be made by the operator, one trader or a stranger', async () => {
    const plan = buildLock(contract, shares, w.live())
    ledger.submit(await signedLock(plan))
    ledger.now = DEADLINE
    const { offchain } = plan.fallback
    expect(() => ledger.submit(combineSignatures(offchain, []))).toThrow()
    for (const role of ['buyer', 'seller'] as const) {
      const one = await signFor(offchain, id(role, contract), [0])
      expect(() => ledger.submit(combineSignatures(offchain, [one]))).toThrow()
    }
    expect(ledger.balance(contract.address)).toBe(250_000)
  })
  it('has a Bitcoin version that needs no operator and holds both time locks (M4)', async () => {
    const plan = buildLock(contract, shares, w.live())
    const parts = [(await fallbackFrom(plan, 'buyer')).signature, (await fallbackFrom(plan, 'seller')).signature]
    const tx = finalizeOnchainFallback(plan.fallback, parts)
    const input = tx.getInput(0)
    expect([bytesToHex(input.txid!), input.index]).toEqual([plan.coin.txid, 0])
    expect(tx.lockTime).toBe(DEADLINE)
    expect(input.sequence).toBe(0x400000 | (2048 / 512))
    expect(bytesToHex(tx.getOutput(0).script!)).toBe(bytesToHex(addressScript(w.fallback)))
    expect(tx.getOutput(0).amount).toBe(250_000n)
    expect(tx.outputsLength).toBe(2)
    expect(input.finalScriptWitness!.map((item) => item.length)).toEqual([64, 64, contract.leafScripts.exit.length / 2, 33 + 32 * contract.leaves.exit[0].merklePath.length])
    expect(Transaction.fromRaw(tx.extract(), { allowUnknownOutputs: true }).id).toBe(plan.fallback.onchain.id)
    expect(() => finalizeOnchainFallback(plan.fallback, [parts[0]!])).toThrow('seller signature is missing')
  })
  it('is refused if any part is missing, false, or for another contract output', async () => {
    const plan = buildLock(contract, shares, w.live())
    const good = await signFallback(plan.fallback, id('seller', contract))
    const other = buildLock(buildBondContract(agreementFromOffer('cd'.repeat(32), w.offerBody(), w.sellerParty)), shares, w.live())
    const wrong = await signFallback(other.fallback, id('seller', other.contract))
    // Valid signatures for this fallback, but from the buyer.
    const buyer = await signFallback(plan.fallback, id('buyer', contract))
    for (const bad of [null, {}, { offchain: good.offchain }, { onchain: good.onchain }, wrong, buyer, { ...good, onchain: wrong.onchain }, { ...good, offchain: wrong.offchain }, { ...good, onchain: encodePsbt(plan.fallback.onchain) }]) {
      expect(() => assertPeerFallback(plan.fallback, bad, 'seller')).toThrow()
    }
    expect(() => assertPeerFallback(plan.fallback, good, 'buyer')).toThrow()
  })
})

describe('lock', () => {
  it('moves both deposits together and returns change', async () => {
    const coin = await lock()
    expect(ledger.has(contract, coin.txid)).toBe(true)
    expect(ledger.balance(contract.address)).toBe(250_000)
    expect(ledger.balance(w.buyer.payout)).toBe(10_000)
  })
  it('gets no signature before the other trader signed the fallback', async () => {
    const plan = buildLock(contract, shares, w.live())
    const retry = buildLock(contract, { ...shares, buyer: { ...shares.buyer, coins: [w.coin(w.buyer, 150_000, 'b9')] } }, w.live())
    const old = await fallbackFrom(retry, 'buyer')
    expect(() => signSellerLock(plan, w.seller.identity, old)).toThrow('fallback signature')
    expect(() => signSellerLock(plan, w.seller.identity, undefined as unknown as VerifiedFallback)).toThrow('fallback signature')
    const seller = await signSellerLock(plan, w.seller.identity, await fallbackFrom(plan, 'buyer'))
    const complete = (over: object) => completeBuyerLock({ plan, wallet: w.buyer.identity, sellerFallback: old, sellerSignature: seller, sellerSignedAt: NOW, now: NOW, ...over })
    await expect(complete({})).rejects.toThrow('fallback signature')
    const sellerFallback = await fallbackFrom(plan, 'seller')
    await expect(complete({ sellerFallback, sellerSignature: null })).rejects.toThrow()
    await expect(complete({ sellerFallback, now: NOW + LOCK_WINDOW_SEC })).rejects.toThrow('time to lock is over')
    await expect(complete({ sellerFallback })).resolves.toBeTruthy()
  })
  it('cannot be submitted late, because the seller takes a coin back (M5)', async () => {
    const plan = buildLock(contract, shares, w.live())
    const held = await signedLock(plan)
    expect(mustWithdrawLock(NOW, NOW + LOCK_WINDOW_SEC - 1)).toBe(false)
    expect(mustWithdrawLock(NOW, NOW + LOCK_WINDOW_SEC)).toBe(true)
    const coin = shares.seller.coins[0]!
    const back = buildWithdraw(plan, 'seller', coin, w.seller.payout, w.live())
    ledger.submit(combineSignatures(back, [await signFor(back, w.seller.identity, [0])]))
    expect(() => ledger.submit(held)).toThrow('VTXO_ALREADY_SPENT')
    expect(ledger.balance(w.seller.payout)).toBe(100_000)
    expect(ledger.balance(w.buyer.payout)).toBe(160_000)
    expect(() => buildWithdraw(plan, 'seller', w.coin(w.seller, 100_000, 'c9'), w.seller.payout, w.live())).toThrow('not in the lock')
  })
  it('stops when a live check fails (M3)', () => {
    const build = (over: object, at = NOW, s = shares) => () => buildLock(contract, s, { operator: { ...w.info, ...over }, now: at })
    expect(build({})).not.toThrow()
    expect(build({ signerPubkey: `02${w.buyer.contractKey}` })).toThrow('changed its key')
    expect(build({ unilateralExitDelay: 512n })).toThrow('exit delay')
    expect(build({ dust: 331n })).toThrow('minimum amount')
    expect(build({ network: 'bitcoin' })).toThrow('different network')
    expect(build({}, DEADLINE - 86_400)).toThrow('too late')
    for (const expiry of [DEADLINE + 172_799, Number.NaN, undefined as unknown as number]) {
      const seller = { ...shares.seller, coins: [{ ...shares.seller.coins[0]!, expiresAt: expiry }] }
      expect(build({}, NOW, { ...shares, seller })).toThrow(/expire/)
    }
  })
  it('refuses a short, dusty, repeated or empty coin list', () => {
    const build = (buyer: LockShare) => () => buildLock(contract, { ...shares, buyer }, w.live())
    const change = w.buyer.payout
    expect(build({ coins: [w.coin(w.buyer, 149_999, 'b1')], change })).toThrow('do not cover')
    expect(build({ coins: [w.coin(w.buyer, 150_100, 'b1')], change })).toThrow('too small')
    expect(build({ coins: [w.coin(w.buyer, 80_000, 'b1'), w.coin(w.buyer, 80_000, 'b1')], change })).toThrow('two times')
    expect(build({ coins: [w.coin(w.buyer, 150_000, 'c1')], change })).toThrow('two times')
    expect(build({ coins: [], change })).toThrow('no coins')
  })
  it('lets only one of two attempts succeed when they share a coin', async () => {
    const old = await signedLock(buildLock(contract, shares, w.live()))
    const extra = w.coin(w.buyer, 100_000, 'b3')
    ledger.mint(extra, w.buyer.payout)
    const retry = { ...shares, buyer: { ...shares.buyer, coins: [shares.buyer.coins[0]!, extra] } }
    ledger.submit(await signedLock(buildLock(contract, retry, w.live())))
    expect(() => ledger.submit(old)).toThrow('VTXO_ALREADY_SPENT')
    expect(ledger.balance(contract.address)).toBe(250_000)
  })
})

describe('settlement', () => {
  it.each([
    ['release', { buyer: 50_000, seller: 200_000 }],
    ['refund', { buyer: 150_000, seller: 100_000 }],
    ['all to the seller', { buyer: 0, seller: 250_000 }],
  ])('pays a %s exactly', async (_, allocation) => {
    const coin = await lock()
    ledger.submit(await both(buildSettleTx(contract, coin, allocation, w.info), contract))
    expect(ledger.balance(w.buyer.payout)).toBe(10_000 + allocation.buyer)
    expect(ledger.balance(w.seller.payout)).toBe(allocation.seller)
    expect(ledger.balance(contract.address)).toBe(0)
  })
  it('needs both traders', async () => {
    const tx = buildSettleTx(contract, await lock(), { buyer: 50_000, seller: 200_000 }, w.info)
    for (const role of ['buyer', 'seller'] as const) {
      const one = await signFor(tx, id(role, contract), [0])
      expect(() => ledger.submit(combineSignatures(tx, [one]))).toThrow()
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
  const check = (expected: UnsignedOffchainTx, received: unknown, role: Role) =>
    assertPeerSignature({ expected, received, signers: new Map([[0, [contract.signers[role]]]]) })
  it('is refused when any part of the transaction differs', async () => {
    const expected = buildSettleTx(contract, coin, agreed, w.info)
    const later = amended({ params: { deadline: DEADLINE + 1 } })
    const bad: [UnsignedOffchainTx, BondContract][] = [
      [buildSettleTx(contract, coin, { buyer: 149_999, seller: 100_001 }, w.info), contract],
      [buildSettleTx(contract, { ...coin, vout: 1 }, agreed, w.info), contract],
      [buildSettleTx(later, coin, agreed, w.info), later],
    ]
    for (const [tx, c] of bad) await expect((async () => check(expected, await signFor(tx, id('seller', c), [0]), 'seller'))()).rejects.toThrow()
    expect(() => check(expected, null, 'seller')).toThrow()
    expect(() => check(expected, { tx: 'x', checkpoints: [] }, 'seller')).toThrow()
  })
  it('is refused without a valid signature from the correct key', async () => {
    const expected = buildSettleTx(contract, coin, agreed, w.info)
    const good = await signFor(expected, id('seller', contract), [0])
    expect(() => check(expected, good, 'seller')).not.toThrow()
    expect(() => check(expected, good, 'buyer')).toThrow()
    const unsigned = await signFor(expected, id('seller', contract), [])
    expect(() => check(expected, { ...good, checkpoints: unsigned.checkpoints }, 'seller')).toThrow()
    expect(() => check(expected, { ...good, tx: unsigned.tx }, 'seller')).toThrow()
  })
  it('is refused when it signs another leaf, and adds nothing else (L6)', async () => {
    const expected = buildSettleTx(contract, coin, agreed, w.info)
    const good = await signFor(expected, id('seller', contract), [0])
    // Sign the same transaction through a different leaf of the same contract.
    const swapLeaf = async (tx: Transaction, leaf: 'exit' | 'expire') => {
      const copy = Transaction.fromPSBT(tx.toPSBT())
      copy.updateInput(0, { tapLeafScript: undefined }, true)
      copy.updateInput(0, { tapLeafScript: [contract.leaves[leaf]] }, true)
      expect(copy.getInput(0).tapLeafScript).toHaveLength(1)
      return encodePsbt(await id('seller', contract).sign(copy, [0]))
    }
    for (const leaf of ['exit', 'expire'] as const) {
      const wrong = await swapLeaf(expected.checkpoints[0]!, leaf)
      expect(decodePsbt(wrong).id).toBe(expected.checkpoints[0]!.id)
      expect(() => check(expected, { ...good, checkpoints: [wrong] }, 'seller')).toThrow('different spend path')
    }
    const noisy = decodePsbt(good.tx)
    noisy.updateInput(0, { unknown: [[{ type: 0xfc, key: new Uint8Array([1, 2, 3]) }, new Uint8Array([9])]] } as never, true)
    const clean = check(expected, { ...good, tx: encodePsbt(noisy) }, 'seller')
    expect(clean.tx).toBe(check(expected, good, 'seller').tx)
  })
})

describe('amendment', () => {
  it('adjusts the payout with no payment', async () => {
    const next = amended({ price: 105_000, params: { buyerDeposit: 45_000 } })
    const { coin } = await amend(next, await lock())
    expect(ledger.balance(next.address)).toBe(250_000)
    expect(ledger.balance(w.seller.payout)).toBe(0)
    ledger.submit(await both(buildSettleTx(next, coin, bondEscrow1.release(next.agreement), w.info), next))
    expect([ledger.balance(w.buyer.payout), ledger.balance(w.seller.payout)]).toEqual([55_000, 205_000])
  })
  it('pays a partial amount early, stays locked, makes old signatures useless, and has a new fallback', async () => {
    const locked = await lock()
    const oldRelease = await both(buildSettleTx(contract, locked, bondEscrow1.release(first), w.info), contract)
    const next = amended({ price: 105_000, params: { buyerDeposit: 45_000, advance: 5_000, deadline: DEADLINE + 604_800 } })
    const { plan } = await amend(next, locked)
    expect(ledger.balance(w.seller.payout)).toBe(5_000)
    expect(ledger.balance(next.address)).toBe(245_000)
    expect(() => ledger.submit(oldRelease)).toThrow('VTXO_ALREADY_SPENT')
    const parts = [(await fallbackFrom(plan, 'buyer')).signature.offchain, (await fallbackFrom(plan, 'seller')).signature.offchain]
    const expire = combineSignatures(plan.fallback.offchain, parts)
    ledger.now = DEADLINE + 1
    expect(() => ledger.submit(expire)).toThrow('TIMELOCK_NOT_REACHED')
    ledger.now = DEADLINE + 604_800
    ledger.submit(expire)
    expect(ledger.balance(w.fallback)).toBe(245_000)
  })
  it('gets no signature before the other trader signed the new fallback', async () => {
    const coin = await lock()
    const plan = buildAmend(contract, amended({ params: { deadline: DEADLINE + 1 } }), coin, w.live())
    const old = await fallbackFrom(buildLock(contract, shares, w.live()), 'seller')
    expect(() => signAmend(plan, id('buyer', contract), old)).toThrow('fallback signature')
  })
  it('stops when the operator could take a published checkpoint sooner than the exit delay', () => {
    const pubkeys = [hexToBytes(w.info.forfeitPubkey).subarray(-32)]
    const live = (value: bigint) => {
      const checkpointTapscript = bytesToHex(CSVMultisigTapscript.encode({ pubkeys, timelock: { type: 'seconds', value } }).script)
      return { ...w.live(), operator: { ...w.info, checkpointTapscript } }
    }
    const coin = { txid: 'ab'.repeat(32), vout: 0, expiresAt: COIN_EXPIRY }
    const later = amended({ params: { deadline: DEADLINE + 1 } })
    expect(() => buildLock(contract, shares, live(1536n))).toThrow('checkpoint delay')
    expect(() => buildAmend(contract, later, coin, live(1536n))).toThrow('checkpoint delay')
    expect(buildLock(contract, shares, live(2048n)).contract).toBe(contract)
    expect(buildAmend(contract, later, coin, live(2048n)).fallback).toBeTruthy()
  })
  it('stops when a live check fails (M3, L7)', () => {
    const coin = { txid: 'ab'.repeat(32), vout: 0, expiresAt: COIN_EXPIRY }
    const late = COIN_EXPIRY - 172_800
    const build = (deadline: number, over: object = {}, at = NOW) => () =>
      buildAmend(contract, amended({ params: { deadline } }), { ...coin, ...over }, { operator: w.info, now: at })
    expect(build(late)).not.toThrow()
    expect(build(late + 1)).toThrow('Latest possible deadline')
    expect(build(DEADLINE + 1, { expiresAt: undefined })).toThrow('does not show')
    expect(build(DEADLINE + 1, {}, DEADLINE)).toThrow('deadline has passed')
    expect(() => buildAmend(contract, amended({ params: { deadline: DEADLINE + 1 } }), coin, { operator: { ...w.info, signerPubkey: `02${w.buyer.contractKey}` }, now: NOW })).toThrow('changed its key')
  })
  it('refuses terms that do not follow the current ones', () => {
    const coin = { txid: 'ab'.repeat(32), vout: 0, expiresAt: COIN_EXPIRY }
    const one = amended({ price: 105_000, params: { buyerDeposit: 45_000 } })
    const two = amended({ price: 106_000, params: { buyerDeposit: 44_000 } }, one.agreement)
    expect(() => buildAmend(contract, two, coin, w.live())).toThrow('does not follow')
    expect(() => buildLock(one, shares, w.live())).toThrow('first agreement')
  })
})
