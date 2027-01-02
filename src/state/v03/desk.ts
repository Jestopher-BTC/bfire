/**
 * Runs the v0.3 trades of one user: stores them, sends messages, and does every step that needs no question.
 *
 * Two rules protect the funds:
 * 1. Save first. A signature leaves this device only after the record with it is on disk.
 * 2. One task for one trade at a time, in all tabs. Each task reads the record again from the store.
 */
import { Transaction, type Identity, type OnchainProvider, type RestIndexerProvider } from '@arkade-os/sdk'
import { verifyEvent, type Event as NostrEvent } from 'nostr-tools/pure'
import { selectCoveringCoins, type FundingCoin } from '../../ark/funding'
import { deserializeFundingCoin, serializeFundingCoin, type SerializedFundingCoin } from '../../ark/liveEscrow'
import { signedOffchainFromPsbts, type SignedOffchainTx } from '../../ark/offchain'
import { bytesToHex } from '../../lib/bytes'
import { buildBondContract, contractIdentity, type BondContract } from '../../ark/bondEscrow1/contract'
import { DEFENSE_FEE_SHARE, FALLBACK_FEE_SHARE, FeeTooLow, exitIsOver, exitToFallback, planFromCopy, publishExit, saveExit, type Bitcoin, type ExitPlan, type ExitStep } from '../../ark/bondEscrow1/exit'
import {
  PAYOUT_FEE_SHARE, assertPeerPayout, buildPayoutTx, finalizePayout, lastSafeTime, payoutIsOpen, signPayout, signedOtherAllocation,
} from '../../ark/bondEscrow1/payout'
import { classifySpend } from '../../ark/bondEscrow1/status'
import { FEE_DAY, FEE_RETRY, defendWithRaise, defenseMaxFee, raiseStep } from '../../ark/bondEscrow1/feeRaise'
import type { BondService, ContractStatus } from '../../ark/bondEscrow1/service'
import { OPERATOR_PINS } from '../../ark/bondEscrow1/pins'
import { earliestExpiry, offerDeadlineError } from '../../ark/bondEscrow1/coinLifetime'
import { DUST_SATS, EXPIRY_MARGIN_SEC, bondParams, lockedTotal, type BondNetwork } from '../../ark/bondEscrow1/terms'
import {
  assertPeerFallback, assertPeerSignature, buildAmend, buildFallback, buildLock, buildSelfSpend, buildSettleTx, buildTopUpWithdraw,
  combineSignatures, completeBuyerLock, completeBuyerTopUp, finalizeOnchainFallback, lockAmounts, mustWithdrawLock, signAmend,
  signFallback, signFor, signSellerLock, signSellerTopUp, TOP_UP_WINDOW_SEC,
  type AmendPlan, type FallbackPlan, type FallbackSignature, type Live, type LiveOutpoint, type LockPlan, type LockShare, type VerifiedFallback,
} from '../../ark/bondEscrow1/transactions'
import { advertisesTopUp, bothSupportTopUp, TOP_UP_CAP, TOP_UP_UPDATE_REQUIRED } from '../../protocol/v03/caps'
import { agreementFromOffer, agreementHash, applyAmend, parseAccept, parseOfferBody } from '../../protocol/v03/agreement'
import { isObject, type JsonObject } from '../../protocol/v03/canonical'
import { lockBlocker, maySignWithoutAsking } from '../../protocol/v03/consent'
import {
  REOFFER_AGREE, REOFFER_ASK, REOFFER_DECLINE, REOFFER_EXPIRE_SEC, REOFFER_WITHDRAW, agreedReofferAsk,
  boundAcceptedReofferPrice, isReofferRefund, pendingReofferAsk,
  reofferAgreeError, reofferAskError, reofferDeclineError, reofferTagPrice, reofferWithdrawError,
} from '../../protocol/v03/reoffer'
import { readV03Listing } from '../../protocol/v03/listing'
import { listingAcceptedOnNetwork } from '../../protocol/networkIsolation'
import type { ProfileRegistry } from '../../protocol/v03/profile'
import { readTrade, type Proposal, type Trade } from '../../protocol/v03/trade'
import { createTradeRumor, openTradeRumor, parseRumor, rumorFromMessage, wrapTradeRumor, type Rumor } from '../../protocol/v03/transport'
import { CORE_TYPES, type Agreement, type Allocation, type Amend, type ContractView, type OfferBody, type Party, type Role, type TradeMessage } from '../../protocol/v03/types'
import { diagLog } from '../../lib/diagLog'
import { logOperatorAwayCleared, logTradeFault, logTradeFaultCleared } from '../../lib/tradeFaultLog'
import { COPY_KEY_NAME, contractKeyNameForOffer, listingKeyName, newContractKeyName, newTradeKeyName, type KeyRing } from './keys'
import { joinCopyFragments, openCopyWrap, readCopyRumor, stateHash, wrapCopy, type CopyFragment, type CopyState, type OpenedCopy } from './copies'
import { due, finalWords, messageOf, repeatAnswer, sentNow } from './outbox'
import { placeFromSources, seenPlace, type BitcoinAnswer, type OperatorAnswer } from './place'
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
  /** Seconds of remaining life at or under which a renewal stays free. From the operator fee rule. */
  feeThresholdSec?(): Promise<number | null>
  /**
   * Renew this wallet's own coins whose remaining life is at most `remainingSec`.
   * Skip every outpoint in `skip`. Single-signer batch; no counterparty.
   */
  refreshOlderCoins?(remainingSec: number, skip: ReadonlySet<string>): Promise<void>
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
  publish(wrap: NostrEvent, relays: string[], type?: string): Promise<void>
  /** For the exit copy. Without it, the trade works, but this device cannot leave Arkade alone. */
  exit?: { indexer: Pick<RestIndexerProvider, 'getVtxoChain' | 'getVirtualTxs'>; bitcoin: Bitcoin & Pick<OnchainProvider, 'getRawTransaction'>; fees?: DeskFeeWallet }
  /** The most sats for miner fees in 24 hours, for all trades together. */
  dayFees?: number
  /** Tell the watcher about the newest output. */
  watch?(output: { txid: string; vout: number }, contract: BondContract): Promise<void>
  clock?(): number
}

/** The fee wallet of the app. `paid` belongs to each trade, so the desk adds it. */
export interface DeskFeeWallet {
  bumpAnchor(parentHex: string, feeRate: number): Promise<[parent: string, child: string]>
  coins?(): Promise<{ address: string; balance: number; confirmed: number }>
  sendAll?(address: string): Promise<string>
}

export interface TradeSummary {
  record: TradeRecord
  trade: Trade
  /** True when both traders advertised `topUp`. Missing on older summaries means not ready. */
  topUpSupported?: boolean
}

const CALL_LIMIT_MS = 30_000
/** A lock has 10 minutes, so a copy must not wait as long as a slow operator. */
const COPY_LIMIT_MS = 8_000
/** After a copy fails, wait this long before the next try. The same first delay as a repeated message. */
const COPY_RETRY_SEC = 30
/** While restoring, wraps for a trade that is not here yet wait for the copies. */
const MAX_HELD_WRAPS = 200
const SOON = 15
/** A publish on Bitcoin cannot be undone. A restart or an update of the operator must not start it. */
const OPERATOR_AWAY = 60 * 60
const QUIET = 300
const SLOW = 600
/** Look on Bitcoin this often. The spec needs two checks in the shorter delay, and the delays are 7 days on the main network. */
const DEFENSE = 3_600
const extension = (type: string) => !(CORE_TYPES as readonly string[]).includes(type)
/** Peer messages a state copy carries, so a restore can explain the contract before the relays send them again. */
const PEER_COPY_TYPES = new Set<string>(['accept', 'lock', 'propose', 'approve', 'reject', REOFFER_ASK, REOFFER_AGREE, REOFFER_DECLINE, REOFFER_WITHDRAW])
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

/** The explorers show the block of a spend. The SDK type does not name it. */
const inBlock = (spend: object) => {
  const { status } = spend as { status?: { confirmed?: boolean; block_height?: number } }
  return status?.confirmed === true || status?.block_height !== undefined
}

export class Desk {
  private readonly parts: DeskParts
  private readonly clock: () => number
  private readonly listeners = new Set<(id: string) => void>()
  private readonly publicKeys = new Map<string, string>()
  private readonly copyParts = new Map<string, CopyFragment[]>()
  /** Own message copies that arrived before the state copy of that trade. */
  private readonly copyWait = new Map<string, Rumor[]>()
  /** Valid peer messages that arrived before the trade was here. */
  private readonly heldWraps: { trade: string; wrap: NostrEvent }[] = []
  /** Ask `runDesk` for every wrap still on the relays, with no start time. */
  private fullCatchUp = false
  /** Background refresh of this wallet's own older coins, before a lock. */
  private coinRefresh: 'idle' | 'running' | 'done' | 'failed' = 'idle'
  private coinRefreshTask: Promise<void> | null = null
  /** True while this desk already holds the coins lock, so a nested call does not wait on itself. */
  private holdingCoins = false

  constructor(parts: DeskParts) {
    this.parts = parts
    this.clock = () => parts.clock?.() ?? Math.floor(Date.now() / 1000)
  }

