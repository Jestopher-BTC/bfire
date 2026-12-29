import type { Event as NostrEvent } from 'nostr-tools/pure'
import { agreementFromOffer, applyAmend, parseOfferBody } from '../../src/protocol/v03/agreement'
import { lockBlocker, maySignWithoutAsking } from '../../src/protocol/v03/consent'
import { readTrade, type Proposal, type Trade } from '../../src/protocol/v03/trade'
import { createTradeRumor, openTradeWrap, parseRumor, wrapTradeRumor, type Rumor } from '../../src/protocol/v03/transport'
import type { Agreement, ContractView, Role, TradeMessage } from '../../src/protocol/v03/types'
import { buildBondContract, contractIdentity, type BondContract } from '../../src/ark/bondEscrow1/contract'
import { classifySpend } from '../../src/ark/bondEscrow1/status'
import {
  assertPeerFallback, assertPeerSignature, buildAmend, buildLock, buildSettleTx, buildWithdraw, combineSignatures, completeBuyerLock,
  mustWithdrawLock, signAmend, signFallback, signFor, signSellerLock,
  type AmendPlan, type FallbackPlan, type Live, type LiveOutpoint, type LockPlan, type LockShare, type SignatureData,
} from '../../src/ark/bondEscrow1/transactions'
import { deserializeFundingCoin, serializeFundingCoin, type SerializedFundingCoin } from '../../src/ark/liveEscrow'
import type { SignedOffchainTx } from '../../src/ark/offchain'
import type { FundingCoin } from '../../src/ark/funding'
import { COIN_EXPIRY, NOW, PROFILES, type LedgerOperator, type Person, type World } from './world'

/** Loses, repeats and reorders messages. It never shows a message to the wrong key. */
export class BadRelay {
  readonly queue: NostrEvent[] = []
  constructor(readonly r: { chance(p: number): boolean; shuffle<T>(items: readonly T[]): T[] }, readonly loss: number) {}
  publish(event: NostrEvent) {
    if (this.r.chance(this.loss)) return
    this.queue.push(event)
    if (this.r.chance(0.3)) this.queue.push(event)
  }
  take(key: string): NostrEvent[] {
    const mine = this.queue.filter((event) => event.tags[0]![1] === key && this.r.chance(0.8))
    for (const event of mine) this.queue.splice(this.queue.indexOf(event), 1)
    return this.r.shuffle(mine)
  }
}

/** One trader's app. Its whole memory is `saved`, so a restart keeps only what was stored. */
export class Device {
  saved: { sent: Rumor[]; received: Rumor[] } = { sent: [], received: [] }
  tradeId = ''
  clock = NOW
  constructor(
    readonly w: World, readonly role: Role, readonly me: Person, readonly peer: Person,
    readonly relay: BadRelay, readonly ledger: LedgerOperator, readonly coins: FundingCoin[],
  ) {}

  restart() {
    this.saved = JSON.parse(JSON.stringify(this.saved))
  }

  send(type: string, re: string | null, body: Record<string, unknown>): Rumor {
    const rumor = createTradeRumor({
      secret: this.me.tradeSecret, recipient: this.peer.tradeKey, createdAt: ++this.clock, type,
      ...(re ? { re, trade: this.tradeId } : {}), body: JSON.parse(JSON.stringify(body)),
    })
    this.saved.sent.push(rumor)
    return rumor
  }

  sync() {
    for (const event of this.relay.take(this.me.tradeKey)) {
      const message = openTradeWrap(event, this.me.tradeSecret, this.me.tradeKey)
      if (!message || this.saved.received.some(({ id }) => id === message.id)) continue
      if (message.type === 'offer' && !this.tradeId) this.tradeId = message.id
      this.saved.received.push({
        id: message.id, pubkey: message.author, created_at: message.createdAt, kind: 3402, tags: [['p', message.recipient]],
        content: JSON.stringify({ bf: '0.3', type: message.type, ...(message.re ? { trade: message.trade, re: message.re } : {}), body: message.body }),
      })
    }
    for (const rumor of this.saved.sent) {
      this.relay.publish(wrapTradeRumor({ rumor, secret: this.me.tradeSecret, recipient: this.peer.tradeKey, keepUntil: NOW, now: NOW }))
    }
  }

  messages(): TradeMessage[] {
    return [...this.saved.sent, ...this.saved.received].map((rumor) => ({ ...parseRumor(rumor)!, id: rumor.id }))
  }
  read(view: ContractView): Trade | null {
    return readTrade({
      tradeId: this.tradeId, messages: this.messages(), sellerTradeKey: this.role === 'seller' ? this.me.tradeKey : this.peer.tradeKey,
      profiles: PROFILES, view, now: this.ledger.now,
    })
  }

  private live(): Live {
    return this.w.live(this.ledger.now)
  }
  private step(trade: Trade, person: Person, step: string): TradeMessage | undefined {
    return trade.locks.find((m) => m.author === person.tradeKey && (m.body.contract as { step: string }).step === step)
  }

