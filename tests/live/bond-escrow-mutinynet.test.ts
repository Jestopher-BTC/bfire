/**
 * Funded trades on Mutinynet, with test coins only (Gate B in docs/protocol/implementation-plan.md).
 *
 *   BFIRE_LIVE_TESTS=1 BFIRE_FUNDED_KEYS=/path/keys.json npx vitest run tests/live/
 *
 * The key file has 32-byte hex keys for `treasury`, `buyer`, `seller` and `fallback`. Keep it outside the repository.
 * Send at least 100,000 test sats to the treasury address first. The report names every transaction.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { MultisigTapscript, SingleKey, RestIndexerProvider, getAllNormalizedVtxos, isVtxoSpent, toXOnly } from '@arkade-os/sdk'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bytesToHex, hexToBytes } from '../../src/lib/bytes'
import { readOperatorInfo } from '../../src/ark/madEscrow'
import { exitDelayFromOperator, walletVtxoAddress, walletVtxoScript } from '../../src/ark/madVtxo'
import { buildUnsignedOffchainTx, encodePsbt, serverUnrollFromInfo, type UnsignedOffchainTx } from '../../src/ark/offchain'
import type { FundingCoin } from '../../src/ark/funding'
import { agreementFromOffer, applyAmend, parseOfferBody } from '../../src/protocol/v1/agreement'
import type { Allocation, OfferBody, Role } from '../../src/protocol/v1/types'
import { BondService } from '../../src/ark/bondEscrow1/service'
import type { BondContract } from '../../src/ark/bondEscrow1/contract'
import { addressScript, bondEscrow1, bondParams } from '../../src/ark/bondEscrow1/terms'
import {
  assertPeerSignature, buildAmendTx, buildExpireTx, buildLockTx, buildSettleTx, coinSigners, combineSignatures, lockInputIndexes, signFor,
  type LockShare, type Outpoint,
} from '../../src/ark/bondEscrow1/transactions'
import { PROFILES } from '../v1/world'

const OPERATOR = 'https://mutinynet.arkade.sh'
const KEYS = process.env.BFIRE_FUNDED_KEYS
const RUN = process.env.BFIRE_LIVE_TESTS === '1' && Boolean(KEYS)
const PRICE = 10_000
const now = () => Math.floor(Date.now() / 1000)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type Name = 'treasury' | 'buyer' | 'seller' | 'fallback'
interface Wallet { identity: SingleKey; key: string; address: string }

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
  const agree = async (deadline: number) => {
    const offer = parseOfferBody(terms(deadline), PROFILES)
    if (!offer.ok) throw new Error(offer.error)
    const id = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
    return service.contract(agreementFromOffer(id, offer.value.offer, { key: '55'.repeat(32), contract: { key: wallets.seller.key, payout: wallets.seller.address } }))
  }
  const shares = async (): Promise<Record<Role, LockShare>> => ({
    buyer: { coins: await coins(wallets.buyer), change: wallets.buyer.address },
    seller: { coins: await coins(wallets.seller), change: wallets.seller.address },
  })
  const lock = async (test: string, contract: BondContract): Promise<Outpoint> => {
    const both = await shares()
    const live = await service.checkedInfo(contract.agreement)
    await service.assertCoins([...both.buyer.coins, ...both.seller.coins], bondParams(contract.agreement).deadline)
    const tx = buildLockTx(contract, both, live)
    const parts = []
    for (const role of ['buyer', 'seller'] as const) {
      const inputs = lockInputIndexes(both, role)
      const data = await signFor(tx, wallets[role].identity, inputs)
      parts.push(assertPeerSignature({ expected: tx, received: data, signers: new Map(inputs.map((index, i) => [index, coinSigners(both[role].coins[i]!, operatorKey)])) }))
    }
    const txid = await service.submit(combineSignatures(tx, parts))
    log(test, 'lock', txid)
    expect((await service.status(contract, txid)).kind).toBe('locked')
    return { txid, vout: 0 }
  }
  const sign = async (tx: UnsignedOffchainTx) => {
    const parts = []
    for (const role of ['buyer', 'seller'] as const) {
      parts.push(assertPeerSignature({ expected: tx, received: await signFor(tx, wallets[role].identity, [0]), signers: new Map([[0, [wallets[role].key]]]) }))
    }
    return combineSignatures(tx, parts)
  }
  const settle = async (test: string, contract: BondContract, coin: Outpoint, allocation: Allocation) => {
    const txid = await service.submit(await sign(buildSettleTx(contract, coin, allocation, info)))
    log(test, 'settle', txid)
    expect(await service.status(contract, coin.txid)).toMatchObject({ kind: 'spent', txid, result: { kind: 'settled', allocation } })
    return txid
  }
  const amend = async (test: string, contract: BondContract, coin: Outpoint, value: unknown) => {
    const next = applyAmend(contract.agreement, value, bondEscrow1)
    if (!next.ok) throw new Error(next.error)
    const target = await service.contract(next.value)
    const txid = await service.submit(await sign(buildAmendTx(contract, target, coin, info)))
    log(test, 'amend', txid)
    expect(await service.status(contract, coin.txid, () => [target])).toMatchObject({ kind: 'locked', coin: { txid } })
    return { contract: target, coin: { txid, vout: 0 } }
  }
  const day = () => now() + 86_400

  beforeAll(async () => {
    const keys = JSON.parse(readFileSync(KEYS!, 'utf8')) as Record<Name, string>
    info = await readOperatorInfo(OPERATOR)
    operatorKey = bytesToHex(toXOnly(hexToBytes(info.signerPubkey), 'operator'))
    for (const name of ['treasury', 'buyer', 'seller', 'fallback'] as const) {
      const identity = SingleKey.fromHex(keys[name])
      const key = bytesToHex(await identity.xOnlyPublicKey())
      wallets[name] = { identity, key, address: walletVtxoAddress({ ownerPubkey: key, serverPubkey: operatorKey, exitDelay: exitDelayFromOperator(info), network: 'mutinynet' }) }
    }
    service = await BondService.connect({ params: { network: 'mutinynet', operator: OPERATOR } })
    if ((await balance(wallets.fallback)) > 0) await send(wallets.fallback, [[wallets.buyer, await balance(wallets.fallback)]])
    const missing = async (wallet: Wallet, wanted: number) => ((await balance(wallet)) < wanted ? wanted : 0)
    const outputs = [[wallets.buyer, await missing(wallets.buyer, 60_000)], [wallets.seller, await missing(wallets.seller, 30_000)]] as [Wallet, number][]
    if (outputs.some(([, sats]) => sats > 0)) log('setup', 'fund', await send(wallets.treasury, outputs.filter(([, sats]) => sats > 0)))
    for (let i = 0; i < 20 && (await balance(wallets.seller)) < 30_000; i++) await sleep(500)
  }, 120_000)
  afterAll(() => {
    service?.dispose()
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
    const contract = await agree(day())
    const coin = await lock(name, contract)
    await settle(name, contract, coin, allocation)
    expect(await settledBalance(wallets.buyer, before[0]! - 15_000 + allocation.buyer)).toBe(before[0]! - 15_000 + allocation.buyer)
    expect(await settledBalance(wallets.seller, before[1]! - 5_000 + allocation.seller)).toBe(before[1]! - 5_000 + allocation.seller)
  }, 120_000)

  it('3: adjusts the payout, moves no money, then releases', async () => {
    const contract = await agree(day())
    const coin = await lock('adjust', contract)
    const seller = await balance(wallets.seller)
    const next = await amend('adjust', contract, coin, { price: 11_000, params: { buyerDeposit: 4_000 } })
    expect(await balance(wallets.seller)).toBe(seller)
    await settle('adjust', next.contract, next.coin, bondEscrow1.release(next.contract.agreement))
  }, 120_000)

  it('4 and 9: pays part early, stays locked, and refuses the old release', async () => {
    const contract = await agree(day())
    const coin = await lock('early payout', contract)
    const old = await sign(buildSettleTx(contract, coin, bondEscrow1.release(contract.agreement), info))
    const seller = await balance(wallets.seller)
    const next = await amend('early payout', contract, coin, { price: 11_000, params: { buyerDeposit: 4_000, advance: 1_000 } })
    expect(await settledBalance(wallets.seller, seller + 1_000)).toBe(seller + 1_000)
    await expect(service.submit(old)).rejects.toThrow()
    expect((await service.status(next.contract, next.coin.txid)).kind).toBe('locked')
    await settle('early payout', next.contract, next.coin, bondEscrow1.release(next.contract.agreement))
  }, 120_000)

  it('5: extends the deadline two times, then releases', async () => {
    const contract = await agree(day())
    const coin = await lock('extend', contract)
    const one = await amend('extend', contract, coin, { params: { deadline: day() + 3_600 } })
    const two = await amend('extend', one.contract, one.coin, { params: { deadline: day() + 7_200 } })
    await settle('extend', two.contract, two.coin, bondEscrow1.release(two.contract.agreement))
  }, 120_000)

  it('6, 7 and 8: the operator enforces the deadline and the fallback', async () => {
    const deadline = now() + 60
    const contract = await agree(deadline)
    const coin = await lock('expiry', contract)
    const locked = async () => expect((await service.status(contract, coin.txid)).kind).toBe('locked')

    // This device pretends that the deadline passed. The operator must refuse.
    await expect(service.expire(contract, coin, deadline)).rejects.toThrow()
    await locked()

    // Release signed by one trader only.
    const release = buildSettleTx(contract, coin, bondEscrow1.release(contract.agreement), info)
    await expect(service.submit(combineSignatures(release, [await signFor(release, wallets.buyer.identity, [0])]))).rejects.toThrow()
    await locked()

    while (now() < deadline + 5) await sleep(1_000)
    for (const wrong of [wallets.seller, wallets.buyer]) {
      const params = { ...contract.agreement.params, fallback: wrong.address }
      const theft = { ...contract, agreement: { ...contract.agreement, params } }
      await expect(service.expire(theft, coin, now()), 'a payment to a trader').rejects.toThrow()
      await locked()
    }
    const before = await balance(wallets.fallback)
    const txid = await service.expire(contract, coin, now())
    log('expiry', 'expire', txid)
    expect(await settledBalance(wallets.fallback, before + 20_000)).toBe(before + 20_000)
    expect(await service.status(contract, coin.txid)).toMatchObject({ kind: 'spent', result: { kind: 'expired' } })
    await expect(service.submit(await sign(release))).rejects.toThrow()
  }, 240_000)

  it('10: finds the result after a lost answer', async () => {
    const contract = await agree(day())
    const coin = await lock('lost answer', contract)
    const signed = await sign(buildSettleTx(contract, coin, bondEscrow1.release(contract.agreement), info))
    const first = await service.submit(signed)
    log('lost answer', 'settle', first)
    expect((await service.status(contract, coin.txid)).kind).toBe('spent')
    await expect(service.submit(signed)).resolves.toBe(first)
  }, 120_000)

  it('11: a trader takes back coins after the other trader stops during the lock', async () => {
    const contract = await agree(day())
    const both = await shares()
    const tx = buildLockTx(contract, both, info)
    const [b, s] = [
      await signFor(tx, wallets.buyer.identity, lockInputIndexes(both, 'buyer')),
      await signFor(tx, wallets.seller.identity, lockInputIndexes(both, 'seller')),
    ]
    await expect(service.submit(combineSignatures(tx, [b])), 'one trader cannot lock').rejects.toThrow()
    const total = await balance(wallets.buyer)
    log('withdraw', 'spend to self', await send(wallets.buyer, []))
    expect(await settledBalance(wallets.buyer, total)).toBe(total)
    await expect(service.submit(combineSignatures(tx, [b, s])), 'the old signature is useless').rejects.toThrow()
    expect((await service.status(contract, tx.arkTx.id)).kind).toBe('none')
  }, 120_000)

  it('refuses the deadline path when the script data is missing', async () => {
    const contract = await agree(now() - 60 + 86_400)
    const coin = await lock('no script', contract)
    // The deadline path without its Arkade Script data.
    const bare = buildExpireTx(contract, coin, info, bondParams(contract.agreement).deadline)
    await expect(service.submit({ ...bare, arkTxPsbt: encodePsbt(bare.arkTx), checkpointPsbts: bare.checkpoints.map(encodePsbt) })).rejects.toThrow()
    await settle('no script', contract, coin, bondEscrow1.refund(contract.agreement))
  }, 120_000)
})
