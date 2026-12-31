/**
 * Full trades of two complete desks (src/state/v03) on the live Mutinynet operator, with test coins only.
 *
 *   BFIRE_LIVE_TESTS=1 BFIRE_FUNDED_KEYS=/path/keys.json npx vitest run tests/live/v03-store-mutinynet.test.ts
 *
 * The key file is the one of bond-escrow-mutinynet.test.ts. Run only one of the two files at a time.
 * After a failure, set BFIRE_RESUME to the saved file to finish that trade.
 * Only the relay is replaced: messages go directly from one desk to the other.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EsploraProvider, MultisigTapscript, RestIndexerProvider, SingleKey, getAllNormalizedVtxos, isVtxoSpent, toXOnly } from '@arkade-os/sdk'
import { finalizeEvent, generateSecretKey, type Event as NostrEvent } from 'nostr-tools/pure'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { BondService } from '../../src/ark/bondEscrow1/service'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { addressScript } from '../../src/ark/bondEscrow1/terms'
import { combineSignatures, signFor } from '../../src/ark/bondEscrow1/transactions'
import { readOperatorInfo } from '../../src/ark/madEscrow'
import { exitDelayFromOperator, walletVtxoAddress, walletVtxoScript } from '../../src/ark/madVtxo'
import { buildUnsignedOffchainTx, serverUnrollFromInfo } from '../../src/ark/offchain'
import type { FundingCoin } from '../../src/ark/funding'
import { bytesToHex, hexToBytes } from '../../src/lib/bytes'
import { v03ListingTags } from '../../src/protocol/v03/listing'
import { exportBackup, openBackup } from '../../src/state/v03/backup'
import { Desk } from '../../src/state/v03/desk'
import { KeyRing } from '../../src/state/v03/keys'
import { MemoryStore } from '../../src/state/v03/store'
import { PROFILES } from '../v03/world'

const PIN = OPERATOR_PINS.mutinynet[0]!
const KEYS = process.env.BFIRE_FUNDED_KEYS
const RUN = process.env.BFIRE_LIVE_TESTS === '1' && Boolean(KEYS)
const PRICE = 10_000
const now = () => Math.floor(Date.now() / 1000)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const log = (...parts: unknown[]) => process.stderr.write(`>> ${parts.join(' ')}\n`)

interface Wallet { identity: SingleKey; key: string; address: string }

describe.skipIf(!RUN)('the trade store on live Mutinynet', () => {
  const wallets = {} as Record<'treasury' | 'buyer' | 'seller', Wallet>
  const indexer = new RestIndexerProvider(PIN.operator)
  const bitcoin = new EsploraProvider('https://mempool.mutinynet.arkade.sh/api', { forcePolling: true })
  let info: Awaited<ReturnType<typeof readOperatorInfo>>
  let service: BondService
  let queue: NostrEvent[] = []
  const published: NostrEvent[] = []
  let phones: Phone[] = []

  const coins = async (wallet: Wallet): Promise<FundingCoin[]> => {
    const script = walletVtxoScript({ ownerPubkey: wallet.key, serverPubkey: PIN.operatorKey, exitDelay: exitDelayFromOperator(info) })
    const leaf = script.findLeaf(bytesToHex(MultisigTapscript.encode({ pubkeys: [wallet.key, PIN.operatorKey].map(hexToBytes) }).script))
    const found = await getAllNormalizedVtxos(indexer, [bytesToHex(script.pkScript)])
    return found.filter((c) => !isVtxoSpent(c) && !c.isSwept && !c.isUnrolled).map(({ txid, vout, value }) => ({ txid, vout, value, tapLeafScript: leaf, tapTree: script.encode() }))
  }
  const balance = async (wallet: Wallet) => (await coins(wallet)).reduce((sum, { value }) => sum + value, 0)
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

  class Phone {
    store = new MemoryStore()
    readonly keys: KeyRing
    readonly seed: string
    watched: { txid: string; hash: string }[] = []
    desk!: Desk
    readonly wallet: Wallet
    constructor(wallet: Wallet, seed = bytesToHex(generateSecretKey())) {
      this.wallet = wallet
      this.seed = seed
      this.keys = new KeyRing(seed)
      this.restart()
    }
    restart() {
      this.desk = new Desk({
        store: this.store, keys: this.keys, network: 'mutinynet', profiles: PROFILES, relays: ['wss://desk.example.com'],
        wallet: { identity: this.wallet.identity, address: async () => this.wallet.address, coins: () => coins(this.wallet) },
        service: (operator) => BondService.connect(operator),
        publish: async (wrap) => { queue.push(wrap); published.push(wrap) },
        exit: { indexer, bitcoin },
        watch: async ({ txid }, contract) => void this.watched.push({ txid, hash: contract.hash }),
      })
    }
    /** A new phone with the same seed and an old backup. */
    async restore(text?: string) {
      const file = text ? await openBackup(text, this.keys) : { trades: [], listings: [] }
      this.store = new MemoryStore()
      this.restart()
      await this.desk.restore(file.trades, file.listings)
      // A relay gives each wrap one time, in the order it has them. The desk keeps what it cannot use yet.
      for (const wrap of published) await this.desk.receive(wrap)
      await this.desk.tick()
      for (const wrap of published) await this.desk.receive(wrap)
    }
    backup = () => exportBackup(this.store, this.keys)
    view = async () => (await this.desk.list())[0]
    state = async () => (await this.view())?.trade.state
  }

  /** Give each message to both desks. A desk drops what is not for it. */
  const deliver = async () => {
    const wraps = queue
    queue = []
    for (const wrap of wraps) for (const phone of phones) await phone.desk.receive(wrap)
  }
  const run = async (what: string, done: () => Promise<boolean>, seconds = 240) => {
    const start = Date.now()
    while (!(await done())) {
      if (Date.now() - start > seconds * 1000) {
        const show = await Promise.all(phones.map(async (phone) => { const v = await phone.view(); return `${v?.trade.state} ${JSON.stringify(v?.record.place)} ${v?.record.fault ?? ''}` }))
        throw new Error(`${what}: not finished. ${show.join(' | ')}`)
      }
      await deliver()
      for (const phone of phones) await phone.desk.tick()
      await sleep(1_000)
    }
    log(what, `${Math.round((Date.now() - start) / 1000)} s`)
  }
  const both = (state: string) => async () => (await Promise.all(phones.map((phone) => phone.state()))).every((s) => s === state)

  /** Releases move the buyer's coins to the seller. Move them back, so that each trade can start. */
  const level = async () => {
    const seller = await balance(wallets.seller)
    if ((await balance(wallets.buyer)) >= 15_000 || seller <= 20_000) return
    await send(wallets.seller, [[wallets.buyer, seller - 20_000]])
    for (let i = 0; i < 20 && (await balance(wallets.seller)) !== 20_000; i++) await sleep(500)
  }

  const open = async () => {
    await level()
    const [buyer, seller] = phones = [new Phone(wallets.buyer), new Phone(wallets.seller)] as [Phone, Phone]
    const expiration = now() + 2 * 86_400
    const params = { network: 'mutinynet', operator: PIN.operator, buyerDeposit: 5_000, sellerDeposit: 5_000, fallback: PIN.fallback }
    const listing = finalizeEvent({
      kind: 30402, created_at: now() - 5, content: 'Test',
      tags: [['d', 'test'], ['title', 'Test'], ['expiration', String(expiration)], ...v03ListingTags({
        tradeKey: seller.desk.listingKey('test'), relays: ['wss://seller.example.com'], requiredExt: [], expiration,
        contracts: [{ id: 'bond-escrow-arkade/1', params: { ...params, window: 100_000 } }],
      })],
    }, generateSecretKey())
    await seller.desk.addListing(listing)
    const id = await buyer.desk.offer(listing, {
      price: PRICE, contract: 'bond-escrow-arkade/1', expires: now() + 3_600, relays: ['wss://buyer.example.com'],
      params: { ...params, operatorKey: PIN.operatorKey, exitDelay: Number(info.unilateralExitDelay), deadline: now() + 100_000, advance: 0 },
    })
    await run('offer', async () => (await seller.state()) === 'offered')
    return { buyer, seller, id, before: await balances() }
  }
  const balances = async () => [await balance(wallets.buyer), await balance(wallets.seller)] as const
  /** The seller has the price more, and the buyer has it less. */
  const released = async (before: readonly [number, number], price = PRICE) => {
    const wanted = [before[0] - price, before[1] + price]
    for (let i = 0; i < 20 && String(await balances()) !== String(wanted); i++) await sleep(500)
    expect(await balances()).toEqual(wanted)
  }

  beforeAll(async () => {
    const keys = JSON.parse(readFileSync(KEYS!, 'utf8')) as Record<'treasury' | 'buyer' | 'seller', string>
    info = await readOperatorInfo(PIN.operator)
    expect(bytesToHex(toXOnly(hexToBytes(info.signerPubkey), 'operator'))).toBe(PIN.operatorKey)
    for (const name of ['treasury', 'buyer', 'seller'] as const) {
      const identity = SingleKey.fromHex(keys[name])
      const key = bytesToHex(await identity.xOnlyPublicKey())
      wallets[name] = { identity, key, address: walletVtxoAddress({ ownerPubkey: key, serverPubkey: PIN.operatorKey, exitDelay: exitDelayFromOperator(info), network: 'mutinynet' }) }
    }
    service = BondService.connect(PIN.operator)
    if ((await balance(wallets.treasury)) >= 60_000) log('fund', await send(wallets.treasury, [[wallets.buyer, 40_000], [wallets.seller, 20_000]]))
    for (let i = 0; i < 20 && (await balance(wallets.seller)) < 5_000; i++) await sleep(500)
    log('balances', await balances())
  }, 120_000)
  /** After a failure the coins can be in a contract. This file has what is necessary to continue. */
  afterEach(async ({ task }) => {
    if (task.result?.state !== 'fail') return
    const file = join(mkdtempSync(join(tmpdir(), 'store-')), 'desks.json')
    writeFileSync(file, JSON.stringify(phones.map(({ store, seed }) => ({ seed, store: [...store.text] }))), { mode: 0o600 })
    log('state saved in', file)
  })

  it.skipIf(!process.env.BFIRE_RESUME)('finishes the trade of a run that failed', async () => {
    const saved = JSON.parse(readFileSync(process.env.BFIRE_RESUME!, 'utf8')) as { seed: string; store: [string, string][] }[]
    phones = saved.map(({ seed, store }, i) => {
      const phone = new Phone(i === 0 ? wallets.buyer : wallets.seller, seed)
      for (const [key, value] of store) phone.store.text.set(key, value)
      return phone
    })
    await run('resume', both('locked'))
    await phones[0]!.desk.release((await phones[0]!.view())!.record.id)
    await run('release', both('settled'))
    log('balances', await balances())
  }, 900_000)

  it('locks, changes the payout by agreement, and releases', async () => {
    const { buyer, seller, id, before } = await open()
    await seller.desk.accept(id)
    await run('lock', both('locked'))
    await buyer.desk.propose(id, { amend: { price: 11_000, params: { buyerDeposit: 4_000 } } })
    await run('proposal', async () => ((await seller.view())?.trade.proposals.length ?? 0) > 0)
    await seller.desk.approve(id, (await seller.view())!.trade.proposals[0]!.id)
    await run('amend', async () => (await Promise.all(phones.map(async (phone) => (await phone.view())?.trade.agreement?.price))).every((price) => price === 11_000))
    // Both devices have the exit copy of the new output, and told the watcher about it.
    await run('exit copies', async () => (await Promise.all(phones.map(async (phone) => {
      const { record } = (await phone.view())!
      const { place } = record
      return place.kind === 'locked' && record.exit?.tip.txid === place.txid && phone.watched.some(({ txid }) => txid === place.txid)
    }))).every(Boolean))
    await buyer.desk.release(id)
    await run('release', both('settled'))
    await released(before, 11_000)
  }, 900_000)

  it('a buyer with a backup from before the lock finds the funds and releases', async () => {
    const { buyer, seller, id, before } = await open()
    await seller.desk.accept(id)
    await deliver()
    const text = await buyer.backup()
    await run('lock', both('locked'))
    await buyer.restore(text)
    await run('restore', both('locked'))
    await buyer.desk.release(id)
    await run('release', both('settled'))
    await released(before)
  }, 900_000)

  it('a seller with a backup from before its own accept finds the funds, and the buyer releases', async () => {
    const { buyer, seller, id, before } = await open()
    const text = await seller.backup()
    await seller.desk.accept(id)
    await run('lock', both('locked'))
    await seller.restore(text)
    await run('restore', both('locked'))
    await run('second accept', async () => (await buyer.view())!.record.received.filter(({ type }) => type === 'accept').length === 1)
    await buyer.desk.release(id)
    await run('release', both('settled'))
    await released(before)
  }, 900_000)

  it('a buyer with only the seed finds the funds and releases', async () => {
    const { buyer, id, before } = await open()
    await phones[1]!.desk.accept(id)
    await run('lock', both('locked'))
    await buyer.restore()
    await run('restore', both('locked'))
    await buyer.desk.release(id)
    await run('release', both('settled'))
    await released(before)
  }, 900_000)
})
