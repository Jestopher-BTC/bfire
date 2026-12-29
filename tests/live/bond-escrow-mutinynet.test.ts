/**
 * Funded trades on Mutinynet, with test coins only (Gate B in docs/protocol/implementation-plan.md).
 *
 *   BFIRE_LIVE_TESTS=1 BFIRE_FUNDED_KEYS=/path/keys.json npx vitest run tests/live/
 *
 * The key file has 32-byte hex keys for `treasury`, `buyer` and `seller`. Keep it outside the repository.
 * Send at least 60,000 test sats to the treasury address first. The report names every transaction.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { MultisigTapscript, SingleKey, RestIndexerProvider, getAllNormalizedVtxos, isVtxoSpent, toXOnly } from '@arkade-os/sdk'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { bytesToHex, hexToBytes } from '../../src/lib/bytes'
import { readOperatorInfo } from '../../src/ark/madEscrow'
import { exitDelayFromOperator, walletVtxoAddress, walletVtxoScript } from '../../src/ark/madVtxo'
import { buildUnsignedOffchainTx, serverUnrollFromInfo, type UnsignedOffchainTx } from '../../src/ark/offchain'
import type { FundingCoin } from '../../src/ark/funding'
import { agreementFromOffer, applyAmend, parseOfferBody } from '../../src/protocol/v03/agreement'
import type { Allocation, OfferBody, Role } from '../../src/protocol/v03/types'
import { BondService } from '../../src/ark/bondEscrow1/service'
import { buildBondContract, contractIdentity, type BondContract } from '../../src/ark/bondEscrow1/contract'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { addressScript, bondEscrow1, bondParams } from '../../src/ark/bondEscrow1/terms'
import {
  assertPeerFallback, assertPeerSignature, buildAmend, buildLock, buildSettleTx, buildWithdraw, combineSignatures, completeBuyerLock,
  signAmend, signFallback, signFor, signSellerLock,
  type FallbackPlan, type LiveOutpoint, type LockPlan, type Outpoint,
} from '../../src/ark/bondEscrow1/transactions'
import { PROFILES } from '../v03/world'

const [PIN] = OPERATOR_PINS.mutinynet
const OPERATOR = PIN!.operator
const KEYS = process.env.BFIRE_FUNDED_KEYS
const RUN = process.env.BFIRE_LIVE_TESTS === '1' && Boolean(KEYS)
const PRICE = 10_000
const now = () => Math.floor(Date.now() / 1000)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type Name = 'treasury' | 'buyer' | 'seller' | 'fallback'
interface Wallet { secret: string; identity: SingleKey; key: string; address: string }

describe.skipIf(!RUN)('funded trades on Mutinynet', () => {
  const wallets = {} as Record<Name, Wallet>
  const report: Record<string, unknown>[] = []
  const indexer = new RestIndexerProvider(OPERATOR)
  let info: Awaited<ReturnType<typeof readOperatorInfo>>
  let operatorKey: string
  let service: BondService
  let serial = now()

  const log = (test: string, step: string, value: string) => report.push({ test, step, value })
  const coins = async (wallet: Wallet): Promise<FundingCoin[]> => {
    const exitDelay = exitDelayFromOperator(info)
    const script = walletVtxoScript({ ownerPubkey: wallet.key, serverPubkey: operatorKey, exitDelay })
    const leaf = script.findLeaf(bytesToHex(MultisigTapscript.encode({ pubkeys: [wallet.key, operatorKey].map(hexToBytes) }).script))
    const found = await getAllNormalizedVtxos(indexer, [bytesToHex(script.pkScript)])
    return found.filter((c) => !isVtxoSpent(c) && !c.isSwept && !c.isUnrolled).map(({ txid, vout, value }) => ({ txid, vout, value, tapLeafScript: leaf, tapTree: script.encode() }))
  }
  const balance = async (wallet: Wallet) => (await coins(wallet)).reduce((sum, { value }) => sum + value, 0)
  const settledBalance = async (wallet: Wallet, wanted: number) => {
    for (let i = 0; i < 20 && (await balance(wallet)) !== wanted; i++) await sleep(500)
    return balance(wallet)
  }
  const send = async (from: Wallet, outputs: [Wallet, number][]) => {
    const inputs = await coins(from)
    const change = inputs.reduce((sum, { value }) => sum + value, 0) - outputs.reduce((sum, [, sats]) => sum + sats, 0)
    if (change < 0) throw new Error(`Send test coins to ${from.address}`)
    const tx = buildUnsignedOffchainTx(
      inputs, [...outputs, [from, change] as [Wallet, number]].filter(([, sats]) => sats > 0).map(([to, sats]) => ({ script: addressScript(to.address), amount: BigInt(sats) })),
      serverUnrollFromInfo(info, 'mutinynet'),
    )
    return service.submit(combineSignatures(tx, [await signFor(tx, from.identity, inputs.map((_, i) => i))]))
  }

  const terms = (deadline: number): OfferBody => ({
    listing: { id: 'aa'.repeat(32), address: `30402:${'bb'.repeat(32)}:test-${serial++}` },
    price: PRICE,
    contract: bondEscrow1.id,
    params: {
      network: 'mutinynet', operator: OPERATOR, operatorKey, exitDelay: Number(info.unilateralExitDelay),
      buyerDeposit: 5_000, sellerDeposit: 5_000, deadline, advance: 0, fallback: wallets.fallback.address,
    },
    buyer: { key: '44'.repeat(32), contract: { key: wallets.buyer.key, payout: wallets.buyer.address } },
    ext: {}, expires: now() + 600, relays: ['wss://relay.example.com'],
  })
  const agree = (deadline: number) => {
    const offer = parseOfferBody(terms(deadline), PROFILES)
    if (!offer.ok) throw new Error(offer.error)
    const id = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
    return buildBondContract(agreementFromOffer(id, offer.value.offer, { key: '55'.repeat(32), contract: { key: wallets.seller.key, payout: wallets.seller.address } }))
  }
  const id = (role: Role, contract: BondContract) => contractIdentity(wallets[role].secret, contract)
  /** `early` moves only this device's clock, so that a short deadline can be tested. */
  const plan = async (contract: BondContract, early = false): Promise<LockPlan> => {
    const share = async (role: Role) => ({ coins: await service.liveCoins(await coins(wallets[role])), change: wallets[role].address })
    const live = await service.live()
    const at = early ? { ...live, now: bondParams(contract.agreement).deadline - 90_000 } : live
    return buildLock(contract, { buyer: await share('buyer'), seller: await share('seller') }, at)
  }
  const exchange = async (fallback: FallbackPlan) => {
    const from = async (role: Role) => assertPeerFallback(fallback, await signFallback(fallback, id(role, fallback.contract)), role)
    return { buyer: await from('buyer'), seller: await from('seller') }
  }
  const signLock = async (lock: LockPlan) => {
    const saved = await exchange(lock.fallback)
    const sellerSignature = await signSellerLock(lock, wallets.seller.identity, saved.buyer)
    const signed = await completeBuyerLock({ plan: lock, wallet: wallets.buyer.identity, sellerFallback: saved.seller, sellerSignature, sellerSignedAt: now(), now: now() })
    return { signed, saved }
  }
  const lock = async (test: string, contract: BondContract, early = false) => {
    const built = await plan(contract, early)
    const { signed, saved } = await signLock(built)
    const txid = await service.submit(signed)
    log(test, 'lock', txid)
    const status = await service.status(contract, txid)
    if (status.kind !== 'locked') throw new Error(`The lock is ${status.kind}`)
    return { coin: status.coin, fallback: built.fallback, saved }
  }
  const sign = async (tx: UnsignedOffchainTx, contract: BondContract) => {
    const parts = []
    for (const role of ['buyer', 'seller'] as const) {
      parts.push(assertPeerSignature({ expected: tx, received: await signFor(tx, id(role, contract), [0]), signers: new Map([[0, [contract.signers[role]]]]) }))
    }
    return combineSignatures(tx, parts)
  }
  const settle = async (test: string, contract: BondContract, coin: Outpoint, allocation: Allocation) => {
    const txid = await service.submit(await sign(buildSettleTx(contract, coin, allocation, info), contract))
    log(test, 'settle', txid)
    expect(await service.status(contract, coin.txid)).toMatchObject({ kind: 'spent', txid, result: { kind: 'settled', allocation } })
    return txid
  }
  const amend = async (test: string, contract: BondContract, coin: LiveOutpoint, value: unknown, early = false) => {
    const next = applyAmend(contract.agreement, value, bondEscrow1)
    if (!next.ok) throw new Error(next.error)
    const target = buildBondContract(next.value)
    const live = await service.live()
    const built = buildAmend(contract, target, coin, early ? { ...live, now: bondParams(contract.agreement).deadline - 1 } : live)
    const saved = await exchange(built.fallback)
    const txid = await service.submit(combineSignatures(built.tx, [
      await signAmend(built, id('buyer', contract), saved.seller), await signAmend(built, id('seller', contract), saved.buyer),
    ]))
    log(test, 'amend', txid)
    const status = await service.status(contract, coin.txid, () => [target])
    if (status.kind !== 'locked') throw new Error(`The amendment is ${status.kind}`)
    expect(status.coin.txid).toBe(txid)
    return { contract: target, coin: status.coin, fallback: built.fallback, saved }
  }
  /** One hour more than the last lock time, which is 24 hours before the deadline. */
  const day = () => now() + 90_000

  beforeAll(async () => {
    // The Mutinynet fallback key is public, so the test can use its coins again.
    const keys = { ...(JSON.parse(readFileSync(KEYS!, 'utf8')) as Record<Name, string>), fallback: '33'.repeat(32) }
    info = await readOperatorInfo(OPERATOR)
    operatorKey = bytesToHex(toXOnly(hexToBytes(info.signerPubkey), 'operator'))
    for (const name of ['treasury', 'buyer', 'seller', 'fallback'] as const) {
      const identity = SingleKey.fromHex(keys[name])
      const key = bytesToHex(await identity.xOnlyPublicKey())
      wallets[name] = { secret: keys[name], identity, key, address: walletVtxoAddress({ ownerPubkey: key, serverPubkey: operatorKey, exitDelay: exitDelayFromOperator(info), network: 'mutinynet' }) }
    }
    expect(wallets.fallback.address).toBe(PIN!.fallback)
    service = BondService.connect(OPERATOR)
    if ((await balance(wallets.fallback)) > 0) await send(wallets.fallback, [[wallets.buyer, await balance(wallets.fallback)]])
    // Fund only if the two traders together have too little. They keep their coins between runs.
    if ((await balance(wallets.buyer)) + (await balance(wallets.seller)) < 60_000) {
      log('setup', 'fund', await send(wallets.treasury, [[wallets.buyer, 40_000], [wallets.seller, 20_000]]))
    }
    for (let i = 0; i < 20 && (await balance(wallets.seller)) < 5_000; i++) await sleep(500)
  }, 120_000)
  /** Releases move the buyer's coins to the seller. Move them back, so that every case can start. */
  beforeEach(async () => {
    const [buyer, seller] = [await balance(wallets.buyer), await balance(wallets.seller)]
    if (buyer >= 30_000 || seller <= 20_000) return
    await send(wallets.seller, [[wallets.buyer, seller - 20_000]])
    await settledBalance(wallets.buyer, buyer + seller - 20_000)
  }, 60_000)
  afterAll(() => {
    if (process.env.BFIRE_FUNDED_REPORT) writeFileSync(process.env.BFIRE_FUNDED_REPORT, `${JSON.stringify(report, null, 2)}\n`)
  })

  const cases: [string, Allocation][] = [
    ['release', { buyer: 5_000, seller: 15_000 }],
    ['refund', { buyer: 15_000, seller: 5_000 }],
    ['split', { buyer: 9_000, seller: 11_000 }],
    ['split that pays one side 0', { buyer: 0, seller: 20_000 }],
  ]
  it.each(cases)('1 and 2: %s', async (name, allocation) => {
    const before = [await balance(wallets.buyer), await balance(wallets.seller)]
    const contract = agree(day())
    const { coin } = await lock(name, contract)
    await settle(name, contract, coin, allocation)
    expect(await settledBalance(wallets.buyer, before[0]! - 15_000 + allocation.buyer)).toBe(before[0]! - 15_000 + allocation.buyer)
    expect(await settledBalance(wallets.seller, before[1]! - 5_000 + allocation.seller)).toBe(before[1]! - 5_000 + allocation.seller)
  }, 120_000)

  it('3: adjusts the payout, moves no money, then releases', async () => {
    const contract = agree(day())
    const { coin } = await lock('adjust', contract)
    const seller = await balance(wallets.seller)
    const next = await amend('adjust', contract, coin, { price: 11_000, params: { buyerDeposit: 4_000 } })
    expect(await balance(wallets.seller)).toBe(seller)
    await settle('adjust', next.contract, next.coin, bondEscrow1.release(next.contract.agreement))
  }, 120_000)

  it('4 and 9: pays part early, stays locked, and refuses the old release', async () => {
    const contract = agree(day())
    const { coin } = await lock('early payout', contract)
    const old = await sign(buildSettleTx(contract, coin, bondEscrow1.release(contract.agreement), info), contract)
    const seller = await balance(wallets.seller)
    const next = await amend('early payout', contract, coin, { price: 11_000, params: { buyerDeposit: 4_000, advance: 1_000 } })
    expect(await settledBalance(wallets.seller, seller + 1_000)).toBe(seller + 1_000)
    await expect(service.submit(old)).rejects.toThrow()
    expect((await service.status(next.contract, next.coin.txid)).kind).toBe('locked')
    await settle('early payout', next.contract, next.coin, bondEscrow1.release(next.contract.agreement))
  }, 120_000)

  it('5: extends the deadline two times, then releases', async () => {
    const contract = agree(day())
    const { coin } = await lock('extend', contract)
    const one = await amend('extend', contract, coin, { params: { deadline: day() + 3_600 } })
    const two = await amend('extend', one.contract, one.coin, { params: { deadline: day() + 7_200 } })
    await settle('extend', two.contract, two.coin, bondEscrow1.release(two.contract.agreement))
  }, 120_000)

  /** Pay the fallback from signatures that were saved before the funds moved. */
  const fallbackCase = async (test: string, contract: BondContract, at: { coin: Outpoint; fallback: FallbackPlan; saved: Awaited<ReturnType<typeof exchange>> }) => {
    const { deadline } = bondParams(contract.agreement)
    const parts = [at.saved.buyer.signature.offchain, at.saved.seller.signature.offchain]
    const locked = async () => expect((await service.status(contract, at.coin.txid)).kind).toBe('locked')
    expect(now()).toBeLessThan(deadline)
    await expect(service.submit(combineSignatures(at.fallback.offchain, parts)), '6: early').rejects.toThrow()
    await locked()
    while (now() < deadline + 5) await sleep(1_000)
    for (const one of parts) await expect(service.submit(combineSignatures(at.fallback.offchain, [one])), '7: one signature').rejects.toThrow()
    await locked()
    const before = await balance(wallets.fallback)
    // Mutinynet block time can be behind this clock.
    let txid = ''
    let error: unknown
    for (let i = 0; i < 40 && !txid; i++) {
      txid = await service.submit(combineSignatures(at.fallback.offchain, parts)).catch((reason) => { error = reason; return '' })
      if (!txid) await sleep(5_000)
    }
    if (!txid) throw error
    log(test, 'fallback', txid)
    expect(await settledBalance(wallets.fallback, before + contract.total)).toBe(before + contract.total)
    expect(await service.status(contract, at.coin.txid)).toMatchObject({ kind: 'spent', result: { kind: 'expired' } })
  }

  it('6, 7 and 8: the saved fallback works only after the deadline, and only with both signatures', async () => {
    const contract = agree(now() + 60)
    await fallbackCase('fallback', contract, await lock('fallback', contract, true))
  }, 400_000)

  it('8, after an amendment', async () => {
    const contract = agree(now() + 60)
    const first = await lock('amended fallback', contract, true)
    const next = await amend('amended fallback', contract, first.coin, { price: 11_000, params: { buyerDeposit: 4_000, deadline: now() + 90 } }, true)
    await fallbackCase('amended fallback', next.contract, next)
  }, 400_000)

  it('10: finds the result after a lost answer', async () => {
    const contract = agree(day())
    const { coin } = await lock('lost answer', contract)
    const signed = await sign(buildSettleTx(contract, coin, bondEscrow1.release(contract.agreement), info), contract)
    const first = await service.submit(signed)
    log('lost answer', 'settle', first)
    expect((await service.status(contract, coin.txid)).kind).toBe('spent')
    await expect(service.submit(signed)).resolves.toBe(first)
  }, 120_000)

  it('11: the seller withdraws after the buyer stops, and the old lock fails', async () => {
    const contract = agree(day())
    const built = await plan(contract)
    const { signed } = await signLock(built)
    const total = await balance(wallets.seller)
    const [coin] = await coins(wallets.seller)
    const back = buildWithdraw(built, 'seller', coin!, wallets.seller.address, await service.live())
    log('withdraw', 'spend to self', await service.submit(combineSignatures(back, [await signFor(back, wallets.seller.identity, [0])])))
    expect(await settledBalance(wallets.seller, total)).toBe(total)
    await expect(service.submit(signed)).rejects.toThrow()
    expect((await service.status(contract, built.coin.txid)).kind).toBe('none')
  }, 120_000)
})
