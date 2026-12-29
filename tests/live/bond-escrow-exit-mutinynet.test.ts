/**
 * The exit to Bitcoin on Mutinynet, with test coins only (Gate B, cases 12 and 13). It takes about one hour.
 *
 *   BFIRE_LIVE_TESTS=1 BFIRE_LIVE_EXIT=1 BFIRE_FUNDED_KEYS=/path/keys.json npx vitest run tests/live/bond-escrow-exit
 *
 * The treasury needs 21,000 test sats in Arkade. New coins from one batch keep the path to Bitcoin short.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import {
  ArkAddress, EsploraProvider, InMemoryContractRepository, InMemoryWalletRepository, MultisigTapscript, OnchainWallet,
  RestIndexerProvider, RestOperatorProvider, SingleKey, Wallet, getAllNormalizedVtxos, isVtxoSpent, toXOnly,
} from '@arkade-os/sdk'
import { sha256 } from '@noble/hashes/sha2.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bytesToHex, hexToBytes } from '../../src/lib/bytes'
import { readOperatorInfo } from '../../src/ark/madEscrow'
import { exitDelayFromOperator, walletVtxoAddress, walletVtxoScript } from '../../src/ark/madVtxo'
import { agreementFromOffer, applyAmend, parseOfferBody } from '../../src/protocol/v03/agreement'
import type { Role } from '../../src/protocol/v03/types'
import { buildBondContract, contractIdentity, type BondContract } from '../../src/ark/bondEscrow1/contract'
import { defendExit, exitToFallback, exitVbytes, publishExit, saveExit, type ExitPlan, type ExitStep } from '../../src/ark/bondEscrow1/exit'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { BondService } from '../../src/ark/bondEscrow1/service'
import { bondEscrow1, bondParams } from '../../src/ark/bondEscrow1/terms'
import {
  assertPeerFallback, buildAmend, buildLock, combineSignatures, completeBuyerLock, finalizeOnchainFallback, signAmend, signFallback, signSellerLock,
  type FallbackPlan, type FallbackSignature,
} from '../../src/ark/bondEscrow1/transactions'
import { PROFILES } from '../v03/world'

const [PIN] = OPERATOR_PINS.mutinynet
const OPERATOR = PIN!.operator
const EXPLORER = 'https://mempool.mutinynet.arkade.sh/api'
const KEYS = process.env.BFIRE_FUNDED_KEYS
const RUN = process.env.BFIRE_LIVE_TESTS === '1' && process.env.BFIRE_LIVE_EXIT === '1' && Boolean(KEYS)
const HOUR = 3_600_000
/** These trades are smaller than their exit costs, so the test gives the approval that a user would give. */
const SMALL = { maxFee: 4_000 }
const now = () => Math.floor(Date.now() / 1000)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe.skipIf(!RUN)('the exit to Bitcoin on Mutinynet', () => {
  const bitcoin = new EsploraProvider(EXPLORER, { forcePolling: true })
  const indexer = new RestIndexerProvider(OPERATOR)
  const service = BondService.connect(OPERATOR)
  const report: Record<string, unknown>[] = []
  const log = (test: string, step: string, value: unknown) => {
    report.push({ at: new Date().toISOString(), test, step, value })
    if (process.env.BFIRE_FUNDED_REPORT) writeFileSync(process.env.BFIRE_FUNDED_REPORT, `${JSON.stringify(report, null, 2)}\n`)
  }
  let info: Awaited<ReturnType<typeof readOperatorInfo>>
  let operatorKey: string
  let treasury: string

  /** Each run has new keys, made from the treasury key. */
  const run = now()
  const secret = (name: string) => bytesToHex(sha256(new TextEncoder().encode(`${treasury}:${run}:${name}`)))
  const person = async (name: string) => {
    const identity = SingleKey.fromHex(secret(name))
    const key = bytesToHex(await identity.xOnlyPublicKey())
    const exitDelay = exitDelayFromOperator(info)
    const script = walletVtxoScript({ ownerPubkey: key, serverPubkey: operatorKey, exitDelay })
    const leaf = script.findLeaf(bytesToHex(MultisigTapscript.encode({ pubkeys: [key, operatorKey].map(hexToBytes) }).script))
    const coins = async () => (await getAllNormalizedVtxos(indexer, [bytesToHex(script.pkScript)])).filter((c) => !isVtxoSpent(c))
      .map(({ txid, vout, value }) => ({ txid, vout, value, tapLeafScript: leaf, tapTree: script.encode() }))
    return { secret: secret(name), identity, key, coins, address: walletVtxoAddress({ ownerPubkey: key, serverPubkey: operatorKey, exitDelay, network: 'mutinynet' }) }
  }
  const paid: Record<string, Record<string, number>> = {}
  const feeWallet = async (name: string) => {
    const wallet = await OnchainWallet.create(SingleKey.fromHex(secret(`${name}-fees`)), 'mutinynet', bitcoin)
    return Object.assign(wallet, { paid: { load: async () => ({ ...paid[name] }), save: async (next: Record<string, number>) => { paid[name] = next } } })
  }
  /** The fee wallet started with 4,000 sats, so its balance shows what the exit really cost. */
  const checkFees = async (test: string, name: string) => {
    const recorded = Object.values(paid[name] ?? {}).reduce((sum, sats) => sum + sats, 0)
    const real = 4_000 - (await (await feeWallet(name)).getBalance())
    log(test, 'fees', { recorded, real })
    expect(recorded).toBeGreaterThanOrEqual(real)
    expect(recorded).toBeLessThanOrEqual(SMALL.maxFee)
  }
  type Trader = Awaited<ReturnType<typeof person>>

  /** `early` moves only this device's clock, so that a short deadline can be tested. */
  const lock = async (test: string, deadline: number) => {
    const traders: Record<Role, Trader> = { buyer: await person(`${test}-buyer`), seller: await person(`${test}-seller`) }
    const party = (role: Role, key: string) => ({ key: key.repeat(32), contract: { key: traders[role].key, payout: traders[role].address } })
    const offer = parseOfferBody({
      listing: { id: 'aa'.repeat(32), address: `30402:${'bb'.repeat(32)}:exit-${run}` }, price: 2_000, contract: bondEscrow1.id,
      params: {
        network: 'mutinynet', operator: OPERATOR, operatorKey, exitDelay: Number(info.unilateralExitDelay),
        buyerDeposit: 1_000, sellerDeposit: 1_000, deadline, advance: 0, fallback: PIN!.fallback,
      },
      buyer: party('buyer', '44'), ext: {}, expires: now() + 600, relays: ['wss://relay.example.com'],
    }, PROFILES)
    if (!offer.ok) throw new Error(offer.error)
    const contract = buildBondContract(agreementFromOffer(bytesToHex(crypto.getRandomValues(new Uint8Array(32))), offer.value.offer, party('seller', '55')))
    const share = async (role: Role) => ({ coins: await service.liveCoins(await traders[role].coins()), change: traders[role].address })
    const live = { ...(await service.live()), now: deadline - 90_000 }
    const plan = buildLock(contract, { buyer: await share('buyer'), seller: await share('seller') }, live)
    const saved = await exchange(plan.fallback, traders)
    const sellerSignature = await signSellerLock(plan, traders.seller.identity, saved.buyer)
    const signed = await completeBuyerLock({ plan, wallet: traders.buyer.identity, sellerFallback: saved.seller, sellerSignature, sellerSignedAt: now(), now: now() })
    log(test, 'lock', await service.submit(signed))
    const status = await service.status(contract, plan.coin.txid)
    if (status.kind !== 'locked') throw new Error(`The lock is ${status.kind}`)
    return { traders, contract, coin: status.coin, onchain: onchain(plan.fallback, saved) }
  }
  const exchange = async (plan: FallbackPlan, traders: Record<Role, Trader>) => {
    const from = async (role: Role) => assertPeerFallback(plan, await signFallback(plan, contractIdentity(traders[role].secret, plan.contract)), role)
    return { buyer: await from('buyer'), seller: await from('seller') }
  }
  const onchain = (plan: FallbackPlan, saved: Record<Role, { signature: FallbackSignature }>): NonNullable<ExitPlan['fallback']> => {
    const { deadline, exitDelay } = bondParams(plan.contract.agreement)
    return { hex: finalizeOnchainFallback(plan, [saved.buyer.signature, saved.seller.signature]).hex, deadline, exitDelay }
  }
  const save = async (test: string, coin: { txid: string; vout: number }) => {
    const copy = await saveExit(indexer, coin, bitcoin)
    log(test, 'saved path', { tip: copy.tip.txid, transactions: copy.txs.length })
    // Use only what a device can save as text.
    return JSON.parse(JSON.stringify(copy)) as typeof copy
  }
  /** Run one step for each block until it ends. */
  const drive = async (test: string, step: () => Promise<ExitStep>, end: ExitStep['kind'][] = ['done']) => {
    for (let last = ''; ; await sleep(10_000)) {
      const result = await step().catch((error: unknown) => {
        log(test, 'error', String(error))
        return null
      })
      const text = JSON.stringify(result)
      if (result && text !== last) log(test, result.kind, 'txid' in result ? result.txid : '')
      last = text
      if (result && end.includes(result.kind)) return result
    }
  }

  beforeAll(async () => {
    treasury = (JSON.parse(readFileSync(KEYS!, 'utf8')) as { treasury: string }).treasury
    info = await readOperatorInfo(OPERATOR)
    operatorKey = bytesToHex(toXOnly(hexToBytes(info.signerPubkey), 'operator'))
    const wallet = await Wallet.create({
      identity: SingleKey.fromHex(treasury), settlementConfig: false,
      operatorProvider: new RestOperatorProvider(OPERATOR), indexerProvider: indexer, onchainProvider: bitcoin,
      storage: { walletRepository: new InMemoryWalletRepository(), contractRepository: new InMemoryContractRepository() },
    })
    let inputs = await wallet.getVtxos()
    // A new wallet can show no coins until its first sync is complete.
    for (let i = 0; i < 12 && inputs.length === 0; i++) {
      await sleep(5_000)
      inputs = await wallet.getVtxos()
    }
    const total = inputs.reduce((sum, { value }) => sum + value, 0)
    const outputs: { address: string; amount: bigint }[] = []
    for (const test of ['fallback', 'defense']) {
      outputs.push({ address: (await person(`${test}-buyer`)).address, amount: 3_000n }, { address: (await person(`${test}-seller`)).address, amount: 1_000n })
    }
    // On-chain coins that pay the miner fees.
    for (const name of ['fallback', 'attacker', 'defense']) outputs.push({ address: (await feeWallet(name)).address, amount: 4_000n })
    // The operator charges 0.2% for coins that it renews early.
    const rest = BigInt(total - Math.ceil(total * 0.002)) - outputs.reduce((sum, { amount }) => sum + amount, 0n)
    if (rest < 0n) throw new Error(`Send ${-rest} more test sats to ${await wallet.getAddress()}`)
    if (rest > 0n) outputs.push({ address: await wallet.getAddress(), amount: rest })
    log('setup', 'batch', await wallet.settle({ inputs, outputs }))
    for (;;) {
      const ready = await Promise.all(['fallback', 'attacker', 'defense'].map(async (name) => (await (await feeWallet(name)).getCoins()).some(({ status }) => status.confirmed)))
      if (ready.every(Boolean)) return
      await sleep(5_000)
    }
  }, 600_000)
  afterAll(() => log('end', 'report', report.length))

  it.concurrent('12: one trader completes the deadline without the operator', async () => {
    const trade = await lock('fallback', now() + 120)
    const plan: ExitPlan = { value: trade.contract.total, copy: await save('fallback', trade.coin), replaced: [], fallback: trade.onchain }
    log('fallback', 'cost in vB', exitVbytes(plan))
    const fees = await feeWallet('fallback')
    expect(await exitToFallback(plan, bitcoin, fees), 'before the deadline').toEqual({ kind: 'locked' })
    const end = await drive('fallback', () => exitToFallback(plan, bitcoin, fees, SMALL))
    expect((await service.status(trade.contract, trade.coin.txid)).kind).toBe('published')
    await checkFees('fallback', 'fallback')
    // The fallback address owns the output on Bitcoin.
    const response = await fetch(`${EXPLORER}/tx/${(end as { txid: string }).txid}`)
    const { vout } = (await response.json()) as { vout: { scriptpubkey: string; value: number }[] }
    expect(vout[0]).toMatchObject({ scriptpubkey: bytesToHex(ArkAddress.decode(PIN!.fallback).pkScript), value: trade.contract.total })
  }, 2 * HOUR)

  it.concurrent('13: an older contract output on Bitcoin cannot pay its fallback', async () => {
    const test = 'defense'
    const trade = await lock(test, now() + 120)
    const old: ExitPlan = { value: trade.contract.total, copy: await save(test, trade.coin), replaced: [], fallback: trade.onchain }
    const next = applyAmend(trade.contract.agreement, { params: { deadline: now() + 90_000 } }, bondEscrow1)
    if (!next.ok) throw new Error(next.error)
    const target: BondContract = buildBondContract(next.value)
    const amend = buildAmend(trade.contract, target, trade.coin, await service.live())
    const saved = await exchange(amend.fallback, trade.traders)
    const id = (role: Role) => contractIdentity(trade.traders[role].secret, trade.contract)
    const amended = await service.submit(combineSignatures(amend.tx, [await signAmend(amend, id('buyer'), saved.seller), await signAmend(amend, id('seller'), saved.buyer)]))
    log(test, 'amend', amended)
    const plan: ExitPlan = { value: trade.contract.total, copy: await save(test, { txid: amended, vout: 0 }), replaced: [trade.coin.txid], fallback: onchain(amend.fallback, saved) }
    const mine = await feeWallet(test)
    expect(await defendExit(plan, bitcoin, mine)).toEqual({ kind: 'quiet' })
    expect(await service.status(trade.contract, trade.coin.txid, () => [target])).not.toHaveProperty('exposed')

    const attacker = await feeWallet('attacker')
    await drive('attacker', () => publishExit(old.copy, bitcoin, attacker))
    const attacked = await service.status(trade.contract, trade.coin.txid, () => [target])
    log(test, 'status during the attack', { kind: attacked.kind, exposed: attacked.exposed })
    await drive(test, () => defendExit(plan, bitcoin, mine, SMALL))
    await checkFees(test, test)
    expect(await exitToFallback(old, bitcoin, attacker, SMALL)).toMatchObject({ kind: 'lost' })
  }, 2 * HOUR)
})