  /** Keep the user-facing fault text, and write the underlying error for support. */
  private setFault(record: TradeRecord, fault: string, call?: string, error?: unknown) {
    record.fault = fault
    logTradeFault({ tradeId: record.id, fault, call, error })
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
      return trade ? [{ record, trade, topUpSupported: this.topUpSupported(record, trade) }] : []
    })
  }

  async get(id: string): Promise<TradeSummary | null> {
    const record = await this.parts.store.trade(id)
    const trade = record && this.read(record)
    return trade ? { record, trade, topUpSupported: this.topUpSupported(record, trade) } : null
  }

  /** True while this wallet is renewing its own older coins into a fresh batch. */
  refreshingCoins(): boolean {
    return this.coinRefresh === 'running'
  }

  /** True when the last own-coin refresh missed the batch or failed. Lock still proceeds. */
  coinRefreshFailed(): boolean {
    return this.coinRefresh === 'failed'
  }

  /**
   * Start a background refresh of this wallet's own older coins.
   * Does not wait. A miss or failure leaves the current coins in place.
   */
  startOwnCoinRefresh(): void {
    if (this.coinRefreshTask || this.coinRefresh === 'running') return
    this.coinRefresh = 'running'
    this.coinRefreshTask = this.runOwnCoinRefresh().finally(() => {
      this.coinRefreshTask = null
    })
  }

  /** Wait for a refresh that is already running. Tests use this. Lock does not. */
  async waitForOwnCoinRefresh(): Promise<void> {
    await this.coinRefreshTask
  }

  private async runOwnCoinRefresh(): Promise<void> {
    const { wallet, store } = this.parts
    try {
      const threshold = await wallet.feeThresholdSec?.()
      if (threshold == null || !wallet.refreshOlderCoins) {
        this.coinRefresh = 'failed'
        return
      }
      await this.withCoins(async () => {
        const skip = reservedCoins(await store.trades())
        await wallet.refreshOlderCoins!(threshold, skip)
      })
      this.coinRefresh = 'done'
    } catch {
      this.coinRefresh = 'failed'
    }
  }

  /** Coins that the wallet must not spend. */
  reserved = async () => reservedCoins(await this.parts.store.trades())

  /** Address and balance of the fee wallet, or null when this device has none. */
  async feeWallet(): Promise<{ address: string; balance: number; confirmed: number } | null> {
    return this.parts.exit?.fees?.coins ? this.parts.exit.fees.coins() : null
  }

  /** True when this device can pay a defense now. */
  async canDefend(): Promise<boolean> {
    const fees = this.parts.exit?.fees
    if (!fees) return false
    if (!fees.coins) return true
    return (await fees.coins()).confirmed > 0
  }

  /** Send every fee-wallet coin to an address of the user. Only a user action calls this. */
  async sendFeeCoins(address: string): Promise<string> {
    const send = this.parts.exit?.fees?.sendAll
    if (!send) throw new Error('This device has no fee wallet')
    return send(address)
  }

  /**
   * The last safe time of a published output: when the `onchain` fallback becomes valid.
   * After that time, the other trader can complete the fallback.
   */
  async payoutDeadline(id: string): Promise<{ at: number | null; fallbackOpen: boolean; text: string } | null> {
    const record = await this.parts.store.trade(id)
    const bitcoin = this.parts.exit?.bitcoin
    const terms = record && this.agreementFor(record)
    if (!terms || !bitcoin || record.place.kind !== 'published') return null
    const seen = await this.chainStatus(bitcoin, record.place.txid)
    if (!seen?.confirmed) return null
    const { deadline, exitDelay } = bondParams(terms)
    const time = await lastSafeTime({ deadline, exitDelay }, seen, bitcoin)
    return {
      ...time,
      text: time.fallbackOpen
        ? 'The other trader can complete the fallback now'
        : time.at === null
          ? 'Sign the payout before the fallback becomes valid'
          : `Sign the payout before ${time.at}`,
    }
  }

  /** Publish the contract output on Bitcoin. Before the deadline, the user must confirm that the operator is gone. */
  leaveArkade(id: string, operatorGone = false): Promise<void> {
    return this.change(id, async (record) => {
      // The saved place can be old: the trade can have new terms, or it can be paid already.
      await this.look(record)
      const now = this.clock()
      const terms = this.agreementFor(record)
      const deadline = terms ? bondParams(terms).deadline : 0
      if (!operatorGone && now <= deadline) {
        throw new Error('Publish on Bitcoin only after the deadline, or after the user confirms that the operator is gone')
      }
      record.leaving = { operatorGone: operatorGone || now > deadline }
      await this.save(record)
      await this.continueLeave(record)
      await this.save(record)
    })
  }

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
  private parties(record: TradeRecord): { buyer: string; seller: string } {
    const self = this.publicKey(record.tradeKeyName)
    return record.role === 'buyer' ? { buyer: self, seller: record.peer } : { buyer: record.peer, seller: self }
  }
  private partyKeys(record: TradeRecord, trade: Trade) {
    return {
      buyer: trade.offer.buyer.key,
      seller: record.role === 'seller' ? this.publicKey(record.tradeKeyName) : record.peer,
    }
  }
  private topUpSupported(record: TradeRecord, trade: Trade): boolean {
    const { buyer, seller } = this.partyKeys(record, trade)
    return bothSupportTopUp(this.messages(record), buyer, seller)
  }
  private requireTopUp(record: TradeRecord, trade: Trade) {
    if (!this.topUpSupported(record, trade)) throw new Error(TOP_UP_UPDATE_REQUIRED)
  }
  private caps() {
    return [TOP_UP_CAP]
  }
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
      // Peer messages ride on the next state copy. They do not start a copy of their own, so a live trade copies when it did before.
      const hash = stateHash(this.copyStateWithoutPeer(next))
      if (pending || previous !== hash) {
        if (previous !== undefined && previous !== hash) record.copySeq = (record.copySeq ?? 1) + 1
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
      network: this.parts.network,
    })
    const sent = { rumor, tries: 0, sentAt: 0, nextAt: 0 }
    record.sent.push(sent)
    return messageOf(sent)
  }

  /** The hash of a state copy ignores peer messages, so older copiedState values still match. */
  private copyStateWithoutPeer(state: CopyState): CopyState {
    const { peerMessages: _, ...rest } = state
    return rest
  }

  private copyState(record: TradeRecord): CopyState {
    const peerMessages = this.peerCopyRumors(record)
    return {
      n: record.copySeq ?? 1,
      role: record.role, peer: record.peer, relays: record.relays, tradeKeyName: record.tradeKeyName, contractKeyName: record.contractKeyName,
      listing: record.listing, lockApproved: record.lockApproved, attempts: record.attempts, fallbacks: record.fallbacks,
      ...(record.signedPayout ? { signedPayout: record.signedPayout } : {}),
      fees: record.fees,
      ...(record.waiting ? { waiting: record.waiting } : {}),
      ...(record.floor ? { floor: record.floor } : {}),
      ...(record.leaving ? { leaving: record.leaving } : {}),
      ...(record.terms ? { terms: record.terms } : {}),
      ...(record.deadlineLimit ? { deadlineLimit: record.deadlineLimit } : {}),
      ...(record.opened ? { opened: true } : {}),
      ...(this.offerRumorOf(record) ? { offer: this.offerRumorOf(record) } : {}),
      ...(peerMessages.length ? { peerMessages } : {}),
    }
  }

  /** Core messages this device received from the other trader, bounded by the same limits as receive. */
  private peerCopyRumors(record: TradeRecord): Rumor[] {
    const stored = new Map((record.receivedRumors ?? []).map((rumor) => [rumor.id, rumor]))
    const rumors: Rumor[] = []
    let core = 0
    let extra = 0
    for (const message of record.received) {
      if (!PEER_COPY_TYPES.has(message.type) || message.author !== record.peer) continue
      const rumor = stored.get(message.id) ?? rumorFromMessage(message, this.parts.network)
      if (!rumor || rumor.id !== message.id) continue
      const isExtension = extension(message.type)
      if (isExtension ? extra >= MAX_EXTENSION_MESSAGES : core >= MAX_CORE_MESSAGES) continue
      rumors.push(rumor)
      if (isExtension) extra += 1
      else core += 1
    }
    return rumors
  }

  private keepReceivedRumor(record: TradeRecord, rumor: Rumor) {
    const list = record.receivedRumors ?? []
    if (list.some((item) => item.id === rumor.id)) return
    record.receivedRumors = [...list, rumor]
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
    const state = { ...this.copyState(record), daySpends: await this.parts.store.feeSpends() }
    const hash = stateHash(this.copyStateWithoutPeer({ ...state, n: 1 }))
    const pending = record.sent.filter(({ rumor }) => !(record.copied ?? []).includes(rumor.id))
    if (!record.copyDirty && pending.length === 0 && record.copiedState === hash) return
    const secret = this.parts.keys.secret(COPY_KEY_NAME)
    const self = this.publicKey(COPY_KEY_NAME)
    const relays = [...new Set([...this.ownRelays(record), ...(record.copyRelays ?? []), ...(this.parts.relays ?? [])])]
    if (relays.length === 0) {
      this.setFault(record, 'A copy was not sent: this device has no relay of its own', 'copy')
      record.copyDirty = true
      record.copyAt = now + COPY_RETRY_SEC
      return
    }
    try {
      // Each own message is copied one time, alone. The state copy also carries the peer messages this device received.
      for (const { rumor } of pending) {
        for (const wrap of wrapCopy({ payload: { v: 1, trade: record.id, rumor }, secret, self, keepUntil, now })) {
          await this.limit(this.parts.publish(wrap, relays, 'copy'), COPY_LIMIT_MS)
        }
      }
      if (record.copiedState !== hash) {
        for (const wrap of wrapCopy({ payload: { v: 1, trade: record.id, state }, secret, self, keepUntil, now })) {
          await this.limit(this.parts.publish(wrap, relays, 'copy'), COPY_LIMIT_MS)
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
      this.setFault(record, `A copy was not sent: ${text(error)}`, 'copy', error)
    }
  }

  private async flush(record: TradeRecord) {
    // The copy stays ahead of the peer message. A phone lost after the peer send
    // and before the copy restored without that message and proposed a second time.
    // The copy no longer waits on a slow relay: v0.3 publish returns after two
    // relays, or after one relay and a short grace.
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
        await this.limit(this.parts.publish(wrap, record.relays, messageOf(sent).type))
        sentNow(sent, now)
      } catch (error) {
        // No relay took it. Try again soon, and do not count it.
        sent.nextAt = now + SOON
        this.setFault(record, `A message was not sent: ${text(error)}`, 'publish', error)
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
  async offer(
    event: NostrEvent,
    terms: { price: number; contract: string; params: JsonObject; ext?: JsonObject; expires: number; relays: string[] },
    reuseFrom?: string,
  ): Promise<string> {
    const now = this.clock()
    const listing = readV03Listing(event, now)
    if (!listing || !verifyEvent(event)) throw new Error('This listing is not available')
    if (!listingAcceptedOnNetwork(event, this.parts.network)) throw new Error('This listing is on a different network')
    const d = event.tags.find((tag) => tag[0] === 'd')?.[1] ?? ''
    const prior = reuseFrom ? await this.parts.store.trade(reuseFrom) : null
    if (reuseFrom && (!prior || prior.role !== 'buyer')) throw new Error('The earlier trade is not on this device')
    const tradeKeyName = prior?.tradeKeyName ?? newTradeKeyName()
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
      if (status.kind === 'published') {
        const signature = await this.signBitcoinPayout(record, contract, coin, allocation)
        this.write(record, 'propose', trade.baseId, { allocation, contract: { tx: signature } })
        return
      }
      const { operator } = await this.live(contract.agreement)
      const signature = await signFor(buildSettleTx(contract, coin, allocation, operator), this.identity(record, contract), [0])
      this.write(record, 'propose', trade.baseId, { allocation, contract: signature })
    })
  }

  private reofferLive(trade: Trade) {
    return { now: this.clock(), agreementHash: trade.hash, live: trade.state === 'locked' }
  }

  /** The seller asks to refund and re-offer. This moves no funds. */
  askReoffer(id: string, price: number): Promise<void> {
    return this.act(id, async (record, trade, status) => {
      this.locked(record, trade, status)
      if (record.role !== 'seller') throw new Error('Only the seller asks to refund and re-offer')
      if (!trade.hash) throw new Error('The trade terms are not ready')
      const body = { price, expires: this.clock() + REOFFER_EXPIRE_SEC, agreement: trade.hash }
      const error = reofferAskError(body)
      if (error) throw new Error(error)
      if (trade.agreement && price === trade.agreement.price) throw new Error('The new price must be different')
      const parties = this.parties(record)
      const live = this.reofferLive(trade)
      if (pendingReofferAsk(this.messages(record), id, parties.buyer, parties.seller, live)) {
        throw new Error('A re-offer request is already waiting for the buyer')
      }
      if (agreedReofferAsk(this.messages(record), id, parties.buyer, parties.seller, live)) {
        throw new Error('The buyer already agreed to refund and re-offer')
      }
      this.write(record, REOFFER_ASK, id, body)
    })
  }

  /** The buyer agrees to the refund and the new price. The seller still taps to send the refund. */
  agreeReoffer(id: string): Promise<void> {
    return this.act(id, async (record, trade, status) => {
      this.locked(record, trade, status)
      if (record.role !== 'buyer') throw new Error('Only the buyer answers a re-offer request')
      const parties = this.parties(record)
      const ask = pendingReofferAsk(this.messages(record), id, parties.buyer, parties.seller, this.reofferLive(trade))
      if (!ask) throw new Error('There is no re-offer request to answer')
      const body = { price: ask.price }
      const error = reofferAgreeError(body)
      if (error) throw new Error(error)
      this.write(record, REOFFER_AGREE, ask.id, body)
    })
  }

  /** The buyer declines. The trade stays locked. */
  declineReoffer(id: string): Promise<void> {
    return this.act(id, async (record, trade, status) => {
      this.locked(record, trade, status)
      if (record.role !== 'buyer') throw new Error('Only the buyer answers a re-offer request')
      const parties = this.parties(record)
      const ask = pendingReofferAsk(this.messages(record), id, parties.buyer, parties.seller, this.reofferLive(trade))
      if (!ask) throw new Error('There is no re-offer request to answer')
      const error = reofferDeclineError({})
      if (error) throw new Error(error)
      this.write(record, REOFFER_DECLINE, ask.id, {})
    })
  }

  /** The seller takes back an open ask. The trade stays locked. */
  withdrawReoffer(id: string): Promise<void> {
    return this.act(id, async (record, trade, status) => {
      this.locked(record, trade, status)
      if (record.role !== 'seller') throw new Error('Only the seller withdraws a re-offer request')
      const parties = this.parties(record)
      const ask = pendingReofferAsk(this.messages(record), id, parties.buyer, parties.seller, this.reofferLive(trade))
      if (!ask) throw new Error('There is no re-offer request to withdraw')
      const error = reofferWithdrawError({})
      if (error) throw new Error(error)
      this.write(record, REOFFER_WITHDRAW, ask.id, {})
    })
  }

  /** After the buyer agrees, the seller taps once more to send the refund. */
  sendReofferRefund(id: string): Promise<void> {
    return this.act(id, async (record, trade, status) => {
      this.locked(record, trade, status)
      if (record.role !== 'seller') throw new Error('Only the seller sends this refund')
      if (!(await this.proposeAgreedReofferRefund(record, trade, status))) {
        throw new Error('There is no agreed re-offer to refund')
      }
    })
  }

  /** Ask for a refund, a split or a change of the terms. */
  propose(id: string, action: { allocation: Allocation } | { amend: Amend }, note?: string): Promise<void> {
    return this.act(id, async (record, trade, status) => {
      const { contract, coin } = this.locked(record, trade, status)
      const body: Record<string, unknown> = { ...action, ...(note ? { note: note.slice(0, 500) } : {}) }
      if ('amend' in action) {
        if (status.kind === 'published') throw new Error('The funds are on Bitcoin. The terms cannot change')
        if (action.amend.topUp !== undefined) {
          await this.proposeTopUp(record, trade, status, action.amend, body)
        } else {
          const next = applyAmend(contract.agreement, action.amend, trade.profile)
          if (!next.ok) throw new Error(next.error)
          const plan = buildAmend(contract, buildBondContract(next.value), coin, await this.live(contract.agreement))
          body.contract = { fallback: await signFallback(plan.fallback, this.identity(record, plan.next)), caps: this.caps() }
        }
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
      if (proposal.action.kind === 'amend' && proposal.action.topUp) {
        await this.approveTopUp(record, trade, proposal, contract, coin)
        return
      }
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
    const seen = await this.inspectWrap(wrap)
    const result = await this.receiveNow(wrap)
    const tradeId = typeof result === 'string' ? result : null
    const record = tradeId ? await this.parts.store.trade(tradeId) : seen.trade ? await this.parts.store.trade(seen.trade) : null
    const state = record ? this.read(record)?.state ?? null : null
    const applied = tradeId !== null
    const reason = applied
      ? (seen.repeat ? 'repeat' : 'applied')
      : result && typeof result !== 'string'
        ? 'held'
        : seen.reason === 'applied' || seen.reason === 'repeat'
          ? 'dropped'
          : seen.reason
    diagLog('trade', 'v03-receive', {
      wrap: wrap.id.slice(0, 8),
      ...(seen.type ? { type: seen.type } : {}),
      applied,
      reason,
      ...(tradeId || seen.trade ? { tradeId: (tradeId ?? seen.trade)!.slice(0, 8) } : {}),
      ...(state ? { state } : {}),
    }, applied ? 'info' : 'warn')
    if (typeof result === 'string') {
      await this.applyHeld(result)
      return result
    }
    // A relay may give each wrap one time. A valid peer message waits until the copies, or the offer, make the trade.
    if (result) this.hold(result.trade, wrap)
    return null
  }

  /** The v0.3 type of a wrap this device can open. Catch-up logs these types. No message body is returned. */
  async wrapType(wrap: NostrEvent): Promise<string | null> {
    return (await this.inspectWrap(wrap)).type
  }

  private async inspectWrap(wrap: NostrEvent): Promise<{ type: string | null; reason: string; trade?: string; repeat?: boolean }> {
    const key = wrap.tags.find((tag) => tag[0] === 'p')?.[1]
    if (!key) return { type: null, reason: 'no recipient' }
    if (key === this.publicKey(COPY_KEY_NAME)) {
      return { type: 'copy', reason: (await this.parts.store.flag('restoring')) ? 'copy' : 'copy while not restoring' }
    }
    const { store, keys } = this.parts
    const listing = (await store.listings()).find(({ tradeKey }) => tradeKey === key)
    const names = listing ? [listing.tradeKeyName] : (await store.trades()).filter(({ role }) => role === 'buyer').map(({ tradeKeyName }) => tradeKeyName)
    const name = names.find((item) => this.publicKey(item) === key)
    if (!name) return { type: null, reason: 'no matching trade key' }
    const rumor = openTradeRumor(wrap, keys.secret(name), key)
    if (!rumor) return { type: null, reason: 'could not open wrap' }
    const opened = parseRumor(rumor)
    const message = parseRumor(rumor, this.parts.network)
    if (!opened) return { type: null, reason: 'not a v0.3 message' }
    if (!message) return { type: opened.type, reason: 'network', trade: opened.trade }
    const known = await store.trade(message.trade)
    if (known?.received.some(({ id }) => id === message.id)) return { type: message.type, reason: 'repeat', trade: message.trade, repeat: true }
    if (!known) return { type: message.type, reason: 'trade not stored yet', trade: message.trade }
    if (known.tradeKeyName !== name || known.peer !== message.author) return { type: message.type, reason: 'wrong peer', trade: message.trade }
    if (!this.hasOffer(known) && message.type !== 'offer') return { type: message.type, reason: 'offer not stored yet', trade: message.trade }
    return { type: message.type, reason: 'applied', trade: message.trade }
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
    const message = rumor ? parseRumor(rumor, this.parts.network) : null
    if (!name || !message || !rumor) return null
    const known = await store.trade(message.trade)
    if (!known) {
      if (listing && message.type === 'offer') {
        const id = await this.receiveOffer(listing, message, rumor)
        if (id) return id
        // The state copy carries the offer. An expired offer is not stored, and waits with the other peer messages.
        return (await store.flag('restoring')) && await this.expiredOfferFits(listing, message) ? { trade: message.trade } : null
      }
      // A later message of a trade that is not here yet. Hold it until the copies, or the offer, make the trade.
      return { trade: message.trade }
    }
    if (known.tradeKeyName !== name || known.peer !== message.author) return null
    if (!this.hasOffer(known) && message.type !== 'offer') return { trade: message.trade }
    return this.change(known.id, async (record) => {
      if (!this.hasOffer(record) && message.type !== 'offer') return { trade: message.trade }
      if (record.received.some(({ id }) => id === message.id)) repeatAnswer(record, message, this.clock())
      else {
        const isExtension = extension(message.type)
        const count = record.received.filter(({ type }) => extension(type) === isExtension).length
        if (count >= (isExtension ? MAX_EXTENSION_MESSAGES : MAX_CORE_MESSAGES)) return null
        // The user must agree again if the seller answers after the offer expired.
        if (message.type === 'accept' && this.clock() >= this.offerOf(record).expires && !record.terms) record.lockApproved = false
        record.received.push(message)
        this.keepReceivedRumor(record, rumor)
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
          this.fullCatchUp = true
        })
      }
    }
    const record = await store.trade(copy.trade)
    if (!record || !state && !copy.rumor) return null
    if (state && (record.tradeKeyName !== state.tradeKeyName || record.role !== state.role || record.peer !== state.peer)) return null
    if (state) {
      await this.keepCopiedListing(state)
      await this.keepDaySpends(state)
    }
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
    if (state.peerMessages) {
      for (const item of state.peerMessages) {
        if (this.mergePeerCopy(record, item)) changed = true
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
      if (state.waiting) { if (record.waiting !== state.waiting) { record.waiting = state.waiting; changed = true } }
      else if (record.waiting) { delete record.waiting; changed = true }
      if (state.floor) { if (record.floor !== state.floor) { record.floor = state.floor; changed = true } }
      else if (record.floor) { delete record.floor; changed = true }
      if (state.leaving) { if (record.leaving !== state.leaving) { record.leaving = state.leaving; changed = true } }
      else if (record.leaving) { delete record.leaving; changed = true }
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
    if (state.signedPayout && !record.signedPayout) {
      record.signedPayout = state.signedPayout
      changed = true
    }
    if (state.fees) {
      for (const [txid, sats] of Object.entries(state.fees)) {
        if ((record.fees[txid] ?? 0) < sats) { record.fees[txid] = sats; changed = true }
      }
    }
    return changed
  }

  /**
   * Take one peer rumor from a state copy. Same author, recipient, trade and size checks as a wrap that `receive` opens.
   * A rumor that fails a check is left out. The rest of the copy still restores.
   */
  private mergePeerCopy(record: TradeRecord, value: unknown): boolean {
    const rumor = readCopyRumor(value)
    if (!rumor) return false
    const message = parseRumor(rumor, this.parts.network)
    if (!message || message.type === 'offer') return false
    if (!PEER_COPY_TYPES.has(message.type)) return false
    if (message.author !== record.peer || rumor.pubkey !== record.peer) return false
    if (message.recipient !== this.publicKey(record.tradeKeyName)) return false
    if (message.trade !== record.id) return false
    if (record.received.some(({ id }) => id === message.id)) {
      this.keepReceivedRumor(record, rumor)
      return false
    }
    const isExtension = extension(message.type)
    const count = record.received.filter(({ type }) => extension(type) === isExtension).length
    if (count >= (isExtension ? MAX_EXTENSION_MESSAGES : MAX_CORE_MESSAGES)) return false
    record.received.push(message)
    this.keepReceivedRumor(record, rumor)
    return true
  }

  /** A restore must not start the day limit again. Keep the higher spend of each time. */
  private async keepDaySpends(state: CopyState) {
    if (!state.daySpends?.length) return
    await this.parts.store.exclusive('fees', async () => {
      const current = await this.parts.store.feeSpends()
      const byAt = new Map(current.map((spend) => [spend.at, spend.sats]))
      let changed = false
      for (const spend of state.daySpends!) {
        if ((byAt.get(spend.at) ?? 0) < spend.sats) { byAt.set(spend.at, spend.sats); changed = true }
      }
      if (changed) await this.parts.store.saveFeeSpends([...byAt].map(([at, sats]) => ({ at, sats })))
    })
  }

  // -------------------------------------------------------------------------
  // The automatic part. It never answers a question that needs the user.
  // -------------------------------------------------------------------------

  /** Call this often, for example each 5 seconds while the app is open. Each trade decides when it needs work. */
  async tick(): Promise<void> {
    await this.refreshCoins().catch(() => {})
    await this.applyHeld()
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
      const previousFault = record.fault
      const previousAway = record.operatorAway
      delete record.fault
      try {
        await this.step(record)
      } catch (error) {
        this.setFault(record, text(error), 'step', error)
        record.lookAt = this.clock() + SOON
      }
      await this.save(record)
      await this.flush(record)
      if (previousFault && !record.fault) logTradeFaultCleared(record.id, previousFault)
      if (previousAway !== undefined && record.operatorAway === undefined) logOperatorAwayCleared(record.id, previousAway)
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

  /** Ask the operator where the funds are. An operator that does not answer is not "not locked". */
  private async look(record: TradeRecord): Promise<ContractStatus> {
    let operator: ContractStatus | 'none' = 'none'
    let call: 'follow' | 'findLock' = 'follow'
    try {
      operator = await this.follow(record)
      if (operator.kind === 'none' && record.restored) {
        call = 'findLock'
        const found = await this.findLock(record)
        if (found) {
          call = 'follow'
          operator = await this.follow(record)
        }
      }
      const away = record.operatorAway
      delete record.operatorAway
      if (away !== undefined) logOperatorAwayCleared(record.id, away)
    } catch (error) {
      record.operatorAway ??= this.clock()
      this.setFault(record, text(error), call, error)
    }
    const status = await this.decide(record, operator)
    if ((status.kind === 'locked' || status.kind === 'published') && Number.isSafeInteger(status.coin.expiresAt) && status.coin.expiresAt > 0) {
      record.fundsExpireAt = status.coin.expiresAt
    }
    return status
  }

  /** The agreement of the place this device follows. After a change of the terms, that is not the first agreement. */
  private agreementFor(record: TradeRecord): Agreement | undefined {
    const trade = this.read(record)
    const hash = record.place.kind === 'none' ? undefined : record.place.agreementHash
    if (trade?.agreement && (!hash || trade.hash === hash)) return trade.agreement
    if (record.terms && (!hash || agreementHash(record.terms) === hash)) return record.terms
    return trade?.agreement ?? record.terms
  }

  private statusFromPlace(record: TradeRecord): ContractStatus {
    const agreement = this.agreementFor(record)
    if (!agreement) return { kind: 'none' }
    const contract = buildBondContract(agreement)
    if (record.place.kind === 'locked' || record.place.kind === 'published') {
      return { kind: record.place.kind, contract, coin: { txid: record.place.txid, vout: 0, expiresAt: Number.NaN } }
    }
    if (record.place.kind === 'settled') {
      return { kind: 'spent', contract, txid: record.place.txid, result: { kind: 'settled', allocation: record.place.allocation } }
    }
    if (record.place.kind === 'expired') return { kind: 'spent', contract, txid: record.place.txid, result: { kind: 'expired' } }
    if (record.place.kind === 'unknown') return { kind: 'spent', contract, txid: record.place.txid, result: { kind: 'unknown' } }
    if (record.place.kind === 'swept') return { kind: 'swept', contract }
    return { kind: 'none' }
  }

  /** The newest output this device follows. Bitcoin is asked only about this output. */
  private newestTxid(record: TradeRecord, operator: ContractStatus | 'none'): string | null {
    if (operator !== 'none' && (operator.kind === 'locked' || operator.kind === 'published')) return operator.coin.txid
    if (record.place.kind === 'locked' || record.place.kind === 'published') return record.place.txid
    return null
  }

  private operatorAnswer(operator: ContractStatus | 'none'): OperatorAnswer {
    if (operator === 'none') return 'none'
    if (operator.kind === 'locked') return 'unspent'
    if (operator.kind === 'published') return 'unrolled'
    if (operator.kind === 'spent' || operator.kind === 'swept') return 'spent'
    return 'none'
  }

  /** What Bitcoin shows for one output. A fault is "no answer", and never looks like "nothing". */
  private async askBitcoin(txid: string): Promise<BitcoinAnswer> {
    const bitcoin = this.parts.exit?.bitcoin
    if (!bitcoin) return 'nothing'
    try {
      const seen = await this.chainStatus(bitcoin, txid)
      if (!seen) return 'nothing'
      const [spend] = await bitcoin.getTxOutspends(txid)
      // A payment without a block can still be dropped or replaced. Until then, the output counts as open.
      if (spend?.spent && inBlock(spend)) return 'spent'
      return seen.confirmed ? 'confirmed' : 'unconfirmed'
    } catch {
      return 'none'
    }
  }

  /**
   * Combine the operator and Bitcoin with the case table.
   * A finished result stays finished. An explorer fault does not stop a trade that the operator still shows.
   */
  private async decide(record: TradeRecord, operator: ContractStatus | 'none'): Promise<ContractStatus> {
    const newest = this.newestTxid(record, operator)
    const bitcoin = newest ? await this.askBitcoin(newest) : 'nothing'
    const answer = placeFromSources(seenPlace(record.place.kind), this.operatorAnswer(operator), bitcoin)
    if (answer === 'spent') {
      if (operator !== 'none' && (operator.kind === 'spent' || operator.kind === 'swept')) return operator
      if (seenPlace(record.place.kind) === 'spent') return this.statusFromPlace(record)
      if (newest && record.terms) return this.spentOnBitcoin(record, newest)
      return this.statusFromPlace(record)
    }
    const held = this.agreementFor(record)
    if (answer === 'published' && newest && held) {
      const contract = operator !== 'none' && 'contract' in operator ? operator.contract : buildBondContract(held)
      const coin = operator !== 'none' && (operator.kind === 'locked' || operator.kind === 'published')
        ? operator.coin
        : { txid: newest, vout: 0, expiresAt: Number.NaN }
      record.place = { kind: 'published', agreementHash: contract.hash, txid: newest }
      return { kind: 'published', contract, coin }
    }
    if (answer === 'locked' && held) {
      const contract = operator !== 'none' && 'contract' in operator ? operator.contract : buildBondContract(held)
      const coin = operator !== 'none' && (operator.kind === 'locked' || operator.kind === 'published')
        ? operator.coin
        : newest ? { txid: newest, vout: 0, expiresAt: Number.NaN } : null
      if (coin) {
        record.place = { kind: 'locked', agreementHash: contract.hash, txid: coin.txid }
        return { kind: 'locked', contract, coin }
      }
    }
    if (operator !== 'none') return operator
    return this.statusFromPlace(record)
  }

  /** The newest output is spent on Bitcoin. Read that payment. A fault leaves the saved place. */
  private async spentOnBitcoin(record: TradeRecord, txid: string): Promise<ContractStatus> {
    const bitcoin = this.parts.exit?.bitcoin
    const agreement = this.agreementFor(record)
    if (!agreement) return this.statusFromPlace(record)
    const contract = buildBondContract(agreement)
    if (!bitcoin) return this.statusFromPlace(record)
    try {
      const [spend] = await bitcoin.getTxOutspends(txid)
      if (!spend?.spent) return { kind: 'published', contract, coin: { txid, vout: 0, expiresAt: Number.NaN } }
      if (!spend.txid) {
        record.place = { kind: 'unknown', agreementHash: contract.hash, txid: '' }
        return { kind: 'spent', contract, txid: '', result: { kind: 'unknown' } }
      }
      const raw = await bitcoin.getRawTransaction(spend.txid)
      const tx = Transaction.fromRaw(raw, { allowUnknownOutputs: true })
      if (tx.id !== spend.txid) throw new Error('The explorer showed a different payment transaction')
      const outputs = Array.from({ length: tx.outputsLength }, (_, index) => {
        const output = tx.getOutput(index)
        return { scriptHex: bytesToHex(output.script ?? new Uint8Array()), sats: Number(output.amount ?? 0n) }
      })
      const result = classifySpend(contract, { txid: spend.txid, outputs }, [])
      if (result.kind === 'amended') {
        record.place = { kind: 'unknown', agreementHash: contract.hash, txid: spend.txid }
        return { kind: 'spent', contract, txid: spend.txid, result: { kind: 'unknown' } }
      }
      record.place = result.kind === 'settled'
        ? { kind: 'settled', agreementHash: contract.hash, txid: spend.txid, allocation: result.allocation }
        : { kind: result.kind, agreementHash: contract.hash, txid: spend.txid }
      return { kind: 'spent', contract, txid: spend.txid, result }
    } catch {
      return this.statusFromPlace(record)
    }
  }

  private async chainStatus(bitcoin: Bitcoin, txid: string) {
    try {
      return await bitcoin.getTxStatus(txid)
    } catch (error) {
      if ((error as { status?: number }).status === 404) return null
      throw error
    }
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
      this.setFault(record, 'More than one lock of this trade is on the operator. This device follows none', 'findLock')
      return null
    }
    // One output is the lock. The decoy rule applies only when more than one qualifies.
    if (found.length === 1) return found[0]!
    const both: string[] = []
    for (const txid of found) {
      if (await this.limit(this.service(contract.agreement).spendsBothTraders(contract, txid))) both.push(txid)
    }
    if (both.length === 1) return both[0]!
    this.setFault(record, both.length > 1
      ? 'More than one lock of this trade is on the operator. This device follows none'
      : 'The lock of this trade is not clear. This device follows none', 'findLock')
    return null
  }

  /** Follow the locks that this record knows. A finished result this device saw stays finished. */
  private async follow(record: TradeRecord): Promise<ContractStatus> {
    if (!record.terms) return { kind: 'none' }
    const finished = seenPlace(record.place.kind) === 'spent' ? this.statusFromPlace(record) : null
    const amendments = (current: BondContract): BondContract[] =>
      this.read(record, { kind: 'locked', agreementHash: current.hash, txid: '' })?.proposals
        .flatMap(({ action }) => (action.kind === 'amend' ? [buildBondContract(action.next)] : [])) ?? []
    // The newest first. Only one of them can be there, because they share coins or an older one is dead.
    for (const { txid, signedAt, dead } of [...record.attempts].reverse()) {
      if (!txid || !signedAt || dead) continue
      const status = await this.limit(this.service(record.terms).status(buildBondContract(record.terms), txid, amendments))
      if (status.kind === 'none') continue
      if (finished && status.kind !== 'spent' && status.kind !== 'swept') return finished
      const agreementHash = status.contract.hash
      if (status.kind === 'spent') {
        const { result, txid: by } = status
        // A finished place this device already explained stays explained. unknown → settled is still allowed.
        if ((record.place.kind === 'settled' || record.place.kind === 'expired') && result.kind === 'unknown') {
          return this.statusFromPlace(record)
        }
        if (result.kind === 'settled') record.place = { kind: 'settled', agreementHash, txid: by, allocation: result.allocation }
        else if (result.kind === 'unknown') {
          const waiting = Boolean(record.restored) || await this.parts.store.flag('restoring')
          record.place = { kind: 'unknown', agreementHash, txid: by, ...(waiting ? { pending: 'messages' as const } : {}) }
        } else record.place = { kind: result.kind, agreementHash, txid: by }
      } else record.place = { kind: status.kind, agreementHash, txid: status.kind === 'swept' ? record.place.kind === 'none' ? txid : record.place.txid : status.coin.txid }
      return status
    }
    return finished ?? { kind: 'none' }
  }

  private locked(record: TradeRecord, trade: Trade, status: ContractStatus): { contract: BondContract; coin: LiveOutpoint } {
    const open = status.kind === 'locked' || status.kind === 'published'
    const place = record.place.kind === 'locked' || record.place.kind === 'published'
    if (!open || trade.state !== 'locked' || trade.unknownTerms || trade.hash !== status.contract.hash || !place) {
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
    if (record.leaving) await this.continueLeave(record)
    if (trade.state === 'locked') {
      await this.advertiseCaps(record, trade)
      if (status.kind === 'locked') await this.continueTopUp(record, trade, status)
    }
    if (status.kind === 'locked') {
      // A payout that both traders signed goes first, also after the deadline. The fallback pays neither of them.
      if (await this.completeOne(record, trade, status)) return
      if (now > bondParams(status.contract.agreement).deadline) {
        try {
          await this.expire(record, status)
        } catch (error) {
          // The operator did not complete the fallback. After the deadline, publish on Bitcoin.
          // A short fault of the operator must not publish. Wait until it has been away for a while.
          const away = record.operatorAway !== undefined && now - record.operatorAway >= OPERATOR_AWAY
          if (!this.parts.exit?.fees) throw error
          this.setFault(record, text(error), 'follow', error)
          if (away || record.leaving) {
            record.leaving ??= { operatorGone: false }
            await this.continueLeave(record)
          }
        }
      }
    }
    if (status.kind === 'published') {
      if (await this.completeOne(record, trade, status)) return
      await this.finishPublished(record, trade, status)
    }
    // A later protection fault must not hide why a signed payout is still unsent.
    const payoutFault = status.kind === 'published' && record.signedPayout?.output === status.coin.txid ? record.fault : undefined
    const saved = await this.protect(record, status, now)
    if (payoutFault) this.setFault(record, payoutFault)
    const busy = trade.proposals.some(({ rejected }) => !rejected) || (record.slowFor !== undefined && record.slowAt === now + SOON)
    if (record.lookAt) record.lookAt = now + (busy ? SOON : QUIET)
    // An unknown payment stays open: a message that explains it can still arrive.
    if ((trade.state === 'settled' || trade.state === 'expired') && saved && finalWords(record)) record.closed = true
  }

  /** Complete at most one proposal that needs no new question. */
  private async completeOne(record: TradeRecord, trade: Trade, status: ContractStatus): Promise<boolean> {
    if (trade.unknownTerms) return false
    if (status.kind !== 'locked' && status.kind !== 'published') return false
    const { contract, coin } = this.locked(record, trade, status)
    const limits = { now: this.clock(), fundsExpireAt: coin.expiresAt }
    for (const proposal of trade.proposals) {
      if (status.kind === 'published' && proposal.action.kind === 'amend') continue
      if (!maySignWithoutAsking({ trade, proposal, role: record.role, live: limits, ...(record.deadlineLimit ? { deadlineLimit: record.deadlineLimit } : {}) })) continue
      // A refund tagged as a re-offer must not use the normal full-refund auto co-sign unless this buyer already agreed.
      if (record.role === 'buyer' && isReofferRefund(proposal)) {
        const price = reofferTagPrice(proposal.message.body)
        const parties = this.parties(record)
        const agreed = boundAcceptedReofferPrice(this.messages(record), record.id, parties.buyer, parties.seller, this.reofferLive(trade))
        if (price === null || agreed !== price) continue
      }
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
          // A payout on Bitcoin can wait for days. Do not ask the explorer at each turn.
          record.lookAt = status.kind === 'published' ? this.clock() + QUIET : 0
          return true
        } catch (error) {
          // One bad signature must not stop a different proposal.
          this.setFault(record, text(error), 'complete', error)
        }
      }
    }
    return false
  }

  /** After the buyer agrees, the seller sends the normal refund, tagged so a new buyer will not auto-sign without that agreement. */
  private async proposeAgreedReofferRefund(record: TradeRecord, trade: Trade, status: ContractStatus): Promise<boolean> {
    if (record.role !== 'seller' || trade.state !== 'locked' || !trade.agreement) return false
    const parties = this.parties(record)
    const live = this.reofferLive(trade)
    const ask = agreedReofferAsk(this.messages(record), record.id, parties.buyer, parties.seller, live)
    if (!ask) return false
    // Older asks without a terms hash still need this tap, and only while the ask is open.
    const price = ask.agreement === null
      ? ask.price
      : boundAcceptedReofferPrice(this.messages(record), record.id, parties.buyer, parties.seller, live)
    if (price === null) return false
    const refund = trade.profile.refund(trade.agreement)
    const already = trade.proposals.some((proposal) =>
      proposal.from === 'seller' && !proposal.rejected && proposal.action.kind === 'settle'
      && proposal.action.allocation.buyer === refund.buyer && proposal.action.allocation.seller === refund.seller)
    if (already) return false
    const { contract } = this.locked(record, trade, status)
    const error = trade.profile.allocationError(contract.agreement, refund)
    if (error) throw new Error(error)
    this.write(record, 'propose', trade.baseId, { allocation: refund, reoffer: { price } })
    return true
  }

  private async answer(record: TradeRecord, proposal: Proposal, contract: BondContract, coin: LiveOutpoint, data: unknown) {
    if (proposal.action.kind === 'amend' && proposal.action.topUp) throw new Error('A top-up needs a new approval')
    if (proposal.action.kind === 'settle' && record.place.kind === 'published') {
      const signature = await this.signBitcoinPayout(record, contract, coin, proposal.action.allocation)
      this.write(record, 'approve', proposal.id, { contract: { tx: signature } })
      return
    }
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
    if (proposal.action.kind === 'amend' && proposal.action.topUp) throw new Error('A top-up needs a new approval')
    if (proposal.action.kind === 'settle' && record.place.kind === 'published') {
      await this.completeBitcoinPayout(record, proposal, contract, coin, data)
      return
    }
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

  /** Preview a top-up before the user proposes it. The operator fee is 0 in this profile. */
  async previewTopUp(id: string, topUp: number): Promise<{ topUp: number; newPrice: number; newTotal: number; fee: number; change: number | null }> {
    const record = await this.parts.store.trade(id)
    const trade = record && this.read(record)
    if (!record || !trade?.agreement) throw new Error('This trade is not on this device')
    this.requireTopUp(record, trade)
    if (!Number.isSafeInteger(topUp) || topUp < DUST_SATS) throw new Error(`A top-up must be at least ${DUST_SATS} sats`)
    if (trade.proposals.some((item) => !item.rejected && item.action.kind === 'amend' && item.action.topUp)) {
      throw new Error('Finish or cancel the pending top-up first')
    }
    const next = applyAmend(trade.agreement, { price: trade.agreement.price + topUp, topUp }, trade.profile)
    if (!next.ok) throw new Error(next.error)
    let change: number | null = null
    if (record.role === 'buyer') {
      const coins = await this.pickTopUpCoins(record, next.value, topUp, false)
      change = coins.reduce((sum, coin) => sum + coin.value, 0) - topUp
    }
    return { topUp, newPrice: next.value.price, newTotal: lockedTotal(next.value), fee: 0, change }
  }

  /** The buyer signs a top-up last and submits it. The seller never holds a complete top-up. */
  completeTopUp(id: string, proposalId: string): Promise<void> {
    return this.act(id, async (record, trade, status) => {
      if (record.role !== 'buyer') throw new Error('Only the buyer completes a top-up')
      this.requireTopUp(record, trade)
      const { contract, coin } = this.locked(record, trade, status)
      const proposal = trade.proposals.find((item) => item.id === proposalId)
      if (!proposal || proposal.action.kind !== 'amend' || !proposal.action.topUp || proposal.rejected) throw new Error('This proposal is not open')
      if (!proposal.approved && proposal.from === 'buyer') throw new Error('The seller has not approved this top-up')
      if (proposal.from === 'seller' && !proposal.approved) throw new Error('Approve this top-up first')
      const plan = await this.topUpPlan(record, proposal, contract, coin)
      const sellerFallback = this.sellerTopUpFallback(record, proposal)
      const signedMessage = this.sellerTopUpMessage(record, proposal)
      const sellerSignature = signedMessage?.body.contract
      if (!signedMessage || !sellerFallback || !sellerSignature) throw new Error('The seller has not signed this top-up')
      const theirs = assertPeerFallback(plan.fallback, sellerFallback, 'seller')
      await this.keepFallback(record, plan.fallback, theirs)
      const now = this.clock()
      const signed = await completeBuyerTopUp({
        plan, wallet: this.parts.wallet.identity, contract: this.identity(record, contract), sellerFallback: theirs, sellerSignature,
        sellerSignedAt: Math.min(signedMessage.createdAt, now), now, voided: proposal.rejected,
      })
      await this.save(record)
      await this.flushCopies(record)
      await this.limit(this.service(contract.agreement).submit(signed))
    })
  }

  /** Spend one buyer coin so a signed top-up cannot complete. The old escrow stays locked. */
  withdrawTopUp(id: string, proposalId: string): Promise<void> {
    return this.act(id, async (record, trade, status) => {
      if (record.role !== 'buyer') throw new Error('Only the buyer cancels a top-up')
      const { contract, coin } = this.locked(record, trade, status)
      const proposal = trade.proposals.find((item) => item.id === proposalId)
      if (!proposal || proposal.action.kind !== 'amend' || !proposal.action.topUp) throw new Error('This proposal is not open')
      const share = this.topUpShare(record, proposal)
      if (!share) throw new Error('This top-up has no buyer coins')
      const coins = share.coins.map(deserializeFundingCoin)
      // The contract output is still there, and a top-up needs all of its coins. So one spent coin is sufficient:
      // an earlier cancel already worked, and this call has nothing more to do.
      for (const listed of coins) {
        if (await this.limit(this.service(contract.agreement).spender(listed))) return
      }
      const plan = await this.topUpPlan(record, proposal, contract, coin)
      const tx = buildTopUpWithdraw(plan, coins[0]!, await this.parts.wallet.address(), await this.live(contract.agreement))
      await this.limit(this.service(contract.agreement).submit(combineSignatures(tx, [await signFor(tx, this.parts.wallet.identity, [0])])))
    })
  }

  private async proposeTopUp(
    record: TradeRecord, trade: Trade, status: ContractStatus, amend: Amend, body: Record<string, unknown>,
  ) {
    this.requireTopUp(record, trade)
    if (trade.proposals.some((item) => !item.rejected && item.action.kind === 'amend' && item.action.topUp)) {
      throw new Error('Finish or cancel the pending top-up first')
    }
    if (status.kind === 'published') throw new Error('The funds are on Bitcoin. The terms cannot change')
    const { contract, coin } = this.locked(record, trade, status)
    const next = applyAmend(contract.agreement, amend, trade.profile)
    if (!next.ok) throw new Error(next.error)
    const live = await this.live(contract.agreement)
    const liveError = trade.profile.liveAmendError(contract.agreement, next.value, { now: live.now, fundsExpireAt: coin.expiresAt })
    if (liveError) throw new Error(liveError)
    if (record.role === 'seller') {
      body.contract = { caps: this.caps() }
      return
    }
    const share = await this.pickTopUpShare(record, next.value, amend.topUp!)
    const plan = buildAmend(contract, buildBondContract(next.value), coin, live, share.live)
    body.contract = {
      fallback: await signFallback(plan.fallback, this.identity(record, plan.next)),
      caps: this.caps(),
      coins: share.coins,
      change: share.change,
    }
  }

  private async approveTopUp(
    record: TradeRecord, trade: Trade, proposal: Proposal, contract: BondContract, coin: LiveOutpoint,
  ) {
    this.requireTopUp(record, trade)
    if (proposal.action.kind !== 'amend' || !proposal.action.topUp) throw new Error('This proposal is not a top-up')
    if (record.role === 'buyer') {
      const share = this.topUpShare(record, proposal) ?? await this.pickTopUpShare(record, proposal.action.next, proposal.action.topUp)
      const plan = await this.topUpPlan(record, proposal, contract, coin, share)
      this.write(record, 'approve', proposal.id, {
        contract: {
          fallback: await signFallback(plan.fallback, this.identity(record, plan.next)),
          caps: this.caps(),
          coins: share.coins,
          change: share.change,
        },
      })
      return
    }
    const plan = await this.topUpPlan(record, proposal, contract, coin)
    const buyerFallback = this.buyerTopUpFallback(record, proposal)
    if (!buyerFallback) throw new Error('The buyer coins are not there yet')
    const theirs = assertPeerFallback(plan.fallback, buyerFallback, 'buyer')
    const mine = await this.keepFallback(record, plan.fallback, theirs)
    const signature = await signSellerTopUp(plan, this.identity(record, contract), theirs)
    const expires = Math.min(this.clock() + TOP_UP_WINDOW_SEC, bondParams(contract.agreement).deadline)
    this.write(record, 'approve', proposal.id, { contract: { ...signature, fallback: mine, caps: this.caps(), expires } })
  }

  private async advertiseCaps(record: TradeRecord, _trade: Trade) {
    const mine = this.publicKey(record.tradeKeyName)
    if (advertisesTopUp(this.messages(record), mine)) return
    const accept = this.messages(record).find((message) => message.type === 'accept' && message.re === record.id)
    if (!accept) return
    this.write(record, 'lock', accept.id, { contract: { step: 'caps', caps: this.caps() } })
  }

  /** After the buyer lists coins, the seller signs only the contract input. The buyer still has to tap to complete. */
  private async continueTopUp(record: TradeRecord, trade: Trade, status: Extract<ContractStatus, { kind: 'locked' }>) {
    if (record.role !== 'seller' || trade.unknownTerms) return
    if (!this.topUpSupported(record, trade)) return
    const proposal = trade.proposals.find((item) => item.action.kind === 'amend' && item.action.topUp && !item.rejected)
    if (!proposal || proposal.action.kind !== 'amend') return
    const tapped = proposal.from === 'seller' || record.sent.some((sent) => {
      const message = messageOf(sent)
      return message.type === 'approve' && message.re === proposal.id
    })
    if (!tapped) return
    if (this.sellerTopUpSignature(record, proposal)) return
    const share = this.topUpShare(record, proposal)
    const buyerFallback = this.buyerTopUpFallback(record, proposal)
    if (!share || !buyerFallback) return
    const { contract, coin } = this.locked(record, trade, status)
    const plan = await this.topUpPlan(record, proposal, contract, coin, share)
    const theirs = assertPeerFallback(plan.fallback, buyerFallback, 'buyer')
    const mine = await this.keepFallback(record, plan.fallback, theirs)
    const signature = await signSellerTopUp(plan, this.identity(record, contract), theirs)
    const accept = this.messages(record).find((message) => message.type === 'accept' && message.re === record.id)
    if (!accept) return
    const expires = Math.min(this.clock() + TOP_UP_WINDOW_SEC, bondParams(contract.agreement).deadline)
    this.write(record, 'lock', accept.id, { contract: { step: 'topup-sign', proposal: proposal.id, caps: this.caps(), fallback: mine, expires, ...signature } })
  }

  private topUpShare(record: TradeRecord, proposal: Proposal): { coins: SerializedFundingCoin[]; change: string } | null {
    const bodies = [
      proposal.message.body.contract,
      ...this.messages(record).filter((message) => message.re === proposal.id).map((message) => message.body.contract),
    ]
    for (const data of bodies) {
      if (!isObject(data) || !Array.isArray(data.coins) || typeof data.change !== 'string') continue
      if (data.coins.length === 0 || data.coins.length > MAX_COINS) throw new Error('The coins of the other device are not valid')
      return { coins: data.coins as SerializedFundingCoin[], change: data.change }
    }
    return null
  }

  private buyerTopUpFallback(record: TradeRecord, proposal: Proposal): unknown {
    if (proposal.from === 'buyer') return (proposal.message.body.contract as { fallback?: unknown } | undefined)?.fallback
    const approve = this.messages(record).find((message) => message.type === 'approve' && message.re === proposal.id)
    return (approve?.body.contract as { fallback?: unknown } | undefined)?.fallback
  }

  private sellerTopUpFallback(record: TradeRecord, proposal: Proposal): unknown {
    if (proposal.from === 'seller') {
      const signed = this.messages(record).find((message) => message.type === 'lock' && isObject(message.body.contract) && message.body.contract.step === 'topup-sign' && message.body.contract.proposal === proposal.id)
      if (signed) return (signed.body.contract as { fallback?: unknown }).fallback
    }
    const approve = this.messages(record).find((message) => message.type === 'approve' && message.re === proposal.id)
    return (approve?.body.contract as { fallback?: unknown } | undefined)?.fallback
      ?? (proposal.from === 'seller' ? (proposal.message.body.contract as { fallback?: unknown } | undefined)?.fallback : undefined)
  }

  private sellerTopUpMessage(record: TradeRecord, proposal: Proposal) {
    const approve = this.messages(record).find((message) => message.type === 'approve' && message.re === proposal.id)
    const fromApprove = approve?.body.contract
    if (approve && isObject(fromApprove) && typeof fromApprove.tx === 'string') return approve
    return this.messages(record).find((message) => message.type === 'lock' && isObject(message.body.contract) && message.body.contract.step === 'topup-sign' && message.body.contract.proposal === proposal.id)
  }

  private sellerTopUpSignature(record: TradeRecord, proposal: Proposal): unknown {
    return this.sellerTopUpMessage(record, proposal)?.body.contract
  }

  private async pickTopUpShare(record: TradeRecord, next: Agreement, topUp: number) {
    const coins = await this.pickTopUpCoins(record, next, topUp, true)
    const live = await this.limit(this.service(next).liveCoins(coins))
    const change = await this.parts.wallet.address()
    return { coins: coins.map(serializeFundingCoin), change, live: { coins: live, change } }
  }

  private async pickTopUpCoins(record: TradeRecord, next: Agreement, topUp: number, reserve: boolean): Promise<FundingCoin[]> {
    const until = bondParams(next).deadline + EXPIRY_MARGIN_SEC
    const taken = reservedCoins([...(await this.parts.store.trades()).filter(({ id }) => id !== record.id), record])
    const pick = async () => {
      const coins = await this.limit(this.parts.wallet.coins(until), 4 * CALL_LIMIT_MS)
      const free = coins.filter((coin) => !taken.has(coinKey(coin)))
      try {
        return selectCoveringCoins(free, topUp, DUST_SATS)
      } catch (error) {
        const reserved = coins.filter((coin) => taken.has(coinKey(coin))).reduce((sum, coin) => sum + coin.value, 0)
        const found = free.reduce((sum, coin) => sum + coin.value, 0)
        if (reserved > 0 && found < topUp) {
          throw new Error(`Need ${topUp} sats to fund escrow, found ${found}. ${reserved} sats are reserved for a pending top-up or lock.`)
        }
        throw error
      }
    }
    await this.readyCoins(bondParams(next).deadline, topUp)
    let coins = await pick()
    try {
      await this.assertCoinsOutlive(bondParams(next).deadline, coins)
    } catch (error) {
      if (!this.parts.wallet.renew) throw error
      await this.parts.wallet.renew(until)
      coins = await pick()
      await this.assertCoinsOutlive(bondParams(next).deadline, coins)
    }
    if (coins.length > MAX_COINS) throw new Error('This wallet has too many small coins. Combine them first')
    void reserve
    return coins
  }

  private async topUpPlan(
    record: TradeRecord, proposal: Proposal, contract: BondContract, coin: LiveOutpoint,
    share = this.topUpShare(record, proposal),
  ): Promise<AmendPlan> {
    if (proposal.action.kind !== 'amend') throw new Error('This proposal is not a top-up')
    if (!share) throw new Error('The buyer coins are not there yet')
    const liveCoins = await this.limit(this.service(contract.agreement).liveCoins(share.coins.map(deserializeFundingCoin)))
    return buildAmend(contract, buildBondContract(proposal.action.next), coin, await this.live(contract.agreement), { coins: liveCoins, change: share.change })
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
      this.write(record, 'lock', base, { contract: { step: 'fallback', attempt: attempt.n, caps: this.caps(), ...(await signFallback(plan.fallback, this.identity(record, plan.contract))) } })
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
      this.write(record, 'lock', base, { contract: { step: 'sign', attempt: attempt.n, caps: this.caps(), ...signature } })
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

  /** One coins task at a time, including a nested call from a lock that already holds the lock. */
  private async withCoins<T>(task: () => Promise<T>): Promise<T> {
    if (this.holdingCoins) return task()
    return this.parts.store.exclusive('coins', async () => {
      this.holdingCoins = true
      try {
        return await task()
      } finally {
        this.holdingCoins = false
      }
    })
  }

  /** Renew coins that would expire before the fallback is safe, or refuse before any lock. */
  private async readyCoins(deadline: number, amount: number, requireFunds = true): Promise<void> {
    return this.withCoins(() => this.readyCoinsUnlocked(deadline, amount, requireFunds))
  }

  private async readyCoinsUnlocked(deadline: number, amount: number, requireFunds = true): Promise<void> {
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
      if (total >= amount) {
        try {
          const live = await this.limit(this.parts.service(operator).liveCoins(all))
          throw new Error(offerDeadlineError(deadline, earliestExpiry(live)) ?? 'The operator does not show when these coins expire')
        } catch (caught) {
          if (caught instanceof Error && /Latest possible deadline|does not show when these coins expire/.test(caught.message)) throw caught
          throw new Error(offerDeadlineError(deadline, null) ?? 'The operator does not show when these coins expire')
        }
      }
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
    return this.withCoins(async () => {
      if (await store.flag('refresh')) throw new Error('The coins of this wallet must move first, because this wallet comes from a backup')
      // This record is newer than the one in the store.
      const taken = reservedCoins([...(await store.trades()).filter(({ id }) => id !== record.id), record])
      await this.readyCoinsUnlocked(bondParams(terms).deadline, lockAmounts(terms)[record.role])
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
      this.write(record, 'lock', base, { contract: { step: 'coins', attempt: n, coins: attempt.coins, change: await wallet.address(), caps: this.caps() } })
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
    if (status.kind !== 'locked' && status.kind !== 'published' && status.kind !== 'spent') return false
    const txid = status.kind === 'spent' ? status.txid : status.coin.txid
    // A payout already on Bitcoin is not an Arkade output. Do not ask the operator for its exit copy. The trade can close.
    // A payout inside Arkade needs the copy, also when the operator is away: a closed trade is not defended.
    if (status.kind === 'spent') {
      const seen = txid && exit?.bitcoin ? await this.chainStatus(exit.bitcoin, txid).catch(() => null) : null
      if (seen?.confirmed) return true
    }
    // Never replace the exit copy with the copy of an older output.
    if (record.exit && this.olderOutput(record, txid)) return true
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
      if (exit?.fees && !(await this.canDefend())) {
        const plan = this.exitPlan(record)
        if (plan && (await this.attackSeen(plan, exit.bitcoin))) {
          this.setFault(record, 'This device cannot defend: the fee wallet has no confirmed coins', 'bitcoin')
          record.slowAt = now + SLOW
          return false
        }
        return true
      }
      const step = await this.defend(record)
      if (step && step.kind !== 'quiet') {
        record.slowAt = now + (step.kind === 'costly' ? FEE_RETRY : SOON)
        this.setFault(record, step.kind === 'costly'
          ? `The defense costs ${step.sats} sats, more than the limit allows`
          : `An older transaction of this trade is on Bitcoin (${step.kind})`, 'bitcoin')
        return false
      }
      // With a fee wallet, this device defends the trade itself, until nothing can come back.
      return !exit?.fees || exitIsOver(record.exit!, exit.bitcoin)
    } catch (error) {
      if (error instanceof FeeTooLow) {
        this.setFault(record, 'Bitcoin refused the fee of a protection step. This device raises it up to the limit.', 'bitcoin', error)
        record.slowAt = now + FEE_RETRY
        return false
      }
      const message = text(error)
      const call = /operator did not show|indexer|virtual/i.test(message) ? 'indexer'
        : /bitcoin|batch|explorer|not confirmed on Bitcoin/i.test(message) ? 'bitcoin'
        : 'saveExit'
      this.setFault(record, `The safety copy is not complete: ${message}`, call, error)
      record.slowAt = now + SLOW
      return false
    }
  }

  /** True when an older contract output or a checkpoint of this plan is on Bitcoin. A network fault throws. */
  private async attackSeen(plan: ExitPlan, bitcoin: Bitcoin): Promise<boolean> {
    const look = async (txid: string) => {
      try {
        return await bitcoin.getTxStatus(txid)
      } catch (error) {
        if ((error as { status?: number }).status === 404) return null
        throw error
      }
    }
    for (const txid of plan.replaced) if (await look(txid)) return true
    for (const { txid } of plan.copy.txs) if (await look(txid)) return true
    return false
  }

  /** True when `txid` is an older contract output than the exit copy this device already keeps. */
  private olderOutput(record: TradeRecord, txid: string): boolean {
    if (!record.exit || record.exit.tip.txid === txid) return false
    const tips = record.attempts.map(({ txid: id }) => id).filter((id): id is string => Boolean(id))
    const next = tips.indexOf(txid)
    const kept = tips.indexOf(record.exit.tip.txid)
    if (next >= 0 && kept < 0) return true
    return next >= 0 && kept >= 0 && next < kept
  }

  private raiseWallet(record: TradeRecord, value: number, share: number) {
    const { exit } = this.parts
    return {
      bumpAnchor: (hex: string, rate: number) => exit!.fees!.bumpAnchor(hex, rate),
      paid: this.paidFees(record, value, share),
    }
  }

  private async defend(record: TradeRecord): Promise<ExitStep | null> {
    const { exit } = this.parts
    const plan = this.exitPlan(record)
    if (!exit?.fees || !plan) return null
    const maxFee = await this.feeLimit(record, plan.value, DEFENSE_FEE_SHARE)
    return defendWithRaise({
      plan, bitcoin: exit.bitcoin, fees: this.raiseWallet(record, plan.value, DEFENSE_FEE_SHARE),
      state: record, now: this.clock(), maxFee, feeRate: () => exit.bitcoin.getFeeRate(),
    })
  }

  /** Sign a payout only for a confirmed output, and only for one allocation of that output. Save first. */
  private async signBitcoinPayout(record: TradeRecord, contract: BondContract, coin: LiveOutpoint, allocation: Allocation): Promise<string> {
    const bitcoin = this.parts.exit?.bitcoin
    if (!bitcoin) throw new Error('This device cannot read Bitcoin')
    const seen = await this.chainStatus(bitcoin, coin.txid)
    if (!seen?.confirmed) throw new Error('Sign a payout only after the contract output is confirmed on Bitcoin')
    if (signedOtherAllocation(record.signedPayout, coin.txid, allocation)) {
      throw new Error('This device already signed a different payout for this output')
    }
    const tx = buildPayoutTx(contract, coin, allocation)
    record.signedPayout = { output: coin.txid, buyer: allocation.buyer, seller: allocation.seller }
    await this.save(record)
    return signPayout(tx, this.identity(record, contract))
  }

  private async completeBitcoinPayout(record: TradeRecord, proposal: Proposal, contract: BondContract, coin: LiveOutpoint, data: unknown) {
    if (proposal.action.kind !== 'settle') throw new Error('This proposal is not a payout')
    const expected = buildPayoutTx(contract, coin, proposal.action.allocation)
    const peer = assertPeerPayout(expected, data, contract.signers[peerOf(record.role)])
    const mine = await this.signBitcoinPayout(record, contract, coin, proposal.action.allocation)
    // The other party can broadcast only if it holds this signature too.
    if (proposal.from !== record.role && !record.sent.map(messageOf).some((m) => m.type === 'approve' && m.re === proposal.id)) {
      this.write(record, 'approve', proposal.id, { contract: { tx: mine } })
    }
    await this.save(record)
    await this.flushCopies(record)
    await this.broadcastPayout(record, contract, coin, proposal.action.allocation, [peer, mine])
  }

  /** Broadcast a payout that both parties signed, after `exitDelay`, if the fee wallet can pay. */
  private async broadcastPayout(record: TradeRecord, contract: BondContract, coin: LiveOutpoint, allocation: Allocation, parts: string[]) {
    const { exit } = this.parts
    if (!exit?.fees || !(await this.canDefend())) {
      this.setFault(record, 'The payout is not sent: the fee wallet has no confirmed coins. Top up the fee wallet.', 'bitcoin')
      return
    }
    const seen = await this.chainStatus(exit.bitcoin, coin.txid)
    if (!seen?.confirmed) return
    const delay = Number(contract.exitDelay.value)
    if (!(await payoutIsOpen(seen, delay, exit.bitcoin))) return
    const finalized = finalizePayout(buildPayoutTx(contract, coin, allocation), contract, parts)
    const maxFee = await this.feeLimit(record, contract.total, PAYOUT_FEE_SHARE)
    const copy = { v: 1 as const, tip: { txid: finalized.id, vout: 0 }, txs: [{ txid: finalized.id, hex: finalized.hex }] }
    const step = await raiseStep({
      run: (fees, options) => publishExit(copy, exit.bitcoin, fees, options),
      fees: this.raiseWallet(record, contract.total, PAYOUT_FEE_SHARE),
      state: record, now: this.clock(), maxFee, feeRate: () => exit.bitcoin.getFeeRate(),
    })
    if (step.kind === 'costly') this.setFault(record, 'The payout is not sent: the fee is above your cap. Raise the cap.', 'bitcoin')
  }

  /** After publish: send a signed payout, or the fallback if no payout can go out. */
  private async finishPublished(record: TradeRecord, trade: Trade, status: Extract<ContractStatus, { kind: 'published' }>) {
    const signed = trade.proposals.find((proposal) => proposal.action.kind === 'settle' && !proposal.rejected && (proposal.approved || proposal.from !== record.role && proposal.message.body.contract))
    if (signed && signed.action.kind === 'settle') {
      const data = signed.from === record.role
        ? record.received.find((m) => m.type === 'approve' && m.re === signed.id)?.body.contract
        : signed.message.body.contract
      const mine = record.sent.map(messageOf).find((m) => (m.type === 'approve' && m.re === signed.id) || (m.type === 'propose' && m.id === signed.id))?.body.contract
      if (data && mine) {
        const parts = [(data as { tx: string }).tx, (mine as { tx: string }).tx]
        let valid = false
        try {
          finalizePayout(buildPayoutTx(status.contract, status.coin, signed.action.allocation), status.contract, parts)
          valid = true
        } catch (error) {
          // Data that is not valid is ignored. The fallback can still go out.
          this.setFault(record, text(error), 'bitcoin', error)
        }
        if (valid) {
          // Both traders agreed to this payout, and it stays valid. The fallback pays neither trader, so it is never better than
          // waiting, however long a fee spike or a network fault lasts. The next look tries the payout again.
          await this.broadcastPayout(record, status.contract, status.coin, signed.action.allocation, parts).catch(() => {
            // A valid payout stays signed. The next look tries it again. The fallback is not sent.
            this.setFault(record, 'The payout is not sent: the send was rejected. Wait, and this device will try again.', 'bitcoin')
          })
          return
        }
      }
    }
    const now = this.clock()
    if (now <= bondParams(status.contract.agreement).deadline) return
    await this.publishFallback(record)
  }

  /** Send the next transaction of the path. Wait for each to confirm. Resume after a restart. */
  private async continueLeave(record: TradeRecord) {
    const { exit } = this.parts
    if (!record.leaving) return
    if (seenPlace(record.place.kind) === 'spent') {
      // The funds are paid inside Arkade. The old output must not go to Bitcoin now.
      delete record.leaving
      return
    }
    if (record.place.kind !== 'locked' && record.place.kind !== 'published') return
    if (!exit?.fees || !record.exit) {
      this.setFault(record, 'This device cannot publish on Bitcoin', 'bitcoin')
      return
    }
    if (record.exit.tip.txid !== record.place.txid) {
      // After a change of the terms, the copy of the old output is a cancelled state. `protect` gets the new copy.
      this.setFault(record, 'This device does not have the copy of the newest contract output. It will not publish the old output. After the deadline, the fallback needs the copy of the newest output.', 'saveExit')
      record.lookAt = 0
      return
    }
    if (!(await this.canDefend())) {
      this.setFault(record, 'The fee wallet has no confirmed coins', 'bitcoin')
      return
    }
    const plan = this.exitPlan(record)
    if (!plan) {
      this.setFault(record, 'This device has no exit copy', 'saveExit')
      return
    }
    // The automatic publish pays neither trader, so it stays inside the fallback limit.
    // A leave the user confirmed keeps the defense limit.
    const share = record.leaving.operatorGone ? DEFENSE_FEE_SHARE : FALLBACK_FEE_SHARE
    const maxFee = await this.feeLimit(record, plan.value, share)
    try {
      const step = await raiseStep({
        run: (fees, options) => publishExit(plan.copy, exit.bitcoin, fees, options),
        fees: this.raiseWallet(record, plan.value, share),
        state: record, now: this.clock(), maxFee, feeRate: () => exit.bitcoin.getFeeRate(),
      })
      if (step.kind === 'costly') {
        this.setFault(record, `Publishing on Bitcoin costs ${step.sats} sats, more than the limit allows. Ask the user before spending more.`, 'bitcoin')
        return
      }
      if (step.kind === 'done') delete record.leaving
      else record.lookAt = 0
    } catch (error) {
      if (error instanceof FeeTooLow) {
        this.setFault(record, 'Bitcoin refused the fee of a publish step. This device raises it up to the limit.', 'bitcoin')
        record.lookAt = this.clock() + FEE_RETRY
        return
      }
      this.setFault(record, `Publishing on Bitcoin is not complete: ${text(error)}`, 'bitcoin', error)
    }
  }

  private async publishFallback(record: TradeRecord) {
    const { exit } = this.parts
    const plan = this.exitPlan(record)
    if (!exit?.fees || !plan?.fallback) return
    const maxFee = await this.feeLimit(record, plan.value, FALLBACK_FEE_SHARE)
    const step = await raiseStep({
      run: (fees, options) => exitToFallback(plan, exit.bitcoin, fees, options),
      fees: this.raiseWallet(record, plan.value, FALLBACK_FEE_SHARE),
      state: record, now: this.clock(), maxFee, feeRate: () => exit.bitcoin.getFeeRate(),
    })
    if (step.kind === 'costly') this.setFault(record, `The fallback costs ${step.sats} sats, more than the limit allows. Ask the user before spending more.`, 'bitcoin')
  }

  /** Save first, and count the day limit first, so a stop never pays more than the record shows. */
  private paidFees(record: TradeRecord, value: number, share: number) {
    return {
      load: async () => ({ ...record.fees }),
      save: async (fees: Record<string, number>) => {
        await this.parts.store.exclusive('fees', async () => {
          const total = (all: Record<string, number>) => Object.values(all).reduce((sum, sats) => sum + sats, 0)
          const fresh = (await this.parts.store.trade(record.id)) ?? record
          const sats = total(fees) - total(fresh.fees)
          if (sats > 0) {
            const today = (await this.parts.store.feeSpends()).filter(({ at }) => at > this.clock() - FEE_DAY).reduce((sum, { sats: paid }) => sum + paid, 0)
            const max = defenseMaxFee(value, total(fresh.fees), this.parts.dayFees ?? 50_000, today, share)
            if (total(fresh.fees) + sats > max) throw new Error('The fee is more than the limit allows')
            await this.addDaySpend(sats)
          } else if (sats < 0) await this.addDaySpend(sats)
          record.fees = { ...fees }
          await this.save(record)
        })
      },
    }
  }

  private async feeLimit(record: TradeRecord, value: number, share: number) {
    const spent = Object.values(record.fees).reduce((sum, sats) => sum + sats, 0)
    const today = (await this.parts.store.feeSpends()).filter(({ at }) => at > this.clock() - FEE_DAY).reduce((sum, { sats }) => sum + sats, 0)
    return defenseMaxFee(value, spent, this.parts.dayFees ?? 50_000, today, share)
  }

  /** A refused fee comes back in the same second, so both sums belong to one entry. */
  private async addDaySpend(sats: number) {
    const at = this.clock()
    const recent = (await this.parts.store.feeSpends()).filter((spend) => spend.at > at - FEE_DAY)
    const others = recent.filter((spend) => spend.at !== at)
    const sum = recent.filter((spend) => spend.at === at).reduce((all, spend) => all + spend.sats, sats)
    await this.parts.store.saveFeeSpends(sum === 0 ? others : [...others, { at, sats: sum }])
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
    // Marks a restore that actually started, so a half-started flag from an older build can be cleared.
    await store.setFlag('restorePayload', true)
    this.fullCatchUp = true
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

  /** True once after a restore starts or copies make a trade. `runDesk` then asks the relays with no start time. */
  takeFullCatchUp(): boolean {
    const next = this.fullCatchUp
    this.fullCatchUp = false
    return next
  }

  /** Copies are read only until the restore has them. After this, a normal device ignores its own copies. */
  async endRestore(): Promise<void> {
    await this.applyHeld()
    this.fullCatchUp = false
    await this.parts.store.setFlag('restoring', false)
    await this.parts.store.setFlag('restorePayload', false)
  }

  /**
   * Leave restore mode. If no restored trade was added, also drop the coin refresh
   * that restore sets, so a restore that never started does not move the wallet.
   */
  async cancelRestore(): Promise<void> {
    const { store } = this.parts
    await this.endRestore()
    const trades = await store.trades()
    if (!trades.some((record) => record.restored)) await store.setFlag('refresh', false)
  }

  /**
   * An older build could leave `restoring` set without a restore that actually started.
   * Clear that when no restored trade is here. A restore that already imported a trade stays.
   */
  async clearHalfStartedRestore(): Promise<void> {
    const { store } = this.parts
    if (!(await store.flag('restoring'))) return
    if (await store.flag('restorePayload')) return
    const trades = await store.trades()
    if (trades.some((record) => record.restored)) {
      await store.setFlag('restorePayload', true)
      return
    }
    await this.cancelRestore()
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
