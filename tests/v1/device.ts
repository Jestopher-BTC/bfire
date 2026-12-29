import type { Event as NostrEvent } from 'nostr-tools/pure'
import { agreementFromOffer, parseOfferBody } from '../../src/protocol/v1/agreement'
import { lockBlocker, maySignWithoutAsking } from '../../src/protocol/v1/consent'
import { readTrade, type Proposal, type Trade } from '../../src/protocol/v1/trade'
import { createTradeRumor, openTradeWrap, parseRumor, wrapTradeRumor, type Rumor } from '../../src/protocol/v1/transport'
import type { Agreement, ContractView, Role, TradeMessage } from '../../src/protocol/v1/types'
import { buildBondContract, type BondContract } from '../../src/ark/bondEscrow1/contract'
import { classifySpend } from '../../src/ark/bondEscrow1/status'
import {
  assertPeerSignature, buildAmendTx, buildLockTx, buildSettleTx, coinSigners, combineSignatures, lockInputIndexes, signFor,
  type LockShare, type SignatureData,
} from '../../src/ark/bondEscrow1/transactions'
import { deserializeFundingCoin, serializeFundingCoin, type SerializedFundingCoin } from '../../src/ark/liveEscrow'
import type { UnsignedOffchainTx } from '../../src/ark/offchain'
import type { FundingCoin } from '../../src/ark/funding'
import { NOW, PROFILES, type LedgerOperator, type Person, type World } from './world'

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
        content: JSON.stringify({ bf: '1', type: message.type, ...(message.re ? { trade: message.trade, re: message.re } : {}), body: message.body }),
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

  private shares(trade: Trade): Record<Role, LockShare> | null {
    const share = (person: Person): LockShare | null => {
      const body = trade.locks.find((m) => m.author === person.tradeKey && (m.body.contract as { step: string }).step === 'coins')?.body
      if (!body) return null
      const data = body.contract as { coins: SerializedFundingCoin[]; change: string }
      return { coins: data.coins.map(deserializeFundingCoin), change: data.change }
    }
    const [mine, theirs] = [share(this.me), share(this.peer)]
    if (!mine || !theirs) return null
    return this.role === 'buyer' ? { buyer: mine, seller: theirs } : { buyer: theirs, seller: mine }
  }

  /** Follow the money from the lock to its present place. */
  async look(): Promise<{ trade: Trade | null; contract: BondContract | null; coin: { txid: string; vout: number } | null }> {
    const start = this.tradeId ? this.read({ kind: 'none' }) : null
    const shares = start?.agreement ? this.shares(start) : null
    if (!start?.agreement || !shares) return { trade: start, contract: null, coin: null }
    let contract = await buildBondContract(start.agreement, this.w.client)
    let coin = { txid: buildLockTx(contract, shares, this.w.info).arkTx.id, vout: 0 }
    for (;;) {
      if (this.ledger.has(contract, coin.txid)) {
        return { trade: this.read({ kind: 'locked', agreementHash: contract.hash }), contract, coin }
      }
      const spend = this.ledger.spends.get(`${coin.txid}:0`)
      if (!spend) return { trade: start, contract, coin: null }
      const trade: Trade = this.read({ kind: 'locked', agreementHash: contract.hash })!
      const candidates = await Promise.all(
        trade.proposals.flatMap((p) => (p.action.kind === 'amend' ? [buildBondContract(p.action.next, this.w.client)] : [])),
      )
      const result = classifySpend(contract, spend, candidates)
      if (result.kind === 'amended') {
        contract = result.next
        coin = { txid: result.txid, vout: 0 }
        continue
      }
      const agreementHash = result.kind === 'unknown' ? 'unknown' : contract.hash
      const view: ContractView = result.kind === 'settled' ? { ...result, agreementHash } : { kind: result.kind === 'expired' ? 'expired' : 'locked', agreementHash }
      return { trade: this.read(view), contract, coin: null }
    }
  }

  async build(proposal: Proposal, contract: BondContract, coin: { txid: string; vout: number }): Promise<UnsignedOffchainTx> {
    return proposal.action.kind === 'settle'
      ? buildSettleTx(contract, coin, proposal.action.allocation, this.w.info)
      : buildAmendTx(contract, await buildBondContract(proposal.action.next, this.w.client), coin, this.w.info)
  }

  submit(tx: UnsignedOffchainTx, parts: SignatureData[], paths: string[][]) {
    try {
      this.ledger.submit(combineSignatures(tx, parts), paths)
    } catch (error) {
      if ((error as Error).message !== 'VTXO_ALREADY_SPENT') throw error
    }
  }

  /** The automatic part of the app. It never answers a question that needs the user. */
  async work(): Promise<Trade | null> {
    const { trade, contract, coin } = await this.look()
    if (!trade) return null
    if (trade.state === 'accepted' && trade.baseId && !lockBlocker(trade, this.ledger.now)) {
      const steps = trade.locks.filter((m) => m.author === this.me.tradeKey).map((m) => (m.body.contract as { step: string }).step)
      if (!steps.includes('coins')) {
        this.send('lock', trade.baseId, { contract: { step: 'coins', attempt: 1, coins: this.coins.map(serializeFundingCoin), change: this.me.payout } })
        return this.work()
      }
      const shares = this.shares(trade)
      if (shares && contract) {
        const tx = buildLockTx(contract, shares, this.w.info)
        if (!steps.includes('sign')) {
          this.send('lock', trade.baseId, { contract: { step: 'sign', attempt: 1, ...(await signFor(tx, this.me.identity, lockInputIndexes(shares, this.role))) } })
          return this.work()
        }
        const signature = (person: Person) => trade.locks.find((m) => m.author === person.tradeKey && (m.body.contract as { step: string }).step === 'sign')?.body.contract
        const theirs = signature(this.peer)
        if (theirs) {
          const other = this.role === 'buyer' ? 'seller' : 'buyer'
          const signers = new Map(lockInputIndexes(shares, other).map((index, i) => [index, coinSigners(shares[other].coins[i]!, this.w.operatorKey)]))
          const checked = assertPeerSignature({ expected: tx, received: theirs, signers })
          const paths = [...shares.seller.coins, ...shares.buyer.coins].map((c) => coinSigners(c, this.w.operatorKey))
          this.submit(tx, [checked, signature(this.me) as SignatureData], paths)
        }
      }
    }
    if (trade.state === 'locked' && contract && coin) {
      for (const proposal of trade.proposals) {
        if (!maySignWithoutAsking({ trade, proposal, role: this.role })) continue
        const answer = proposal.from === this.role
          ? this.messages().find((m) => m.type === 'approve' && m.re === proposal.id && m.author === this.peer.tradeKey)?.body.contract
          : proposal.message.body.contract
        if (!answer) continue
        const tx = await this.build(proposal, contract, coin)
        const checked = assertPeerSignature({ expected: tx, received: answer, signers: new Map([[0, [this.peer.contractKey]]]) })
        this.submit(tx, [checked, await signFor(tx, this.me.identity, [0])], [[this.w.buyer.contractKey, this.w.seller.contractKey]])
        break
      }
    }
    return (await this.look()).trade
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
    const { trade, contract, coin } = await this.look()
    if (trade?.state !== 'locked' || !contract || !coin || !trade.baseId) throw new Error('The trade is not locked')
    let data = {}
    if (sign) {
      const allocation = body.allocation as { buyer: number; seller: number }
      data = { contract: await signFor(buildSettleTx(contract, coin, allocation, this.w.info), this.me.identity, [0]) }
    }
    return this.send('propose', trade.baseId, { ...body, ...data })
  }
  async approveAll(): Promise<boolean> {
    const { trade, contract, coin } = await this.look()
    if (trade?.state !== 'locked' || !contract || !coin) return false
    let sent = false
    for (const proposal of trade.proposals) {
      if (proposal.from === this.role || proposal.approved || proposal.message.body.contract) continue
      this.send('approve', proposal.id, { contract: await signFor(await this.build(proposal, contract, coin), this.me.identity, [0]) })
      sent = true
    }
    return sent
  }
}
