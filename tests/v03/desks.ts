/** Two complete desks on a bad relay, with the real operator service on the offline ledger. */
import { ArkAddress } from '@arkade-os/sdk'
import { finalizeEvent, generateSecretKey, type Event as NostrEvent } from 'nostr-tools/pure'
import { expect } from 'vitest'
import { BondService } from '../../src/ark/bondEscrow1/service'
import { decodePsbt } from '../../src/ark/offchain'
import { bytesToHex } from '../../src/lib/bytes'
import { v03ListingTags } from '../../src/protocol/v03/listing'
import { openTradeWrap } from '../../src/protocol/v03/transport'
import { openCopyWrap } from '../../src/state/v03/copies'
import type { Role } from '../../src/protocol/v03/types'
import { Desk, type DeskParts } from '../../src/state/v03/desk'
import { KeyRing } from '../../src/state/v03/keys'
import { MemoryStore } from '../../src/state/v03/store'
import { COIN_EXPIRY, DEADLINE, LedgerOperator, NOW, PROFILES, rng, type Person, type World } from './world'

/** The ledger, as the operator's API shows it. */
export class TestOperator {
  readonly ledger: LedgerOperator
  readonly txs = new Map<string, string>()
  /** Every coin that was ever there. */
  readonly seen = new Map<string, { value: number; script: string }>()
  /** Batch expiry of each coin, Unix seconds. Missing means the long default. */
  readonly expiry = new Map<string, number>()
  readonly created = new Map<string, number>()
  /** When false, renew leaves the short expiry in place. */
  renewWorks = true
  /** Free-renewal threshold from the operator fee rule. Mutinynet default. */
  feeThresholdSec: number | null = 518_656
  refreshCalls = 0
  refreshHold: Promise<void> | null = null
  batchLifetimeSec: number | null = null
  readonly refreshed = new Set<string>()
  online = true
  /** Transactions that the operator accepted but does not show yet. */
  readonly hidden = new Set<string>()
  readonly unrolled = new Set<string>()
  /** An answer that does not arrive, although the operator did the work. */
  loseAnswer = false
  readonly w: World
  constructor(w: World) {
    this.w = w
    this.ledger = new LedgerOperator(w.operatorKey)
  }
  private remember() {
    for (const [key, coin] of this.ledger.coins) {
      this.seen.set(key, coin)
      if (this.expiry.has(key)) continue
      // An offchain spend keeps the batch. The new output expires with the earliest input.
      const txid = key.slice(0, key.lastIndexOf(':'))
      const inherited = [...this.ledger.spends]
        .filter(([, spend]) => spend.txid === txid)
        .map(([spent]) => this.expiry.get(spent))
        .filter((value): value is number => value != null)
      if (inherited.length) this.expiry.set(key, Math.min(...inherited))
    }
  }
  service(): BondService {
    const up = () => { if (!this.online) throw new TypeError('fetch failed') }
    const provider = {
      getInfo: async () => { up(); return this.w.info },
      submitTx: async (tx: string, checkpoints: string[]) => {
        up()
        this.remember()
        const arkTx = decodePsbt(tx)
        if (this.txs.has(arkTx.id)) throw new Error(`duplicated offchain tx ${arkTx.id}`)
        this.ledger.submit({ arkTx, checkpoints: checkpoints.map(decodePsbt), arkTxPsbt: tx, checkpointPsbts: checkpoints })
        this.txs.set(arkTx.id, tx)
        checkpoints.forEach((checkpoint, index) => this.txs.set(decodePsbt(checkpoint).id, checkpoint))
        this.remember()
        if (this.loseAnswer) throw new TypeError('fetch failed')
        return { arkTxid: arkTx.id, signedCheckpointTxs: [] }
      },
      finalizeTx: async () => {},
    }
    const indexer = {
      getVtxos: async ({ outpoints, scripts = [] }: { outpoints?: { txid: string; vout: number }[]; scripts?: string[] }) => {
        up()
        this.remember()
        const wanted = outpoints ?? [...this.seen].filter(([, { script }]) => scripts.includes(script)).map(([key]) => ({ txid: key.split(':')[0]!, vout: Number(key.split(':')[1]) }))
        return { vtxos: wanted.flatMap(({ txid, vout }) => {
          const coin = this.seen.get(`${txid}:${vout}`)
          const spend = this.ledger.spends.get(`${txid}:${vout}`)
          return coin && !this.hidden.has(txid) ? [{
            txid, vout, value: coin.value, script: coin.script, status: { confirmed: true }, isUnrolled: this.unrolled.has(txid), isSwept: false,
            isSpent: Boolean(spend), spentBy: spend ? 'cd'.repeat(32) : '', ...(spend ? { arkTxId: spend.txid } : {}),
            createdAt: new Date((this.created.get(`${txid}:${vout}`) ?? NOW) * 1000),
            ...(this.expiry.has(`${txid}:${vout}`) ? { expiresAt: new Date(this.expiry.get(`${txid}:${vout}`)! * 1000) } : { expiresAt: new Date(COIN_EXPIRY * 1000) }),
          }] : []
        }) }
      },
      getVirtualTxs: async (ids: string[]) => { up(); return { txs: ids.map((id) => this.txs.get(id)).filter(Boolean) } },
    }
    return new BondService(provider as never, indexer as never, () => this.ledger.now)
  }
}