  /** The lock as it was built at the time of the messages. */
  private lockPlan(trade: Trade, live = this.live()): LockPlan | null {
    const share = (person: Person): LockShare | null => {
      const message = this.step(trade, person, 'coins')
      if (!message) return null
      const data = message.body.contract as { coins: SerializedFundingCoin[]; change: string }
      return { coins: data.coins.map((coin) => ({ ...deserializeFundingCoin(coin), expiresAt: COIN_EXPIRY })), change: data.change }
    }
    const [mine, theirs] = [share(this.me), share(this.peer)]
    if (!mine || !theirs || !trade.agreement) return null
    const shares = this.role === 'buyer' ? { buyer: mine, seller: theirs } : { buyer: theirs, seller: mine }
    return buildLock(buildBondContract(trade.agreement), shares, live)
  }

  private identity(contract: BondContract) {
    return contractIdentity(this.me.secret, contract)
  }
  private get other(): Role {
    return this.role === 'buyer' ? 'seller' : 'buyer'
  }

  /** Follow the money from the lock to its present place. */
  look(): { trade: Trade | null; contract: BondContract | null; coin: LiveOutpoint | null; fallback: FallbackPlan | null } {
    const start = this.tradeId ? this.read({ kind: 'none' }) : null
    const accepted = start && { ...start, agreement: start.agreement }
    const lock = accepted ? this.lockPlan(accepted, this.w.live()) : null
    if (!lock) return { trade: start, contract: null, coin: null, fallback: null }
    let { contract, coin, fallback } = lock as { contract: BondContract; coin: { txid: string; vout: number }; fallback: FallbackPlan }
    for (;;) {
      if (this.ledger.has(contract, coin.txid)) {
        return { trade: this.read({ kind: 'locked', agreementHash: contract.hash }), contract, coin: { ...coin, expiresAt: COIN_EXPIRY }, fallback }
      }
      const spend = this.ledger.spends.get(`${coin.txid}:0`)
      if (!spend) return { trade: start, contract, coin: null, fallback }
      const trade: Trade = this.read({ kind: 'locked', agreementHash: contract.hash })!
      const candidates = trade.proposals.flatMap((p) => (p.action.kind === 'amend' ? [buildBondContract(p.action.next)] : []))
      const result = classifySpend(contract, spend, candidates)
      if (result.kind === 'amended') {
        const plan: AmendPlan = buildAmend(contract, result.next, { ...coin, expiresAt: COIN_EXPIRY }, this.w.live())
        contract = result.next
        coin = plan.coin
        fallback = plan.fallback
        continue
      }
      const agreementHash = result.kind === 'unknown' ? 'unknown' : contract.hash
      const view: ContractView = result.kind === 'settled' ? { ...result, agreementHash } : { kind: result.kind === 'expired' ? 'expired' : 'locked', agreementHash }
      return { trade: this.read(view), contract, coin: null, fallback }
    }
  }

  submit(signed: SignedOffchainTx) {
    try {
      this.ledger.submit(signed)
    } catch (error) {
      if ((error as Error).message !== 'VTXO_ALREADY_SPENT') throw error
    }
  }

  /** The automatic part of the app. It never answers a question that needs the user. */
  async work(): Promise<void> {
    const { trade, contract, coin } = this.look()
    if (!trade) return
    if (trade.state === 'accepted' && trade.baseId && !lockBlocker(trade, this.ledger.now)) await this.workLock(trade)
    if (trade.state !== 'locked' || !contract || !coin) return
    for (const proposal of trade.proposals) {
      const live = { now: this.ledger.now, fundsExpireAt: coin.expiresAt }
      if (!maySignWithoutAsking({ trade, proposal, role: this.role, live })) continue
      const answer = proposal.from === this.role
        ? this.messages().find((m) => m.type === 'approve' && m.re === proposal.id && m.author === this.peer.tradeKey)?.body.contract
        : proposal.message.body.contract
      if (!answer) continue
      await this.complete(proposal, contract, coin, answer)
      return
    }
  }

  private async workLock(trade: Trade) {
    if (!this.step(trade, this.me, 'coins')) {
      this.send('lock', trade.baseId, { contract: { step: 'coins', attempt: 1, coins: this.coins.map(serializeFundingCoin), change: this.me.payout } })
      return
    }
    const plan = this.lockPlan(trade)
    if (!plan) return
    if (!this.step(trade, this.me, 'fallback')) {
      this.send('lock', trade.baseId, { contract: { step: 'fallback', attempt: 1, ...(await signFallback(plan.fallback, this.identity(plan.contract))) } })
      return
    }
    const received = this.step(trade, this.peer, 'fallback')?.body.contract
    if (!received) return
    const theirs = assertPeerFallback(plan.fallback, received, this.other)
    const signed = this.step(trade, this.role === 'seller' ? this.me : this.peer, 'sign')
    if (this.role === 'seller') {
      if (!signed) {
        this.send('lock', trade.baseId, { contract: { step: 'sign', attempt: 1, ...(await signSellerLock(plan, this.me.identity, theirs)) } })
      } else if (mustWithdrawLock(signed.createdAt, this.ledger.now)) {
        const tx = buildWithdraw(plan, 'seller', this.coins[0]!, this.me.payout, this.live())
        this.submit(combineSignatures(tx, [await signFor(tx, this.me.identity, [0])]))
      }
    } else if (signed && !this.stopped) {
      const { contract: sellerSignature } = signed.body
      this.submit(await completeBuyerLock({
        plan, wallet: this.me.identity, sellerFallback: theirs, sellerSignature, sellerSignedAt: signed.createdAt, now: this.ledger.now,
      }))
    }
  }
  /** A buyer that stops before the last step. */
  stopped = false

