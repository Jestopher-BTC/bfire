/**
 * Runs the v0.3 trades of one user: stores them, sends messages, and does every step that needs no question.
 *
 * Two rules protect the funds:
 * 1. Save first. A signature leaves this device only after the record with it is on disk.
 * 2. One task for one trade at a time, in all tabs. Each task reads the record again from the store.
 */
import type { Identity, OnchainProvider, RestIndexerProvider } from '@arkade-os/sdk'
import { verifyEvent, type Event as NostrEvent } from 'nostr-tools/pure'
import { selectCoveringCoins, type FundingCoin } from '../../ark/funding'
import { deserializeFundingCoin, serializeFundingCoin, type SerializedFundingCoin } from '../../ark/liveEscrow'
import { signedOffchainFromPsbts, type SignedOffchainTx } from '../../ark/offchain'
import { buildBondContract, contractIdentity, type BondContract } from '../../ark/bondEscrow1/contract'
import { defendExit, exitIsOver, planFromCopy, saveExit, type Bitcoin, type ExitPlan, type ExitStep, type FeeWallet } from '../../ark/bondEscrow1/exit'
import type { BondService, ContractStatus } from '../../ark/bondEscrow1/service'
import { OPERATOR_PINS } from '../../ark/bondEscrow1/pins'
import { earliestExpiry, offerDeadlineError, OFFER_COINS_EXPIRE_TOO_SOON } from '../../ark/bondEscrow1/coinLifetime'
import { DUST_SATS, EXPIRY_MARGIN_SEC, bondParams, type BondNetwork } from '../../ark/bondEscrow1/terms'
import {
  assertPeerFallback, assertPeerSignature, buildAmend, buildFallback, buildLock, buildSelfSpend, buildSettleTx, combineSignatures,
  completeBuyerLock, finalizeOnchainFallback, lockAmounts, mustWithdrawLock, signAmend, signFallback, signFor, signSellerLock,
  type FallbackPlan, type FallbackSignature, type Live, type LiveOutpoint, type LockPlan, type LockShare, type VerifiedFallback,
} from '../../ark/bondEscrow1/transactions'
import { agreementFromOffer, agreementHash, applyAmend, parseAccept, parseOfferBody } from '../../protocol/v03/agreement'
import { isObject, type JsonObject } from '../../protocol/v03/canonical'
import { lockBlocker, maySignWithoutAsking } from '../../protocol/v03/consent'
import { readV03Listing } from '../../protocol/v03/listing'
import type { ProfileRegistry } from '../../protocol/v03/profile'
import { readTrade, type Proposal, type Trade } from '../../protocol/v03/trade'
import { createTradeRumor, openTradeRumor, parseRumor, wrapTradeRumor, type Rumor } from '../../protocol/v03/transport'
import { CORE_TYPES, type Agreement, type Allocation, type Amend, type ContractView, type OfferBody, type Party, type Role, type TradeMessage } from '../../protocol/v03/types'
import { COPY_KEY_NAME, contractKeyNameForOffer, listingKeyName, newContractKeyName, newTradeKeyName, type KeyRing } from './keys'
import { joinCopyFragments, openCopyWrap, stateHash, wrapCopy, type CopyFragment, type CopyState, type OpenedCopy } from './copies'
import { due, finalWords, messageOf, repeatAnswer, sentNow } from './outbox'
import {
  MAX_ATTEMPTS, MAX_COINS, MAX_CORE_MESSAGES, MAX_EXTENSION_MESSAGES, MAX_HELD_OFFERS, MAX_OPEN_OFFERS, MAX_OPEN_OFFERS_PER_LISTING,
  coinKey, reservedCoins, type Attempt, type ListingRecord, type Place, type TradeRecord,
} from './record'
import type { TradeStore } from './store'

export interface DeskWallet {
  identity: Identity
  address(): Promise<string>
  /** Coins that can be spent inside Arkade now, and that do not expire before `until` (Unix seconds). */
  coins(until: number): Promise<FundingCoin[]>
  /** Settle coins that expire before `until` into a new batch. */
  renew?(until: number): Promise<void>
}
export type DeskService = Pick<BondService, 'live' | 'liveCoins' | 'status' | 'submit' | 'spender' | 'lockTxids' | 'spendsBothTraders'>
export interface DeskParts {
  store: TradeStore
  keys: KeyRing
  /** The network of the wallet. */
  network: BondNetwork
  profiles: ProfileRegistry
  /** The extensions that this app supports in the terms of an offer, such as `delivery/1`. */
  extensions?: ReadonlySet<string>
  /** Relays of this user, for copies to itself. Listing relays and offer relays are added too. */
  relays?: string[]
  wallet: DeskWallet
  /** For the operator that the agreement names. The pins allow only known operators. */
  service(operator: string): DeskService
  publish(wrap: NostrEvent, relays: string[]): Promise<void>
  /** For the exit copy. Without it, the trade works, but this device cannot leave Arkade alone. */
  exit?: { indexer: Pick<RestIndexerProvider, 'getVtxoChain' | 'getVirtualTxs'>; bitcoin: Bitcoin & Pick<OnchainProvider, 'getRawTransaction'>; fees?: Omit<FeeWallet, 'paid'> }
  /** Tell the watcher about the newest output. */
  watch?(output: { txid: string; vout: number }, contract: BondContract): Promise<void>
  clock?(): number
}

export interface TradeSummary {
  record: TradeRecord
  trade: Trade
}

const CALL_LIMIT_MS = 30_000
/** A lock has 10 minutes, so a copy must not wait as long as a slow operator. */
const COPY_LIMIT_MS = 8_000
/** After a copy fails, wait this long before the next try. The same first delay as a repeated message. */
const COPY_RETRY_SEC = 30
/** While restoring, wraps for a trade that is not here yet wait for the copies. */
const MAX_HELD_WRAPS = 200
const SOON = 15
const QUIET = 300
const SLOW = 600
/** Look on Bitcoin this often. The spec needs two checks in the shorter delay, and the delays are 7 days on the main network. */
const DEFENSE = 3_600
const extension = (type: string) => !(CORE_TYPES as readonly string[]).includes(type)
const peerOf = (role: Role): Role => (role === 'buyer' ? 'seller' : 'buyer')
/** An offer that waits for this seller. A restored one can have an answer that this device does not know. */
const neverAnswered = (record: TradeRecord) => record.role === 'seller' && record.sent.length === 0 && !record.restored
const text = (error: unknown) => (error instanceof Error ? error.message : String(error))

interface LockData {
  step?: unknown
  attempt?: unknown
  coins?: unknown
  change?: unknown
}
const lockData = (message: TradeMessage): LockData => (message.type === 'lock' && isObject(message.body.contract) ? message.body.contract : {})

export class Desk {
  private readonly parts: DeskParts
  private readonly clock: () => number
  private readonly listeners = new Set<(id: string) => void>()
  private readonly publicKeys = new Map<string, string>()
  private readonly copyParts = new Map<string, CopyFragment[]>()
  /** Own message copies that arrived before the state copy of that trade. */
  private readonly copyWait = new Map<string, Rumor[]>()
  /** Valid peer messages that arrived while restoring, before the trade was here. */
  private readonly heldWraps: { trade: string; wrap: NostrEvent }[] = []

  constructor(parts: DeskParts) {
    this.parts = parts
    this.clock = () => parts.clock?.() ?? Math.floor(Date.now() / 1000)
  }

  private publicKey(name: string): string {
    const known = this.publicKeys.get(name) ?? this.parts.keys.publicKey(name)
    this.publicKeys.set(name, known)
    return known
  }

  // -------------------------------------------------------------------------
  // Read
  // -------------------------------------------------------------------------