export class Crash extends Error {}

/** One phone. `restart` starts the app again with only what the store kept. */
export class Phone {
  readonly store = new MemoryStore()
  readonly keys: KeyRing
  desk!: Desk
  /** Counts each save, message and submission, to stop the app at one of them. */
  steps = 0
  stopAt = Infinity
  /** Called after each send and submit, so a restore test can record one run. */
  trace?: () => void
  private dead = { value: false }
  watched: { txid: string; terms: string }[] = []
  readonly t: Table
  readonly role: Role
  readonly me: Person
  extra: Partial<DeskParts> = {}
  constructor(t: Table, role: Role, me: Person, seed: string) {
    this.t = t
    this.role = role
    this.me = me
    this.keys = new KeyRing(seed.repeat(32))
    this.restart()
  }

  private count(dead: { value: boolean }) {
    if (dead.value) throw new Crash('The app is closed')
    if (++this.steps === this.stopAt) {
      dead.value = true
      throw new Crash('The app stopped')
    }
  }

  parts(): DeskParts {
    const { t, store } = this
    const dead = { value: false }
    this.dead = dead
    const guarded = Object.assign(Object.create(store) as MemoryStore, {
      saveTrade: async (record: Parameters<MemoryStore['saveTrade']>[0]) => {
        this.count(dead)
        await store.saveTrade(record)
        this.trace?.()
      },
    })
    return {
      store: guarded, keys: this.keys, network: 'mutinynet', profiles: PROFILES, clock: () => t.operator.ledger.now,
      relays: ['wss://desk.example.com'],
      wallet: {
        identity: this.me.identity,
        address: async () => this.me.payout,
        coins: async (until: number) => {
          const script = bytesToHex(ArkAddress.decode(this.me.payout).pkScript)
          return [...t.operator.ledger.coins].filter(([key, coin]) => {
            if (coin.script !== script) return false
            const expires = t.operator.expiry.get(key) ?? COIN_EXPIRY
            return !until || expires >= until
          }).map(([key, { value }]) => {
            const [txid, vout] = key.split(':')
            return { ...t.w.coin(this.me, value, '00'), txid: txid!, vout: Number(vout) }
          })
        },
        renew: async (until: number) => {
          if (!t.operator.renewWorks) return
          const script = bytesToHex(ArkAddress.decode(this.me.payout).pkScript)
          for (const [key, coin] of t.operator.ledger.coins) {
            if (coin.script !== script) continue
            const expires = t.operator.expiry.get(key) ?? COIN_EXPIRY
            if (expires < until) {
              t.operator.expiry.set(key, COIN_EXPIRY)
              t.operator.created.set(key, t.now)
            }
          }
        },
        feeThresholdSec: async () => t.operator.feeThresholdSec,
        refreshOlderCoins: async (remainingSec: number, skip: ReadonlySet<string>) => {
          t.operator.refreshCalls += 1
          if (t.operator.refreshHold) await t.operator.refreshHold
          if (!t.operator.renewWorks) throw new Error('The batch was missed')
          const script = bytesToHex(ArkAddress.decode(this.me.payout).pkScript)
          for (const [key, coin] of t.operator.ledger.coins) {
            if (coin.script !== script || skip.has(key)) continue
            const expires = t.operator.expiry.get(key) ?? COIN_EXPIRY
            if (expires - t.now <= remainingSec) {
              t.operator.expiry.set(key, t.now + (t.operator.batchLifetimeSec ?? (COIN_EXPIRY - t.now)))
              t.operator.created.set(key, t.now)
              t.operator.refreshed.add(key)
            }
          }
        },
      },
      service: () => {
        const real = t.operator.service()
        return Object.assign(Object.create(real) as BondService, {
          submit: async (signed: Parameters<BondService['submit']>[0]) => {
            this.count(dead)
            await this.checkSaved(signed.arkTx.id, bytesToHex(signed.arkTx.getOutput(0).script!))
            const id = await real.submit(signed)
            this.count(dead)
            this.trace?.()
            return id
          },
        })
      },
      publish: async (wrap) => {
        // A copy is a send to this device. The crash test of the trade itself still stops at each peer message.
        const copy = wrap.tags[0]![1] === this.keys.publicKey('copy')
        if (!copy) this.count(dead)
        await this.checkSent(wrap)
        t.publish(wrap)
        if (!copy) this.count(dead)
        this.trace?.()
      },
      watch: async ({ txid }, contract) => void this.watched.push({ txid, terms: contract.hash }),
      ...this.extra,
    }
  }
  restart() {
    this.dead.value = true
    this.desk = new Desk(this.parts())
  }