  private async complete(proposal: Proposal, contract: BondContract, coin: LiveOutpoint, answer: unknown) {
    const signers = new Map([[0, [contract.signers[this.other]]]])
    if (proposal.action.kind === 'settle') {
      const tx = buildSettleTx(contract, coin, proposal.action.allocation, this.w.info)
      const checked = assertPeerSignature({ expected: tx, received: answer, signers })
      this.submit(combineSignatures(tx, [checked, await signFor(tx, this.identity(contract), [0])]))
      return
    }
    const plan = buildAmend(contract, buildBondContract(proposal.action.next), coin, this.live())
    const theirs = assertPeerFallback(plan.fallback, (answer as { fallback: unknown }).fallback, this.other)
    const checked = assertPeerSignature({ expected: plan.tx, received: answer, signers })
    this.submit(combineSignatures(plan.tx, [checked, await signAmend(plan, this.identity(contract), theirs)]))
  }

  /** One device alone pays the fallback after the deadline, from its saved messages. */
  async expire() {
    const { contract, fallback } = this.look()
    if (!contract || !fallback) throw new Error('Nothing is locked')
    const saved = this.messages().filter((m) => m.author === this.peer.tradeKey)
      .map((m) => m.body.contract as Record<string, unknown> | undefined)
      .flatMap((c) => (c ? [c.step === 'fallback' ? c : c.fallback] : []))
    for (const data of saved) {
      let theirs
      try {
        theirs = assertPeerFallback(fallback, data, this.other)
      } catch {
        continue
      }
      const mine = await signFallback(fallback, this.identity(contract))
      this.ledger.submit(combineSignatures(fallback.offchain, [theirs.signature.offchain, mine.offchain]))
      return
    }
    throw new Error('The fallback signature of the other trader is not saved')
  }

  // Taps by the user
  offer() {
    this.tradeId = this.send('offer', null, this.w.offerBody() as never).id
  }
  accept() {
    const offer = this.messages().find((m) => m.type === 'offer')
    if (!offer || this.messages().some((m) => m.type === 'accept')) return
    const parsed = parseOfferBody(offer.body, PROFILES)
    if (!parsed.ok) throw new Error(parsed.error)
    this.send('accept', offer.id, { agreement: agreementFromOffer(offer.id, parsed.value.offer, this.w.sellerParty) as Agreement })
  }
  async propose(body: Record<string, unknown>, sign = false) {
    const { trade, contract, coin } = this.look()
    if (trade?.state !== 'locked' || !trade.agreement || !contract || !coin || !trade.baseId) throw new Error('The trade is not locked')
    let data: Partial<SignatureData> & { fallback?: unknown } | undefined
    if (body.amend) {
      const next = applyAmend(trade.agreement, body.amend, trade.profile)
      if (!next.ok) throw new Error(next.error)
      const plan = buildAmend(contract, buildBondContract(next.value), coin, this.live())
      data = { fallback: await signFallback(plan.fallback, this.identity(plan.next)) }
    } else if (sign) {
      const allocation = body.allocation as { buyer: number; seller: number }
      data = await signFor(buildSettleTx(contract, coin, allocation, this.w.info), this.identity(contract), [0])
    }
    return this.send('propose', trade.baseId, { ...body, ...(data ? { contract: data } : {}) })
  }
  async approveAll(): Promise<boolean> {
    const { trade, contract, coin } = this.look()
    if (trade?.state !== 'locked' || !contract || !coin) return false
    let sent = false
    for (const proposal of trade.proposals) {
      if (proposal.from === this.role || proposal.approved) continue
      if (proposal.action.kind === 'settle') {
        if (proposal.message.body.contract) continue
        const tx = buildSettleTx(contract, coin, proposal.action.allocation, this.w.info)
        this.send('approve', proposal.id, { contract: await signFor(tx, this.identity(contract), [0]) })
      } else {
        const plan = buildAmend(contract, buildBondContract(proposal.action.next), coin, this.live())
        const theirs = assertPeerFallback(plan.fallback, (proposal.message.body.contract as { fallback: unknown }).fallback, this.other)
        const signature = await signAmend(plan, this.identity(contract), theirs)
        this.send('approve', proposal.id, { contract: { ...signature, fallback: await signFallback(plan.fallback, this.identity(plan.next)) } })
      }
      sent = true
    }
    return sent
  }
}