  /** For this tab only. A second tab reads the store again when it shows a trade. */
  onChange(listener: (id: string) => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  async list(): Promise<TradeSummary[]> {
    return (await this.parts.store.trades()).flatMap((record) => {
      if (!this.hasOffer(record)) return []
      const trade = this.read(record)
      return trade ? [{ record, trade }] : []
    })
  }

  async get(id: string): Promise<TradeSummary | null> {
    const record = await this.parts.store.trade(id)
    const trade = record && this.read(record)
    return trade ? { record, trade } : null
  }

  /** Coins that the wallet must not spend. */
  reserved = async () => reservedCoins(await this.parts.store.trades())

  /** The keys and relays where this device reads. A sender hides the time, so ask for the wraps of the last days again. */
  async inboxes(): Promise<{ key: string; relays: string[] }[]> {
    const listings = (await this.parts.store.listings()).map(({ tradeKey, event }) => ({ key: tradeKey, relays: this.relaysOf(event) }))
    const trades = (await this.parts.store.trades()).filter((record) => this.hasOffer(record))
    const buying = trades.filter(({ role, closed }) => role === 'buyer' && !closed)
      .map((record) => ({ key: this.publicKey(record.tradeKeyName), relays: this.offerOf(record).relays }))
    const copyRelays = [...new Set([
      ...(this.parts.relays ?? []),
      ...listings.flatMap(({ relays }) => relays),
      ...trades.flatMap((record) => [...this.ownRelays(record), ...(record.copyRelays ?? [])]),
    ])]
    // Copies are read only while the user is restoring. A normal device must not take back what it removed.
    if (!(await this.parts.store.flag('restoring'))) return [...listings, ...buying]
    return [...listings, ...buying, { key: this.publicKey(COPY_KEY_NAME), relays: copyRelays }]
  }

  private relaysOf(event: unknown): string[] {
    const tags = (event as NostrEvent | undefined)?.tags
    const relays = tags?.find((tag) => tag[0] === 'relays')?.slice(1) ?? []
    return relays.filter((url) => /^wss:\/\/[^\s]+$/.test(url))
  }

  /** Relays of this user for this trade. The seller reads on the listing relays, the buyer on the offer relays. */
  private ownRelays(record: TradeRecord): string[] {
    return record.role === 'seller' ? this.relaysOf(record.listing) : this.offerOf(record).relays
  }

  private listingId(record: TradeRecord): string {
    return (record.listing as NostrEvent | undefined)?.tags?.find((tag) => tag[0] === 'd')?.[1] ?? ''
  }

  private messages = (record: TradeRecord): TradeMessage[] => [...record.sent.map(messageOf), ...record.received]
  /** A record without its offer cannot be read. The desk skips it until the offer is there. */
  private hasOffer = (record: TradeRecord) => this.messages(record).some(({ id }) => id === record.id)
  private offerOf = (record: TradeRecord) => this.messages(record).find(({ id }) => id === record.id)!.body as unknown as OfferBody
  private offerRumorOf(record: TradeRecord): Rumor | undefined {
    return record.offerRumor ?? record.sent.find(({ rumor }) => rumor.id === record.id)?.rumor
  }

  private read(record: TradeRecord, place: Place = record.place): Trade | null {
    const view: ContractView =
      place.kind === 'none' ? { kind: 'none' }
      : place.kind === 'settled' ? { kind: 'settled', agreementHash: place.agreementHash, allocation: place.allocation }
      : place.kind === 'expired' ? { kind: 'expired', agreementHash: place.agreementHash }
      : { kind: 'locked', agreementHash: place.kind === 'unknown' ? 'unknown' : place.agreementHash }
    return readTrade({
      tradeId: record.id, messages: this.messages(record), profiles: this.parts.profiles, supportedExt: this.parts.extensions, view, now: this.clock(),
      sellerTradeKey: record.role === 'seller' ? this.publicKey(record.tradeKeyName) : record.peer,
    })
  }

  // -------------------------------------------------------------------------
  // Save and send
  // -------------------------------------------------------------------------

  private async save(record: TradeRecord, dirty = true) {
    // A save that changes nothing must not send the copies again.
    if (dirty && record.id && !neverAnswered(record)) {
      const pending = record.sent.some(({ rumor }) => !(record.copied ?? []).includes(rumor.id))
      const next = { ...this.copyState(record), n: 1 }
      const previous = record.copiedState
      if (pending || previous !== stateHash(next)) {
        if (previous !== undefined && previous !== stateHash(next)) record.copySeq = (record.copySeq ?? 1) + 1
        else record.copySeq ??= 1
        record.copyDirty = true
      }
    }
    await this.parts.store.saveTrade(record)
    this.listeners.forEach((listener) => listener(record.id))
  }

  /** Add a message to the record. It goes out only after the next save (rule 1). */
  private write(record: TradeRecord, type: string, re: string | null, body: Record<string, unknown>, at = this.clock()): TradeMessage {
    // Each message is later than the one before it, because the order of messages follows their times.
    const last = Math.max(0, ...record.sent.map(({ rumor }) => rumor.created_at))
    const rumor = createTradeRumor({
      secret: this.parts.keys.secret(record.tradeKeyName), recipient: record.peer, createdAt: Math.max(at, last + 1), type,
      ...(re ? { trade: record.id, re } : {}), body: JSON.parse(JSON.stringify(body)) as Record<string, unknown>,
    })
    const sent = { rumor, tries: 0, sentAt: 0, nextAt: 0 }
    record.sent.push(sent)
    return messageOf(sent)
  }

  private copyState(record: TradeRecord): CopyState {
    return {
      n: record.copySeq ?? 1,
      role: record.role, peer: record.peer, relays: record.relays, tradeKeyName: record.tradeKeyName, contractKeyName: record.contractKeyName,
      listing: record.listing, lockApproved: record.lockApproved, attempts: record.attempts, fallbacks: record.fallbacks,
      ...(record.terms ? { terms: record.terms } : {}),
      ...(record.deadlineLimit ? { deadlineLimit: record.deadlineLimit } : {}),
      ...(record.opened ? { opened: true } : {}),
      ...(this.offerRumorOf(record) ? { offer: this.offerRumorOf(record) } : {}),
    }
  }

  /** Save first, then the copy, then the message to the peer. A copy that no relay takes does not stop the trade. */
  private async flushCopies(record: TradeRecord) {
    if (!record.id || !this.hasOffer(record)) return
    // An offer that this seller never answered is not a trade to restore. A copy would bring it back after it was removed.
    if (neverAnswered(record)) {
      delete record.copyDirty
      return
    }
    const now = this.clock()
    if ((record.copyAt ?? 0) > now) return
    const trade = this.read(record)
    const keepUntil = trade ? (trade.agreement ?? record.terms ? trade.profile.deadline(trade.agreement ?? record.terms!) : trade.offer.expires) : now + 86_400
    record.copySeq ??= 1
    const state = this.copyState(record)
    const hash = stateHash({ ...state, n: 1 })
    const pending = record.sent.filter(({ rumor }) => !(record.copied ?? []).includes(rumor.id))
    if (!record.copyDirty && pending.length === 0 && record.copiedState === hash) return
    const secret = this.parts.keys.secret(COPY_KEY_NAME)
    const self = this.publicKey(COPY_KEY_NAME)
    const relays = [...new Set([...this.ownRelays(record), ...(record.copyRelays ?? []), ...(this.parts.relays ?? [])])]
    if (relays.length === 0) {
      record.fault = 'A copy was not sent: this device has no relay of its own'
      record.copyDirty = true
      record.copyAt = now + COPY_RETRY_SEC
      return
    }
    try {
      // Each own message is copied one time, alone. The state copy has no messages.
      for (const { rumor } of pending) {
        for (const wrap of wrapCopy({ payload: { v: 1, trade: record.id, rumor }, secret, self, keepUntil, now })) {
          await this.limit(this.parts.publish(wrap, relays), COPY_LIMIT_MS)
        }
      }
      if (record.copiedState !== hash) {
        for (const wrap of wrapCopy({ payload: { v: 1, trade: record.id, state }, secret, self, keepUntil, now })) {
          await this.limit(this.parts.publish(wrap, relays), COPY_LIMIT_MS)
        }
      }
      record.copied = [...(record.copied ?? []), ...pending.map((item) => item.rumor.id)]
      record.copiedState = hash
      record.copyRelays = relays
      delete record.copyDirty
      delete record.copyAt
    } catch (error) {
      record.copyDirty = true
      record.copyAt = now + COPY_RETRY_SEC
      record.fault = `A copy was not sent: ${text(error)}`
    }
  }

  private async flush(record: TradeRecord) {
    const copied = record.copied?.length ?? 0
    const copiedState = record.copiedState
    const copyDirty = record.copyDirty
    await this.flushCopies(record)
    const copiesChanged = (record.copied?.length ?? 0) !== copied || record.copiedState !== copiedState || record.copyDirty !== copyDirty
    const trade = this.read(record)
    if (!trade) {
      if (copiesChanged) await this.save(record, false)
      return
    }
    const now = this.clock()
    const agreement = trade.agreement ?? record.terms
    const { waiting, changed } = due(record, trade, now)
    for (const sent of waiting) {
      const wrap = wrapTradeRumor({
        rumor: sent.rumor, secret: this.parts.keys.secret(record.tradeKeyName), recipient: record.peer, now,
        keepUntil: agreement ? trade.profile.deadline(agreement) : trade.offer.expires,
      })
      try {
        await this.limit(this.parts.publish(wrap, record.relays))
        sentNow(sent, now)
      } catch (error) {
        // No relay took it. Try again soon, and do not count it.
        sent.nextAt = now + SOON
        record.fault = `A message was not sent: ${text(error)}`
      }
    }
    if (changed || copiesChanged) await this.save(record, false)
  }

  /** A service that never answers must not stop the trade. A late result is safe: the next look shows what happened. */
  private limit<T>(call: Promise<T>, ms = CALL_LIMIT_MS): Promise<T> {
    let timer: ReturnType<typeof setTimeout>
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('No answer in time')), ms) })
    return Promise.race([call, late]).finally(() => clearTimeout(timer))
  }

  /** The only way to change a trade (rule 2). */
  private async change<T>(id: string, task: (record: TradeRecord) => Promise<T>): Promise<T> {
    return this.parts.store.exclusive(`trade:${id}`, async () => {
      const record = await this.parts.store.trade(id)
      if (!record) throw new Error('This trade is not on this device')
      return task(record)
    })
  }

  /** A step that the user asked for: save the message, send it, then do what follows from it. */
  private act(id: string, task: (record: TradeRecord, trade: Trade, status: ContractStatus) => Promise<void>): Promise<void> {
    return this.change(id, async (record) => {
      const status = await this.look(record)
      const trade = this.read(record)
      if (!trade) throw new Error('This trade is not valid')
      await task(record, trade, status)
      record.lookAt = 0
      delete record.closed
      await this.save(record)
      await this.flush(record)
    })
  }

  // -------------------------------------------------------------------------
  // Steps of the user
  // -------------------------------------------------------------------------

  /** Keep the key of a listing, so that its offers can arrive. Publish the listing with `tradeKey` in its `bf` tag. */
  listingKey = (d: string) => this.parts.keys.publicKey(listingKeyName(d))
  async addListing(event: NostrEvent): Promise<void> {
    const listing = readV03Listing(event, 0)
    const d = event.tags.find((tag) => tag[0] === 'd')?.[1]
    if (!listing || !d || listing.tradeKey !== this.listingKey(d)) throw new Error('This listing does not have the v0.3 key of this wallet')
    await this.parts.store.saveListing({ d, address: `30402:${event.pubkey}:${d}`, tradeKeyName: listingKeyName(d), tradeKey: listing.tradeKey, event })
  }

  /** The party data for a new trade of this device. */
  private async party(tradeKeyName: string, contractKeyName: string): Promise<Party> {
    const { keys, wallet } = this.parts
    return { key: keys.publicKey(tradeKeyName), contract: { key: keys.publicKey(contractKeyName), payout: await wallet.address() } }
  }

  /** The user saw the terms (section 7 of the protocol) and sends an offer. */
  async offer(event: NostrEvent, terms: { price: number; contract: string; params: JsonObject; ext?: JsonObject; expires: number; relays: string[] }): Promise<string> {
    const now = this.clock()
    const listing = readV03Listing(event, now)
    if (!listing || !verifyEvent(event)) throw new Error('This listing is not available')
    const d = event.tags.find((tag) => tag[0] === 'd')?.[1] ?? ''
    const tradeKeyName = newTradeKeyName()
    const contractKeyName = newContractKeyName()
    const body: OfferBody = {
      listing: { id: event.id, address: `30402:${event.pubkey}:${d}` }, price: terms.price, contract: terms.contract, params: terms.params,
      buyer: await this.party(tradeKeyName, contractKeyName), ext: terms.ext ?? {}, expires: terms.expires, relays: terms.relays,
    }
    const parsed = parseOfferBody(body, this.parts.profiles, this.parts.extensions)
    if (!parsed.ok) throw new Error(parsed.error)
    if (terms.expires <= now) throw new Error('The offer expiry is in the past')
    if (terms.expires > listing.expiration) throw new Error('The offer cannot expire after the listing')
    const deadline = Number(terms.params.deadline)
    const buyerDeposit = Number(terms.params.buyerDeposit)
    await this.readyCoins(deadline, terms.price + buyerDeposit, false)
    const record: TradeRecord = {
      v: 1, id: '', role: 'buyer', peer: listing.tradeKey, relays: listing.relays, tradeKeyName, contractKeyName, listing: event,
      sent: [], received: [], lockApproved: true, attempts: [], fallbacks: {}, place: { kind: 'none' }, fees: {}, lookAt: 0, slowAt: 0,
    }
    record.id = this.write(record, 'offer', null, body as unknown as Record<string, unknown>).id
    record.offerRumor = record.sent[0]!.rumor
    await this.save(record)
    await this.flush(record)
    return record.id
  }

  /** The seller saw the terms and accepts. */
  accept(id: string): Promise<void> {
    return this.act(id, async (record, trade) => {
      if (record.role !== 'seller' || trade.state !== 'offered') throw new Error('This offer cannot be accepted now')
      const seller = await this.party(record.tradeKeyName, record.contractKeyName)
      const agreement = agreementFromOffer(id, trade.offer, seller)
      const error = trade.profile.termsError(agreement)
      if (error) throw new Error(error)
      if (this.clock() >= trade.profile.lastLockTime(agreement)) throw new Error('It is too late to lock this trade safely')
      await this.readyCoins(bondParams(agreement).deadline, lockAmounts(agreement).seller)
      record.lockApproved = true
      this.write(record, 'accept', id, { agreement })
    })
  }

  /** The accept came after the offer expired, and the buyer still agrees. */
  approveLock(id: string): Promise<void> {
    return this.act(id, async (record, trade) => {
      const blocker = lockBlocker(trade, this.clock())
      if (blocker) throw new Error(blocker)
      const agreement = trade.agreement
      if (!agreement) throw new Error('This offer cannot be locked now')
      await this.readyCoins(bondParams(agreement).deadline, lockAmounts(agreement)[record.role])
      record.lockApproved = true
    })
  }

  /** Decline or withdraw the offer, or one proposal. */
  reject(id: string, proposalId?: string, reason?: string): Promise<void> {
    return this.act(id, async (record, trade) => {
      if (proposalId ? !trade.proposals.some((item) => item.id === proposalId) : trade.state !== 'offered' && trade.state !== 'accepted') {
        throw new Error('There is nothing to reject')
      }
      this.write(record, 'reject', proposalId ?? id, reason ? { reason: reason.slice(0, 500) } : {})
    })
  }

  /** The buyer releases with a signature, so that the seller's app can complete it at once. */
  release(id: string): Promise<void> {
    return this.act(id, async (record, trade, status) => {
      const { contract, coin } = this.locked(record, trade, status)
      if (record.role !== 'buyer') throw new Error('Only the buyer releases')
      const allocation = trade.profile.release(contract.agreement)
      const { operator } = await this.live(contract.agreement)
      const signature = await signFor(buildSettleTx(contract, coin, allocation, operator), this.identity(record, contract), [0])
      this.write(record, 'propose', trade.baseId, { allocation, contract: signature })
    })
  }

  /** Ask for a refund, a split or a change of the terms. */
  propose(id: string, action: { allocation: Allocation } | { amend: Amend }, note?: string): Promise<void> {
    return this.act(id, async (record, trade, status) => {
      const { contract, coin } = this.locked(record, trade, status)
      const body: Record<string, unknown> = { ...action, ...(note ? { note: note.slice(0, 500) } : {}) }
      if ('amend' in action) {
        const next = applyAmend(contract.agreement, action.amend, trade.profile)
        if (!next.ok) throw new Error(next.error)
        const plan = buildAmend(contract, buildBondContract(next.value), coin, await this.live(contract.agreement))
        body.contract = { fallback: await signFallback(plan.fallback, this.identity(record, plan.next)) }
      } else {
        const error = trade.profile.allocationError(contract.agreement, action.allocation)
        if (error) throw new Error(error)
      }
      this.write(record, 'propose', trade.baseId, body)
    })
  }

  /** The user saw the proposal and agrees. */
  approve(id: string, proposalId: string): Promise<void> {
    return this.act(id, async (record, trade, status) => {
      const { contract, coin } = this.locked(record, trade, status)
      const proposal = trade.proposals.find((item) => item.id === proposalId)
      if (!proposal || proposal.from === record.role || proposal.rejected) throw new Error('This proposal is not open')
      if (proposal.approved) return
      const data = proposal.message.body.contract
      // A settlement that has the other signature needs only this one.
      if (proposal.action.kind === 'settle' && data) await this.complete(record, proposal, contract, coin, data)
      else await this.answer(record, proposal, contract, coin, data)
    })
  }

  /**
   * Send an extension message, such as `chat/1/text`. Its body must already be checked by the extension. It needs no
   * operator, and it works before and after the trade.
   */
  send(id: string, type: string, body: Record<string, unknown>): Promise<void> {
    return this.change(id, async (record) => {
      if (!extension(type)) throw new Error('This is not an extension message')
      this.write(record, type, id, body)
      delete record.closed
      await this.save(record)
      await this.flush(record)
    })
  }

  /** The user agrees in advance to a later deadline, up to this time. */
  allowDeadline(id: string, latest: number): Promise<void> {
    return this.act(id, async (record) => { record.deadlineLimit = latest })
  }

  /** The seller opened this offer. A full list then keeps it, up to the limit of opened offers. */
  async open(id: string): Promise<void> {
    let drop: string | undefined
    await this.change(id, async (record) => {
      if (record.role !== 'seller' || !neverAnswered(record)) throw new Error('This offer cannot be opened now')
      const held = (await this.parts.store.trades()).filter((item) => item.opened && neverAnswered(item))
      if (!record.opened && held.length >= MAX_HELD_OFFERS) {
        drop = held.sort((a, b) => (a.offeredAt ?? 0) - (b.offeredAt ?? 0))[0]?.id
      }
      record.opened = true
      await this.save(record)
    })
    // The other offer changes in its own lock, and is read again there. Two trade locks are never held together.
    if (!drop || drop === id) return
    await this.parts.store.exclusive(`trade:${drop}`, async () => {
      const oldest = await this.parts.store.trade(drop!)
      if (!oldest || !oldest.opened || !neverAnswered(oldest)) return
      await this.parts.store.saveTrade({ ...oldest, opened: false })
    })
  }

  // -------------------------------------------------------------------------
  // Receive
  // -------------------------------------------------------------------------

  /** Returns the trade id of a new or repeated valid message, or null. */
  async receive(wrap: NostrEvent): Promise<string | null> {
    const result = await this.receiveNow(wrap)
    if (typeof result === 'string') {
      if (await this.parts.store.flag('restoring')) await this.applyHeld(result)
      return result
    }
    // A relay gives each wrap one time. While restoring, a valid peer message waits until the copies make the trade.
    if (result && await this.parts.store.flag('restoring')) this.hold(result.trade, wrap)
    return null
  }

  private hold(trade: string, wrap: NostrEvent) {
    if (this.heldWraps.some((item) => item.wrap.id === wrap.id)) return
    if (this.heldWraps.length >= MAX_HELD_WRAPS) this.heldWraps.shift()
    this.heldWraps.push({ trade, wrap })
  }

  /** Apply held messages only for a trade that now has its offer. Other held messages stay, and are not opened again. */
  private async applyHeld(trade?: string) {
    const ready: { trade: string; wrap: NostrEvent }[] = []
    const kept: { trade: string; wrap: NostrEvent }[] = []
    for (const item of this.heldWraps) {
      if (trade && item.trade !== trade) { kept.push(item); continue }
      const record = await this.parts.store.trade(item.trade)
      if (record && this.hasOffer(record)) ready.push(item)
      else kept.push(item)
    }
    this.heldWraps.length = 0
    this.heldWraps.push(...kept)
    for (const item of ready) {
      const result = await this.receiveNow(item.wrap)
      if (result && typeof result !== 'string') this.hold(result.trade, item.wrap)
    }
  }

  private async receiveNow(wrap: NostrEvent): Promise<string | { trade: string } | null> {
    const key = wrap.tags.find((tag) => tag[0] === 'p')?.[1]
    if (!key) return null
    if (key === this.publicKey(COPY_KEY_NAME)) return (await this.parts.store.flag('restoring')) ? this.receiveCopy(wrap) : null
    const { store, keys } = this.parts
    const listing = (await store.listings()).find(({ tradeKey }) => tradeKey === key)
    const names = listing ? [listing.tradeKeyName] : (await store.trades()).filter(({ role }) => role === 'buyer').map(({ tradeKeyName }) => tradeKeyName)
    const name = names.find((item) => this.publicKey(item) === key)
    const rumor = name ? openTradeRumor(wrap, keys.secret(name), key) : null
    const message = rumor ? parseRumor(rumor) : null
    if (!name || !message || !rumor) return null
    const known = await store.trade(message.trade)
    if (!known) {
      if (listing && message.type === 'offer') {
        const id = await this.receiveOffer(listing, message, rumor)
        if (id) return id
        // The state copy carries the offer. An expired offer is not stored, and waits with the other peer messages.
        return (await store.flag('restoring')) && await this.expiredOfferFits(listing, message) ? { trade: message.trade } : null
      }
      // A later message of a trade that the copies have not made yet.
      return listing || (await store.flag('restoring')) ? { trade: message.trade } : null
    }
    if (known.tradeKeyName !== name || known.peer !== message.author) return null
    if (!this.hasOffer(known) && message.type !== 'offer') return (await store.flag('restoring')) ? { trade: message.trade } : null
    return this.change(known.id, async (record) => {
      if (!this.hasOffer(record) && message.type !== 'offer') return (await store.flag('restoring')) ? { trade: message.trade } : null
      if (record.received.some(({ id }) => id === message.id)) repeatAnswer(record, message, this.clock())
      else {
        const isExtension = extension(message.type)
        const count = record.received.filter(({ type }) => extension(type) === isExtension).length
        if (count >= (isExtension ? MAX_EXTENSION_MESSAGES : MAX_CORE_MESSAGES)) return null
        // The user must agree again if the seller answers after the offer expired.
        if (message.type === 'accept' && this.clock() >= this.offerOf(record).expires && !record.terms) record.lockApproved = false
        record.received.push(message)
        if (message.type === 'offer') record.offerRumor = rumor
      }
      record.lookAt = 0
      await this.save(record)
      return record.id
    })
  }

  /** True if this offer would be stored, except that it has already expired. */
  private async expiredOfferFits(listing: ListingRecord, message: TradeMessage): Promise<boolean> {
    const parsed = parseOfferBody(message.body, this.parts.profiles, this.parts.extensions)
    if (!parsed.ok) return false
    const { offer } = parsed.value
    const now = this.clock()
    if (offer.expires > now || offer.listing.address !== listing.address || offer.buyer.key !== message.author) return false
    const active = readV03Listing(listing.event as NostrEvent, now)
    return Boolean(active && offer.expires <= active.expiration)
  }

  private async receiveOffer(listing: ListingRecord, message: TradeMessage, rumor: Rumor): Promise<string | null> {
    const parsed = parseOfferBody(message.body, this.parts.profiles, this.parts.extensions)
    if (!parsed.ok) return null
    const { offer } = parsed.value
    const now = this.clock()
    if (offer.expires <= now || offer.listing.address !== listing.address || offer.buyer.key !== message.author) return null
    // Nobody can hold a listing longer than its own life, or make an offer for one that is over.
    const active = readV03Listing(listing.event as NostrEvent, now)
    if (!active || offer.expires > active.expiration) return null
    return this.parts.store.exclusive('offers', async () => {
      const all = await this.parts.store.trades()
      if (all.some(({ id }) => id === message.id)) return message.id
      // A stranger can send offers without a cost, so a full list must not keep a real buyer out. A real buyer's app
      // repeats its offer, so an offer that was replaced comes back. Finished ones go first, then the oldest.
      // An offer that the seller opened stays. A flood on one listing replaces only the offers of that listing.
      const waiting = all.filter((record) => neverAnswered(record) && !record.opened)
        .sort((a, b) => Number(Boolean(b.closed)) - Number(Boolean(a.closed)) || (a.offeredAt ?? 0) - (b.offeredAt ?? 0))
      const onListing = waiting.filter((record) => this.listingId(record) === listing.d)
      const victims = onListing.length >= MAX_OPEN_OFFERS_PER_LISTING ? onListing.slice(0, onListing.length + 1 - MAX_OPEN_OFFERS_PER_LISTING)
        : waiting.length >= MAX_OPEN_OFFERS ? waiting.slice(0, waiting.length + 1 - MAX_OPEN_OFFERS) : []
      for (const { id } of victims) await this.forget(id)
      await this.save({
        v: 1, id: message.id, role: 'seller', peer: message.author, relays: offer.relays, tradeKeyName: listing.tradeKeyName,
        contractKeyName: contractKeyNameForOffer(message.id), listing: listing.event, sent: [], received: [message], offerRumor: rumor, lockApproved: false,
        attempts: [], fallbacks: {}, place: { kind: 'none' }, fees: {}, lookAt: 0, slowAt: 0, offeredAt: now,
      })
      return message.id
    })
  }

  /** Remove an offer that this seller never answered. It holds no signature and no coin. */
  private forget(id: string): Promise<void> {
    return this.parts.store.exclusive(`trade:${id}`, async () => {
      // The user can answer it at this moment.
      const record = await this.parts.store.trade(id)
      if (!record || !neverAnswered(record)) return
      await this.parts.store.deleteTrade(id)
      this.listeners.forEach((listener) => listener(id))
    })
  }

  private async receiveCopy(wrap: NostrEvent): Promise<string | null> {
    const self = this.publicKey(COPY_KEY_NAME)
    const opened = openCopyWrap(wrap, this.parts.keys.secret(COPY_KEY_NAME), self)
    if (!opened) return null
    let copy = opened.payload
    if (opened.fragment) {
      const list = [...(this.copyParts.get(opened.fragment.id) ?? []).filter((item) => item.part !== opened.fragment!.part), opened.fragment]
      this.copyParts.set(opened.fragment.id, list)
      copy = joinCopyFragments(list) ?? undefined
      if (!copy) return null
      this.copyParts.delete(opened.fragment.id)
    }
    if (!copy) return null
    return this.applyCopy(copy)
  }

  /** A copy fills what this device does not know. It never starts a lock, and a restored record stays restored. */
  private async applyCopy(copy: OpenedCopy): Promise<string | null> {
    const { store } = this.parts
    if (!copy.state) {
      if (!copy.rumor) return null
      const known = await store.trade(copy.trade)
      if (!known) {
        const waiting = this.copyWait.get(copy.trade) ?? []
        if (!waiting.some((rumor) => rumor.id === copy.rumor!.id)) this.copyWait.set(copy.trade, [...waiting, copy.rumor])
        return null
      }
      copy = { ...copy, state: undefined }
    }
    const state = copy.state
    if (state) {
      const known = await store.trade(copy.trade)
      if (!known) {
        await store.exclusive(`trade:${copy.trade}`, async () => {
          if (await store.trade(copy.trade)) return
          await this.save({
            v: 1, id: copy.trade, role: state.role, peer: state.peer, relays: state.relays,
            tradeKeyName: state.tradeKeyName, contractKeyName: state.contractKeyName, listing: state.listing,
            sent: [], received: [], lockApproved: state.lockApproved, attempts: [], fallbacks: {}, place: { kind: 'none' },
            fees: {}, lookAt: 0, slowAt: 0, restored: true, copySeq: state.n,
            ...(state.deadlineLimit ? { deadlineLimit: state.deadlineLimit } : {}),
            ...(state.opened ? { opened: true } : {}),
          }, false)
        })
      }
    }
    const record = await store.trade(copy.trade)
    if (!record || !state && !copy.rumor) return null
    if (state && (record.tradeKeyName !== state.tradeKeyName || record.role !== state.role || record.peer !== state.peer)) return null
    if (state) await this.keepCopiedListing(state)
    if (copy.rumor && copy.rumor.pubkey !== this.publicKey(record.tradeKeyName)) return null
    const waiting = this.copyWait.get(copy.trade) ?? []
    this.copyWait.delete(copy.trade)
    return this.change(copy.trade, async (current) => {
      let changed = this.mergeCopy(current, copy)
      for (const rumor of waiting) changed = this.mergeCopy(current, { trade: copy.trade, rumor }) || changed
      // A copy that this device already has must not start the work again.
      if (!changed) return current.id
      current.lookAt = 0
      await this.save(current, false)
      return current.id
    })
  }

  /** A seller restore from copies also needs the listing, because its trade key is the listing key. */
  private async keepCopiedListing(state: CopyState) {
    if (state.role !== 'seller') return
    const event = state.listing as NostrEvent
    if (!event || !Array.isArray(event.tags)) return
    const d = event.tags.find((tag) => tag[0] === 'd')?.[1]
    if (!d || (await this.parts.store.listings()).some((listing) => listing.d === d)) return
    try {
      await this.addListing(event)
    } catch {
      // The copy is not a listing of this wallet.
    }
  }

  private mergeCopy(record: TradeRecord, copy: OpenedCopy) {
    let changed = false
    const mine = this.publicKey(record.tradeKeyName)
    if (copy.rumor && copy.rumor.pubkey === mine && !record.sent.some((sent) => sent.rumor.id === copy.rumor!.id)) {
      record.sent.push({ rumor: copy.rumor, tries: 0, sentAt: 0, nextAt: 0 })
      changed = true
    }
    const state = copy.state
    if (!state) return changed
    if (state.offer && !this.hasOffer(record)) {
      const offer = parseRumor(state.offer)
      if (offer && offer.id === record.id) {
        record.offerRumor = state.offer
        if (state.offer.pubkey === mine) record.sent.push({ rumor: state.offer, tries: 0, sentAt: 0, nextAt: 0 })
        else record.received.push(offer)
        changed = true
      }
    }
    if (!record.terms && state.terms) { record.terms = state.terms; changed = true }
    // Choices come from the newest state only. An older copy must not undo a later choice.
    if (state.n >= (record.copySeq ?? 0)) {
      if (record.lockApproved !== state.lockApproved) { record.lockApproved = state.lockApproved; changed = true }
      if (record.deadlineLimit !== state.deadlineLimit) {
        if (state.deadlineLimit) record.deadlineLimit = state.deadlineLimit
        else delete record.deadlineLimit
        changed = true
      }
      if (Boolean(record.opened) !== Boolean(state.opened)) {
        if (state.opened) record.opened = true
        else delete record.opened
        changed = true
      }
      if (record.copySeq !== state.n) { record.copySeq = state.n; changed = true }
    }
    for (const attempt of state.attempts) {
      const known = record.attempts.find(({ n }) => n === attempt.n)
      if (!known) { record.attempts.push({ ...attempt }); changed = true }
      else {
        if (!known.txid && attempt.txid) { known.txid = attempt.txid; changed = true }
        if (!known.signedAt && attempt.signedAt) { known.signedAt = attempt.signedAt; changed = true }
        if (!known.signSeenAt && attempt.signSeenAt) { known.signSeenAt = attempt.signSeenAt; changed = true }
        if (!known.theirs && attempt.theirs) { known.theirs = attempt.theirs; changed = true }
        if (known.coins.length === 0 && attempt.coins.length > 0) { known.coins = attempt.coins; changed = true }
      }
    }
    if (changed) record.attempts.sort((a, b) => a.n - b.n)
    for (const [txid, fallback] of Object.entries(state.fallbacks)) {
      if (record.fallbacks[txid]) continue
      record.fallbacks[txid] = fallback
      changed = true
    }
    return changed
  }

  // -------------------------------------------------------------------------
  // The automatic part. It never answers a question that needs the user.
  // -------------------------------------------------------------------------

  /** Call this often, for example each 5 seconds while the app is open. Each trade decides when it needs work. */
  async tick(): Promise<void> {
    await this.refreshCoins().catch(() => {})
    if (await this.parts.store.flag('restoring')) await this.applyHeld()
    let fault: unknown
    for (const record of await this.parts.store.trades()) {
      if (!this.hasOffer(record)) continue
      const { id, closed, lookAt, sent } = record
      const now = this.clock()
      try {
        if (neverAnswered(record) && this.offerOf(record).expires <= now) {
          await this.forget(id)
          continue
        }
        if (closed) continue
        if (lookAt <= now) await this.work(id)
        else if ((record.copyDirty && (record.copyAt ?? 0) <= now) || sent.some(({ nextAt }) => nextAt <= now)) await this.change(id, (item) => this.flush(item))
      } catch (error) {
        // For example, the storage is full. The other trades must continue.
        fault ??= error
      }
    }
    if (fault) throw fault
  }

  async work(id: string): Promise<void> {
    await this.change(id, async (record) => {
      if (record.closed) return
      delete record.fault
      try {
        await this.step(record)
      } catch (error) {
        record.fault = text(error)
        record.lookAt = this.clock() + SOON
      }
      await this.save(record)
      await this.flush(record)
    })
  }

  private identity = (record: TradeRecord, contract: BondContract) => contractIdentity(this.parts.keys.secretHex(record.contractKeyName), contract)
  private service = (agreement: Agreement) => this.parts.service(bondParams(agreement).operator)
  /** The time comes from this device, and the rest from the operator. */
  private live = async (agreement: Agreement): Promise<Live> => ({ ...(await this.limit(this.service(agreement).live())), now: this.clock() })

  /** Save both signatures of both traders. After this, one device alone can pay the fallback. */
  private async keepFallback(record: TradeRecord, plan: FallbackPlan, theirs: VerifiedFallback): Promise<FallbackSignature> {
    const mine = await signFallback(plan, this.identity(record, plan.contract))
    const offchain = combineSignatures(plan.offchain, [theirs.signature.offchain, mine.offchain])
    const { deadline, exitDelay } = bondParams(plan.contract.agreement)
    record.fallbacks[plan.coin.txid] = {
      offchain: { tx: offchain.arkTxPsbt, checkpoints: offchain.checkpointPsbts },
      onchain: finalizeOnchainFallback(plan, [mine, theirs.signature]).hex, deadline, exitDelay,
    }
    return mine
  }

  /** Ask the operator where the funds are. An operator that does not answer throws, and never looks like "not locked". */
  private async look(record: TradeRecord): Promise<ContractStatus> {
    const status = await this.follow(record)
    return status.kind === 'none' && record.restored && (await this.findLock(record)) ? this.follow(record) : status
  }

  /**
   * Look for the funds by the contract itself, because the messages and the lock of this device can be newer than its
   * backup. Returns true if it found a lock that the record did not have.
   */
  private async findLock(record: TradeRecord): Promise<boolean> {
    const offer = this.offerOf(record)
    const profile = this.parts.profiles.get(offer.contract)
    if (!profile) return false
    const sellerTradeKey = record.role === 'seller' ? this.publicKey(record.tradeKeyName) : record.peer
    const known = record.terms ? [record.terms] : this.messages(record).flatMap((message) => {
      if (message.type !== 'accept' || message.re !== record.id || message.author !== sellerTradeKey) return []
      const accept = parseAccept({ body: message.body, offerId: record.id, offer, profile, sellerTradeKey })
      return accept.ok ? [accept.value] : []
    })
    // The seller's own accept can be missing too. Its content follows from the offer and the keys of this device.
    const lostAccept = known.length === 0 && record.role === 'seller'
    if (lostAccept) known.push(agreementFromOffer(record.id, offer, await this.party(record.tradeKeyName, record.contractKeyName)))
    for (const agreement of known) {
      if (profile.termsError(agreement)) continue
      const contract = buildBondContract(agreement)
      const found = await this.limit(this.service(agreement).lockTxids(contract))
      const chosen = await this.pickLock(record, contract, found)
      if (!chosen) continue
      record.terms = agreement
      if (lostAccept) {
        // The time of the offer makes this the first accept on both devices, so that both name it in their proposals.
        this.write(record, 'accept', record.id, { agreement }, this.messages(record).find(({ id }) => id === record.id)!.createdAt)
      }
      const attempt = record.attempts.find(({ txid }) => txid === chosen)
      if (attempt) {
        attempt.signedAt ??= this.clock()
        delete attempt.dead
      } else record.attempts.push({ n: (record.attempts.at(-1)?.n ?? 0) + 1, coins: [], txid: chosen, signedAt: this.clock() })
      return true
    }
    return false
  }

  /**
   * One lock, or none. A copy names the transaction. Without a copy, the transaction must spend coins of both traders.
   * If more than one still qualifies, follow none.
   */
  private async pickLock(record: TradeRecord, contract: BondContract, found: string[]): Promise<string | null> {
    if (found.length === 0) return null
    const known = record.attempts.map(({ txid }) => txid).filter((txid): txid is string => Boolean(txid && found.includes(txid)))
    if (known.length === 1) return known[0]!
    if (known.length > 1) {
      record.fault = 'More than one lock of this trade is on the operator. This device follows none'
      return null
    }
    // One output is the lock. The decoy rule applies only when more than one qualifies.
    if (found.length === 1) return found[0]!
    const both: string[] = []
    for (const txid of found) {
      if (await this.limit(this.service(contract.agreement).spendsBothTraders(contract, txid))) both.push(txid)
    }
    if (both.length === 1) return both[0]!
    record.fault = both.length > 1
      ? 'More than one lock of this trade is on the operator. This device follows none'
      : 'The lock of this trade is not clear. This device follows none'
    return null
  }

  /** Follow the locks that this record knows. */
  private async follow(record: TradeRecord): Promise<ContractStatus> {
    if (!record.terms) return { kind: 'none' }
    const amendments = (current: BondContract): BondContract[] =>
      this.read(record, { kind: 'locked', agreementHash: current.hash, txid: '' })?.proposals
        .flatMap(({ action }) => (action.kind === 'amend' ? [buildBondContract(action.next)] : [])) ?? []
    // The newest first. Only one of them can be there, because they share coins or an older one is dead.
    for (const { txid, signedAt, dead } of [...record.attempts].reverse()) {
      if (!txid || !signedAt || dead) continue
      const status = await this.limit(this.service(record.terms).status(buildBondContract(record.terms), txid, amendments))
      if (status.kind === 'none') continue
      const agreementHash = status.contract.hash
      if (status.kind === 'spent') {
        const { result, txid: by } = status
        record.place = result.kind === 'settled' ? { kind: 'settled', agreementHash, txid: by, allocation: result.allocation } : { kind: result.kind, agreementHash, txid: by }
      } else record.place = { kind: status.kind, agreementHash, txid: status.kind === 'swept' ? record.place.kind === 'none' ? txid : record.place.txid : status.coin.txid }
      return status
    }
    return { kind: 'none' }
  }

  private locked(record: TradeRecord, trade: Trade, status: ContractStatus): { contract: BondContract; coin: LiveOutpoint } {
    if (status.kind !== 'locked' || trade.state !== 'locked' || trade.unknownTerms || trade.hash !== status.contract.hash || record.place.kind !== 'locked') {
      throw new Error('The funds of this trade are not available now')
    }
    return status
  }

  private async step(record: TradeRecord): Promise<void> {
    const now = this.clock()
    const status = await this.look(record)
    const trade = this.read(record)
    if (!trade) throw new Error('This trade is not valid')
    record.lookAt = now + SOON

    if (trade.state === 'offered') return
    if (trade.state === 'ended') {
      // A signed lock stays possible until one of its coins is spent.
      if (!(await this.withdrawAll(record)) || !finalWords(record)) return
      // After a restore, a message that explains where the funds are can still arrive. Relays keep it until the deadline.
      if (record.restored && now <= trade.profile.deadline(agreementFromOffer(record.id, trade.offer, trade.offer.buyer))) record.lookAt = now + QUIET
      else record.closed = true
      return
    }
    if (trade.state === 'accepted') return this.lock(record, trade)

    // One of the attempts holds the funds, so the others cannot complete.
    if (status.kind === 'locked') {
      // A payout that both traders signed goes first, also after the deadline. The fallback pays neither of them.
      if (await this.completeOne(record, trade, status)) return
      if (now > bondParams(status.contract.agreement).deadline) await this.expire(record, status)
    }
    const saved = await this.protect(record, status, now)
    const busy = trade.proposals.some(({ rejected }) => !rejected) || (record.slowFor !== undefined && record.slowAt === now + SOON)
    if (record.lookAt) record.lookAt = now + (busy ? SOON : QUIET)
    // An unknown payment stays open: a message that explains it can still arrive.
    if ((trade.state === 'settled' || trade.state === 'expired') && saved && finalWords(record)) record.closed = true
  }

  /** Complete at most one proposal that needs no new question. */
  private async completeOne(record: TradeRecord, trade: Trade, status: ContractStatus): Promise<boolean> {
    if (trade.unknownTerms) return false
    const { contract, coin } = this.locked(record, trade, status)
    const limits = { now: this.clock(), fundsExpireAt: coin.expiresAt }
    for (const proposal of trade.proposals) {
      if (!maySignWithoutAsking({ trade, proposal, role: record.role, live: limits, ...(record.deadlineLimit ? { deadlineLimit: record.deadlineLimit } : {}) })) continue
      const answers = proposal.from === record.role
        ? record.received.filter((m) => m.type === 'approve' && m.re === proposal.id).map((m) => m.body.contract)
        : [proposal.message.body.contract]
      for (const data of answers) {
        try {
          // The other person asks for a change that this user allowed before. Answer it, and let that person complete it.
          if (proposal.from !== record.role && (proposal.action.kind === 'amend' || !data)) {
            if (proposal.approved) continue
            await this.answer(record, proposal, contract, coin, data)
          } else await this.complete(record, proposal, contract, coin, data)
          record.lookAt = 0
          return true
        } catch (error) {
          // One bad signature must not stop a different proposal.
          record.fault = text(error)
        }
      }
    }
    return false
  }

  private async answer(record: TradeRecord, proposal: Proposal, contract: BondContract, coin: LiveOutpoint, data: unknown) {
    const live = await this.live(contract.agreement)
    if (proposal.action.kind === 'settle') {
      const tx = buildSettleTx(contract, coin, proposal.action.allocation, live.operator)
      this.write(record, 'approve', proposal.id, { contract: await signFor(tx, this.identity(record, contract), [0]) })
      return
    }
    const plan = buildAmend(contract, buildBondContract(proposal.action.next), coin, live)
    const theirs = assertPeerFallback(plan.fallback, (data as { fallback?: unknown } | undefined)?.fallback, peerOf(record.role))
    const mine = await this.keepFallback(record, plan.fallback, theirs)
    this.write(record, 'approve', proposal.id, { contract: { ...(await signAmend(plan, this.identity(record, contract), theirs)), fallback: mine } })
  }

  /** Check the other signature, add this one, save, and submit. */
  private async complete(record: TradeRecord, proposal: Proposal, contract: BondContract, coin: LiveOutpoint, data: unknown) {
    const live = await this.live(contract.agreement)
    const signers = new Map([[0, [contract.signers[peerOf(record.role)]]]])
    const identity = this.identity(record, contract)
    let signed: SignedOffchainTx
    if (proposal.action.kind === 'settle') {
      const tx = buildSettleTx(contract, coin, proposal.action.allocation, live.operator)
      signed = combineSignatures(tx, [assertPeerSignature({ expected: tx, received: data, signers }), await signFor(tx, identity, [0])])
    } else {
      const plan = buildAmend(contract, buildBondContract(proposal.action.next), coin, live)
      const theirs = assertPeerFallback(plan.fallback, (data as { fallback?: unknown } | undefined)?.fallback, peerOf(record.role))
      const checked = assertPeerSignature({ expected: plan.tx, received: data, signers })
      await this.keepFallback(record, plan.fallback, theirs)
      signed = combineSignatures(plan.tx, [checked, await signAmend(plan, identity, theirs)])
    }
    await this.save(record)
    await this.flushCopies(record)
    await this.limit(this.service(contract.agreement).submit(signed))
  }

  /** After the deadline, either trader pays the fallback with the saved signatures. */
  private async expire(record: TradeRecord, status: Extract<ContractStatus, { kind: 'locked' }>) {
    const saved = record.fallbacks[status.coin.txid]
    if (!saved) throw new Error('This device does not have the signatures for the deadline. The other device can finish the trade')
    const { operator } = await this.live(status.contract.agreement)
    const plan = buildFallback(status.contract, status.coin, operator)
    const { tx, checkpoints } = saved.offchain
    await this.flushCopies(record)
    await this.limit(this.service(status.contract.agreement).submit(signedOffchainFromPsbts({ unsigned: plan.offchain, arkTxPsbt: tx, checkpointPsbts: checkpoints })))
    record.lookAt = 0
  }

  // -------------------------------------------------------------------------
  // Lock
  // -------------------------------------------------------------------------

  private async lock(record: TradeRecord, trade: Trade): Promise<void> {
    const now = this.clock()
    if (lockBlocker(trade, now) || !trade.agreement || !trade.baseId) return
    if (!record.lockApproved || record.restored) return
    // From here on, a second accept cannot change what this device signs.
    record.terms ??= trade.agreement
    if (agreementHash(record.terms) !== trade.hash) return
    const base = trade.baseId
    const { role } = record
    const theirLocks = trade.locks.filter(({ author }) => author === record.peer)
    const theirStep = (step: string, n: number) => theirLocks.find((m) => lockData(m).step === step && lockData(m).attempt === n)

    let attempt = record.attempts.at(-1)
    if (attempt && !attempt.dead && (await this.mustStop(record, attempt, theirStep, now))) {
      if (!(await this.withdraw(record, attempt))) return
    }
    if (!attempt || attempt.dead) {
      // After a signed attempt, the seller waits until the buyer is there again.
      const n = (attempt?.n ?? 0) + 1
      if (n > MAX_ATTEMPTS) throw new Error('The lock failed too many times. Start a new trade')
      if (attempt?.signedAt && role === 'seller' && !theirStep('coins', n)) return
      attempt = await this.startAttempt(record, record.terms, n, base)
    }

    const share = this.shareOf(theirStep('coins', attempt.n), attempt)
    if (!share) return
    const plan = await this.lockPlan(record, record.terms, attempt, share)
    attempt.txid = plan.coin.txid
    const mine = this.myLock(record, 'fallback', attempt.n)
    if (!mine) {
      this.write(record, 'lock', base, { contract: { step: 'fallback', attempt: attempt.n, ...(await signFallback(plan.fallback, this.identity(record, plan.contract))) } })
      return
    }
    const received = theirStep('fallback', attempt.n)
    if (!received) return
    const theirs = assertPeerFallback(plan.fallback, received.body.contract, peerOf(role))
    if (!record.fallbacks[plan.coin.txid]) await this.keepFallback(record, plan.fallback, theirs)

    if (role === 'seller') {
      if (attempt.signedAt) return
      const signature = await signSellerLock(plan, this.parts.wallet.identity, theirs)
      attempt.signedAt = now
      this.write(record, 'lock', base, { contract: { step: 'sign', attempt: attempt.n, ...signature } })
      return
    }
    const signed = theirStep('sign', attempt.n)
    if (!signed) return
    attempt.signSeenAt ??= now
    const complete = await completeBuyerLock({
      plan, wallet: this.parts.wallet.identity, sellerFallback: theirs, sellerSignature: signed.body.contract, sellerSignedAt: Math.min(signed.createdAt, attempt.signSeenAt), now,
    })
    attempt.signedAt ??= now
    await this.save(record)
    await this.flushCopies(record)
    await this.limit(this.service(record.terms).submit(complete))
    record.lookAt = 0
  }

  private myLock = (record: TradeRecord, step: string, n: number) =>
    record.sent.map(messageOf).find((m) => lockData(m).step === step && lockData(m).attempt === n)

  /** Is this attempt over? Then this device takes a coin back before it starts the next one. */
  private async mustStop(record: TradeRecord, attempt: Attempt, theirStep: (step: string, n: number) => TradeMessage | undefined, now: number): Promise<boolean> {
    // The other app gave up this attempt.
    if (theirStep('coins', attempt.n + 1)) return true
    if (record.role === 'seller' && attempt.signedAt) return mustWithdrawLock(attempt.signedAt, now)
    if (record.role === 'buyer') {
      const signed = theirStep('sign', attempt.n)
      if (signed) attempt.signSeenAt ??= now
      if (signed && mustWithdrawLock(Math.min(signed.createdAt, attempt.signSeenAt!), now)) return true
    }
    if (attempt.signedAt) return false
    // A coin of this device was spent before it signed.
    for (const coin of attempt.coins) if (await this.limit(this.service(record.terms!).spender(coin))) return true
    return false
  }

  /** Renew coins that would expire before the fallback is safe, or refuse before any lock. */
  private async readyCoins(deadline: number, amount: number, requireFunds = true): Promise<void> {
    const until = deadline + EXPIRY_MARGIN_SEC
    const operator = OPERATOR_PINS[this.parts.network][0]!.operator
    // An offer can be made before the coins are in the wallet. Lock still requires them.
    if (!requireFunds) {
      const held = await this.parts.wallet.coins(0).catch(() => [])
      if (held.reduce((sum, coin) => sum + coin.value, 0) < amount) return
    }
    const chosen = async () => {
      const coins = selectCoveringCoins(await this.parts.wallet.coins(until), amount, DUST_SATS)
      const live = await this.limit(this.parts.service(operator).liveCoins(coins))
      return offerDeadlineError(deadline, earliestExpiry(live))
    }
    const refusePick = async (error: unknown) => {
      const all = await this.parts.wallet.coins(0).catch(() => [])
      const total = all.reduce((sum, coin) => sum + coin.value, 0)
      if (total >= amount) throw new Error(OFFER_COINS_EXPIRE_TOO_SOON)
      throw error
    }
    let error: string | null
    try {
      error = await chosen()
    } catch (caught) {
      if (!this.parts.wallet.renew) await refusePick(caught)
      await this.parts.wallet.renew!(until)
      try {
        error = await chosen()
      } catch (again) {
        await refusePick(again)
        return
      }
    }
    if (error && this.parts.wallet.renew) {
      await this.parts.wallet.renew(until)
      try {
        error = await chosen()
      } catch (again) {
        await refusePick(again)
        return
      }
    }
    if (error) throw new Error(error)
  }

  private async assertCoinsOutlive(deadline: number, coins: FundingCoin[]): Promise<void> {
    const operator = OPERATOR_PINS[this.parts.network][0]!.operator
    const error = offerDeadlineError(deadline, earliestExpiry(await this.limit(this.parts.service(operator).liveCoins(coins))))
    if (error) throw new Error(error)
  }

  private async startAttempt(record: TradeRecord, terms: Agreement, n: number, base: string): Promise<Attempt> {
    const { store, wallet } = this.parts
    // One name for all trades, so that two trades never choose the same coin.
    return store.exclusive('coins', async () => {
      if (await store.flag('refresh')) throw new Error('The coins of this wallet must move first, because this wallet comes from a backup')
      // This record is newer than the one in the store.
      const taken = reservedCoins([...(await store.trades()).filter(({ id }) => id !== record.id), record])
      await this.readyCoins(bondParams(terms).deadline, lockAmounts(terms)[record.role])
      const until = bondParams(terms).deadline + EXPIRY_MARGIN_SEC
      const pick = async () => {
        const free = (await this.limit(wallet.coins(until), 4 * CALL_LIMIT_MS)).filter((coin) => !taken.has(coinKey(coin)))
        return selectCoveringCoins(free, lockAmounts(terms)[record.role], DUST_SATS)
      }
      let coins = await pick()
      try {
        await this.assertCoinsOutlive(bondParams(terms).deadline, coins)
      } catch (error) {
        if (!wallet.renew) throw error
        await wallet.renew(until)
        coins = await pick()
        await this.assertCoinsOutlive(bondParams(terms).deadline, coins)
      }
      if (coins.length > MAX_COINS) throw new Error('This wallet has too many small coins. Combine them first')
      const attempt: Attempt = { n, coins: coins.map(serializeFundingCoin) }
      record.attempts.push(attempt)
      this.write(record, 'lock', base, { contract: { step: 'coins', attempt: n, coins: attempt.coins, change: await wallet.address() } })
      await this.save(record)
      return attempt
    })
  }

  /** The coins of the other person. The first valid list counts, and stays fixed. */
  private shareOf(first: TradeMessage | undefined, attempt: Attempt): LockShare<FundingCoin> | null {
    if (!first) return null
    const { coins, change } = lockData(first)
    if (attempt.theirs && attempt.theirs !== first.id) throw new Error('The other device changed its coins')
    if (!Array.isArray(coins) || coins.length === 0 || coins.length > MAX_COINS || typeof change !== 'string') throw new Error('The coins of the other device are not valid')
    const share = { coins: (coins as SerializedFundingCoin[]).map(deserializeFundingCoin), change }
    attempt.theirs = first.id
    return share
  }

  /** Every fact about a coin comes from this device's own question to the operator. */
  private async lockPlan(record: TradeRecord, terms: Agreement, attempt: Attempt, theirs: LockShare<FundingCoin>): Promise<LockPlan> {
    const service = this.service(terms)
    const own = lockData(this.myLock(record, 'coins', attempt.n)!).change as string
    const [mine, other] = await Promise.all([attempt.coins.map(deserializeFundingCoin), theirs.coins].map((coins) => this.limit(service.liveCoins(coins))))
    const deadline = bondParams(terms).deadline
    const expiry = offerDeadlineError(deadline, earliestExpiry([...(mine ?? []), ...(other ?? [])]))
    if (expiry) throw new Error(expiry)
    const shares = { [record.role]: { coins: mine!, change: own }, [peerOf(record.role)]: { coins: other!, change: theirs.change } } as Record<Role, LockShare>
    return buildLock(buildBondContract(terms), shares, await this.live(terms))
  }

  /** Make a signed attempt impossible: spend one of its coins to this wallet. Returns true when that is certain. */
  private async withdraw(record: TradeRecord, attempt: Attempt): Promise<boolean> {
    if (!attempt.signedAt) return (attempt.dead = true)
    const terms = record.terms!
    const service = this.service(terms)
    let free: SerializedFundingCoin | undefined
    for (const coin of attempt.coins) {
      const by = await this.limit(service.spender(coin))
      if (!by) free ??= coin
      // The lock itself can be on its way. Then the coins are not free, and the next look shows it.
      else if (by !== attempt.txid && by !== 'unknown') return (attempt.dead = true)
    }
    if (!free) return false
    const tx = buildSelfSpend([deserializeFundingCoin(free)], await this.parts.wallet.address(), (await this.live(terms)).operator, bondParams(terms).network)
    await this.limit(service.submit(combineSignatures(tx, [await signFor(tx, this.parts.wallet.identity, [0])])))
    // The next look confirms it with the operator.
    return false
  }

  private async withdrawAll(record: TradeRecord): Promise<boolean> {
    let done = true
    for (const attempt of record.attempts) if (!attempt.dead && !(await this.withdraw(record, attempt))) done = false
    return done
  }

  // -------------------------------------------------------------------------
  // Exit copy, watcher and defense
  // -------------------------------------------------------------------------

  /** The plan to leave Arkade without the operator, or null while this device has no copy of the newest output. */
  exitPlan(record: TradeRecord): ExitPlan | null {
    if (!record.exit) return null
    const fallback = record.place.kind === 'locked' || record.place.kind === 'published' ? record.fallbacks[record.exit.tip.txid] : undefined
    return { ...planFromCopy(record.exit), ...(fallback ? { fallback: { hex: fallback.onchain, deadline: fallback.deadline, exitDelay: fallback.exitDelay } } : {}) }
  }

  /** Save the exit copy of the newest output, tell the watcher, and look on Bitcoin. A fault here never stops the trade. */
  private async protect(record: TradeRecord, status: ContractStatus, now: number): Promise<boolean> {
    const { exit, watch } = this.parts
    if (status.kind !== 'locked' && status.kind !== 'spent') return false
    const txid = status.kind === 'locked' ? status.coin.txid : status.txid
    const copied = !exit || record.exit?.tip.txid === txid
    const watched = !watch || record.watched === txid
    if (copied && watched && !exit?.fees) return true
    if (record.slowFor === txid && record.slowAt > now) return false
    record.slowFor = txid
    record.slowAt = now + (copied && watched ? DEFENSE : SLOW)
    try {
      if (exit && !copied) record.exit = await this.limit(saveExit(exit.indexer, { txid, vout: 0 }, exit.bitcoin), 4 * CALL_LIMIT_MS)
      if (watch && !watched) {
        // For a settlement, this is the contract output that it spent.
        await this.limit(watch({ txid, vout: 0 }, status.contract))
        record.watched = txid
      }
      const step = await this.defend(record)
      if (step && step.kind !== 'quiet') {
        record.slowAt = now + SOON
        record.fault = `An older transaction of this trade is on Bitcoin (${step.kind})`
        return false
      }
      // With a fee wallet, this device defends the trade itself, until nothing can come back.
      return !exit?.fees || exitIsOver(record.exit!, exit.bitcoin)
    } catch (error) {
      record.fault = `The safety copy is not complete: ${text(error)}`
      record.slowAt = now + SLOW
      return false
    }
  }

  private async defend(record: TradeRecord): Promise<ExitStep | null> {
    const { exit } = this.parts
    const plan = this.exitPlan(record)
    if (!exit?.fees || !plan) return null
    const paid = {
      load: async () => ({ ...record.fees }),
      save: async (fees: Record<string, number>) => {
        record.fees = fees
        await this.save(record)
      },
    }
    return defendExit(plan, exit.bitcoin, { bumpAnchor: (hex, rate) => exit.fees!.bumpAnchor(hex, rate), paid })
  }

  // -------------------------------------------------------------------------
  // Restore
  // -------------------------------------------------------------------------

  /**
   * Add the trades of a backup. A trade that is already here stays as it is.
   * The backup can be older than the last signature, so a lock that this device does not know can still be possible. All
   * wallet coins then move to the wallet itself one time, and restored trades never start a lock.
   */
  async restore(records: TradeRecord[] = [], listings: ListingRecord[] = []): Promise<void> {
    const { store } = this.parts
    // The coins move, and copies are read, before the first restored record exists.
    await store.setFlag('refresh', true)
    await store.setFlag('restoring', true)
    for (const listing of listings) await store.saveListing(listing)
    for (const record of records) {
      await store.exclusive(`trade:${record.id}`, async () => {
        if (await store.trade(record.id)) return
        delete record.closed
        await this.save({ ...record, restored: true, lookAt: 0, slowAt: 0 })
      })
    }
  }

  /** True while copies are read. `runDesk` then asks the relays without a start time. */
  restoring(): Promise<boolean> {
    return this.parts.store.flag('restoring')
  }

  /** Copies are read only until the restore has them. After this, a normal device ignores its own copies. */
  async endRestore(): Promise<void> {
    this.heldWraps.length = 0
    await this.parts.store.setFlag('restoring', false)
  }

  private async refreshCoins(): Promise<void> {
    const { store, wallet } = this.parts
    if (!(await store.flag('refresh'))) return
    await store.exclusive('coins', async () => {
      const coins = await this.limit(wallet.coins(0))
      const service = this.parts.service(OPERATOR_PINS[this.parts.network][0]!.operator)
      for (let start = 0; start < coins.length; start += MAX_COINS) {
        const some = coins.slice(start, start + MAX_COINS)
        const { operator } = await this.limit(service.live())
        const tx = buildSelfSpend(some, await wallet.address(), operator, this.parts.network)
        await this.limit(service.submit(combineSignatures(tx, [await signFor(tx, wallet.identity, some.map((_, i) => i))])))
      }
      await store.setFlag('refresh', false)
    })
  }
}