  /** Rule 1: what leaves the device is already in the store. */
  private async checkSent(wrap: NostrEvent) {
    const key = wrap.tags[0]![1]!
    if (key === this.keys.publicKey('copy')) {
      const opened = openCopyWrap(wrap, this.keys.secret('copy'), key)
      const rumor = opened?.payload?.rumor
      if (!rumor) return
      const saved = (await this.store.trades()).some(({ sent }) => sent.some((item) => item.rumor.id === rumor.id))
      if (!saved) this.t.broken.push(`${this.role} sent a copy before it saved the message`)
      return
    }
    const secret = this.t.secretOf(key)
    const message = openTradeWrap(wrap, secret, key)!
    const saved = (await this.store.trades()).some(({ sent }) => sent.some(({ rumor }) => rumor.id === message.id))
    // The desk catches errors, so the test looks at this list.
    if (!saved) this.t.broken.push(`${this.role} sent ${message.type} before it saved it`)
  }
  private async checkSaved(txid: string, script: string) {
    const { w } = this.t
    // A transaction that pays a person or the fallback makes no new contract output.
    if ([w.buyer.payout, w.seller.payout, w.fallback].some((address) => bytesToHex(ArkAddress.decode(address).pkScript) === script)) return
    const records = await this.store.trades()
    const attempt = records.flatMap(({ attempts }) => attempts).find((item) => item.txid === txid)
    if (!records.some(({ fallbacks }) => fallbacks[txid])) this.t.broken.push(`${this.role} submitted a contract output before it saved the fallback`)
    if (attempt && !attempt.signedAt) this.t.broken.push(`${this.role} submitted a lock before it saved that it signed`)
  }

  async id() { return (await this.store.trades())[0]?.id ?? '' }
  view = async () => (await this.desk.get(await this.id()))!
  state = async () => (await this.desk.get(await this.id()))?.trade.state ?? null

  async receive() {
    for (const wrap of this.t.take(this)) await this.desk.receive(wrap)
  }
  /** One round of the app. A crash starts it again. */
  async round() {
    try {
      await this.receive()
      await this.desk.tick()
    } catch (error) {
      if (!(error instanceof Crash)) throw error
    }
    if (this.dead.value) this.restart()
  }
}

export class Table {
  readonly operator: TestOperator
  readonly r: ReturnType<typeof rng>
  readonly buyer: Phone
  readonly seller: Phone
  readonly queue: NostrEvent[] = []
  /** Every wrap that a relay took, so a restore can read the copies again. */
  readonly published: NostrEvent[] = []
  /** Each time that rule 1 (save first) was broken. */
  readonly broken: string[] = []
  readonly listing: NostrEvent
  readonly w: World
  loss: number
  constructor(w: World, seed = 1, loss = 0) {
    this.w = w
    this.loss = loss
    this.r = rng(seed)
    this.operator = new TestOperator(w)
    this.buyer = new Phone(this, 'buyer', w.buyer, 'a1')
    this.seller = new Phone(this, 'seller', w.seller, 'a2')
    this.mint(w.buyer, 160_000, 'b1')
    this.mint(w.seller, 60_000, 'c1')
    this.mint(w.seller, 40_000, 'c2')
    const { network, operator, buyerDeposit, sellerDeposit, fallback } = w.params
    this.listing = finalizeEvent({
      kind: 30402, created_at: NOW - 10, content: 'Bitaxe',
      tags: [['d', 'bitaxe'], ['title', 'Bitaxe'], ['expiration', String(NOW + 10 * 86_400)], ...v03ListingTags({
        tradeKey: this.seller.desk.listingKey('bitaxe'), relays: ['wss://seller.example.com'], requiredExt: [], expiration: NOW + 10 * 86_400,
        contracts: [{ id: 'bond-escrow-arkade/1', params: { network, operator, buyerDeposit, sellerDeposit, window: 1_000_000, fallback } }],
      })],
    }, generateSecretKey())
  }
  mint(person: Person, value: number, tag: string) {
    const coin = this.w.coin(person, value, tag)
    this.operator.ledger.mint(coin, person.payout)
    const key = `${coin.txid}:${coin.vout}`
    this.operator.expiry.set(key, coin.expiresAt)
    this.operator.created.set(key, this.now)
  }

  /** Shorten every live coin so a lock must renew or refuse. */
  expireCoinsAt(expiresAt: number) {
    for (const key of this.operator.ledger.coins.keys()) this.operator.expiry.set(key, expiresAt)
  }
  secretOf(key: string): Uint8Array {
    for (const phone of [this.buyer, this.seller]) {
      if (phone.keys.publicKey('listing/bitaxe') === key) return phone.keys.secret('listing/bitaxe')
      if (phone.keys.publicKey('listing/other') === key) return phone.keys.secret('listing/other')
      if (phone.keys.publicKey('copy') === key) return phone.keys.secret('copy')
      for (const [name, text] of phone.store.text) {
        if (!name.startsWith('trade:')) continue
        const { tradeKeyName } = JSON.parse(text) as { tradeKeyName: string }
        if (phone.keys.publicKey(tradeKeyName) === key) return phone.keys.secret(tradeKeyName)
      }
    }
    throw new Error('A message goes to an unknown key')
  }
  publish(wrap: NostrEvent) {
    if (this.r.chance(this.loss)) return
    this.queue.push(wrap)
    this.published.push(wrap)
    if (this.loss && this.r.chance(0.3)) this.queue.push(wrap)
  }
  take(phone: Phone): NostrEvent[] {
    const other = phone === this.buyer ? this.seller : this.buyer
    const listingKeys = ['bitaxe', 'other'].map((d) => this.seller.keys.publicKey(`listing/${d}`))
    const copyKey = phone.keys.publicKey('copy')
    const mine = this.queue.filter((wrap) => {
      const key = wrap.tags[0]![1]!
      if (key === copyKey) return !this.loss || this.r.chance(0.8)
      if (key === other.keys.publicKey('copy')) return false
      const seller = listingKeys.includes(key)
      const otherListing = ['bitaxe', 'other'].map((d) => other.keys.publicKey(`listing/${d}`)).includes(key)
      return !otherListing && seller === (phone === this.seller) && (!this.loss || this.r.chance(0.8))
    })
    for (const wrap of mine) this.queue.splice(this.queue.indexOf(wrap), 1)
    return this.r.shuffle(mine)
  }
  get now() { return this.operator.ledger.now }
  set now(value: number) { this.operator.ledger.now = value }
  total = () => [...this.operator.ledger.coins.values()].reduce((sum, coin) => sum + coin.value, 0)
  balances = () => [this.operator.ledger.balance(this.w.buyer.payout), this.operator.ledger.balance(this.w.seller.payout)]

  terms = () => ({ price: 100_000, contract: 'bond-escrow-arkade/1', params: { ...this.w.params, deadline: DEADLINE }, expires: NOW + 86_400, relays: ['wss://buyer.example.com'] })
  start = async () => {
    await this.seller.desk.addListing(this.listing)
    return this.buyer.desk.offer(this.listing, this.terms())
  }
  /** Run both apps until `done`. Time moves, so that repeats go out. */
  async run(done: () => Promise<boolean>, options: { rounds?: number; seconds?: number; only?: Phone } = {}) {
    const total = this.total()
    for (let i = 0; i < (options.rounds ?? (this.loss ? 400 : 150)); i++) {
      if (await done()) return
      for (const phone of options.only ? [options.only] : this.r.shuffle([this.buyer, this.seller])) {
        await phone.round()
        expect(this.total(), 'no sats appear or vanish').toBe(total)
        expect(this.broken).toEqual([])
      }
      this.now += options.seconds ?? 20
    }
    const show = async (phone: Phone) => { const v = await phone.desk.get(await phone.id()); return `${phone.role}: ${v?.trade.state} ${v?.record.fault ?? ''} attempts ${JSON.stringify(v?.record.attempts.map(({ n, dead, signedAt }) => ({ n, dead, signedAt })))} types ${v?.trade.locks.map((m) => `${m.author === phone.t.w.buyer.tradeKey}${(m.body.contract as { step: string; attempt: number }).step}${(m.body.contract as { attempt: number }).attempt}`)}` }
    throw new Error(`Not finished. ${await show(this.buyer)} | ${await show(this.seller)}`)
  }
  /** Both stores, the ledger, the relay and the clock, so a restore can continue from this moment. */
  snapshot() {
    return {
      buyer: [...this.buyer.store.text],
      seller: [...this.seller.store.text],
      coins: [...this.operator.ledger.coins].map(([key, coin]) => [key, { ...coin }] as const),
      spends: [...this.operator.ledger.spends].map(([key, spend]) => [key, structuredClone(spend)] as const),
      txs: [...this.operator.txs],
      seen: [...this.operator.seen].map(([key, coin]) => [key, { ...coin }] as const),
      expiry: [...this.operator.expiry],
      created: [...this.operator.created],
      renewWorks: this.operator.renewWorks,
      hidden: [...this.operator.hidden],
      now: this.now,
      queue: this.queue.slice(),
      published: this.published.slice(),
      buyerWatched: this.buyer.watched.map((item) => ({ ...item })),
      sellerWatched: this.seller.watched.map((item) => ({ ...item })),
    }
  }
  load(snap: ReturnType<Table['snapshot']>) {
    const fill = (store: MemoryStore, rows: [string, string][]) => {
      store.text.clear()
      for (const [key, value] of rows) store.text.set(key, value)
    }
    fill(this.buyer.store, snap.buyer)
    fill(this.seller.store, snap.seller)
    this.operator.ledger.coins.clear()
    for (const [key, coin] of snap.coins) this.operator.ledger.coins.set(key, { ...coin })
    this.operator.ledger.spends.clear()
    for (const [key, spend] of snap.spends) this.operator.ledger.spends.set(key, structuredClone(spend))
    this.operator.txs.clear()
    for (const [key, tx] of snap.txs) this.operator.txs.set(key, tx)
    this.operator.seen.clear()
    for (const [key, coin] of snap.seen) this.operator.seen.set(key, { ...coin })
    this.operator.expiry.clear()
    for (const [key, expires] of snap.expiry) this.operator.expiry.set(key, expires)
    this.operator.created.clear()
    for (const [key, created] of snap.created) this.operator.created.set(key, created)
    this.operator.renewWorks = snap.renewWorks
    this.operator.hidden.clear()
    for (const id of snap.hidden) this.operator.hidden.add(id)
    this.now = snap.now
    this.queue.length = 0
    this.queue.push(...snap.queue)
    this.published.length = 0
    this.published.push(...snap.published)
    this.buyer.watched = snap.buyerWatched.map((item) => ({ ...item }))
    this.seller.watched = snap.sellerWatched.map((item) => ({ ...item }))
    this.buyer.steps = 0
    this.seller.steps = 0
    this.buyer.stopAt = Infinity
    this.seller.stopAt = Infinity
    this.buyer.trace = undefined
    this.seller.trace = undefined
    this.buyer.restart()
    this.seller.restart()
  }
  both = (state: string) => async () => (await this.buyer.state()) === state && (await this.seller.state()) === state
  /** Offer, accept and lock. */
  async lock(): Promise<string> {
    const id = await this.start()
    await this.run(async () => (await this.seller.state()) === 'offered')
    await this.seller.desk.accept(id)
    await this.run(this.both('locked'))
    return id
  }
}
