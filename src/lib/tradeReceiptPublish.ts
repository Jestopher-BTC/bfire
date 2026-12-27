import { sessionUsesLocalKey } from '../nostr/auth'
import { publishReceipt } from '../nostr/reputation'
import { invalidateReputationSnapshots } from '../nostr/reputationCache'
import { roleForStoredTrade } from '../protocol/tradeSync'
import { computeTermsHash, termsFromListing } from '../protocol/tradeEnvelope'
import type { ReceiptOutcome, TradeRole } from '../protocol/reputation'
import type { Session, StoredTrade } from '../types'
import { diagLog } from './diagLog'
import { loadJson, saveJson, STORAGE_KEYS } from './storage'

const HEX64 = /^[0-9a-f]{64}$/i
const inFlight = new Set<string>()
const publishedListeners = new Set<() => void>()

export interface LiveReceiptPublishInput {
  stored: StoredTrade
  session: Session | null
  sandbox?: boolean
  relays?: string[]
  autoSignOnly?: boolean
  onStatus?: (message: string) => void
}

export interface LiveReceiptPublishResult {
  published: boolean
  skipped?: string
  eventId?: string
}

function receiptPublishKey(tradeId: string, authorPubkey: string): string {
  return `${tradeId}:${authorPubkey.toLowerCase()}`
}

function publishedReceiptKeys(): string[] {
  return loadJson<string[]>(STORAGE_KEYS.publishedReceipts, [])
}

function notifyPublishedReceipts(): void {
  for (const listener of publishedListeners) listener()
}

export function subscribePublishedReceipts(listener: () => void): () => void {
  publishedListeners.add(listener)
  return () => {
    publishedListeners.delete(listener)
  }
}

export function hasPublishedTradeReceipt(tradeId: string, authorPubkey: string): boolean {
  return publishedReceiptKeys().includes(receiptPublishKey(tradeId, authorPubkey))
}

export function rememberPublishedTradeReceipt(tradeId: string, authorPubkey: string): void {
  const key = receiptPublishKey(tradeId, authorPubkey)
  const next = [...publishedReceiptKeys().filter((item) => item !== key), key].slice(-400)
  saveJson(STORAGE_KEYS.publishedReceipts, next)
  notifyPublishedReceipts()
}

export function resetPublishedTradeReceiptsForTests(): void {
  inFlight.clear()
  saveJson(STORAGE_KEYS.publishedReceipts, [])
  notifyPublishedReceipts()
}

export function confirmedSettlementTxid(stored: StoredTrade): string | null {
  const txid = (stored.trade.settleArkTxid || stored.settlement?.arkTxid || '').trim()
  return HEX64.test(txid) ? txid.toLowerCase() : null
}

export function receiptOutcomeForSettledTrade(stored: StoredTrade): Extract<ReceiptOutcome, 'closed' | 'partial'> | null {
  if (stored.trade.stage === 'partial') return 'partial'
  if (stored.trade.stage === 'closed') return 'closed'
  return null
}

export function receiptTermsHash(stored: StoredTrade): string | null {
  const existing = stored.trade.termsHash?.trim().toLowerCase() ?? ''
  if (HEX64.test(existing)) return existing
  const computed = computeTermsHash(termsFromListing(stored.trade.listing, stored.trade.timeoutAt ?? 0)).toLowerCase()
  return HEX64.test(computed) ? computed : null
}

export function receiptCounterpartyPubkey(stored: StoredTrade, role: TradeRole): string | null {
  const pubkey = (role === 'buyer' ? stored.trade.listing.pubkey : stored.actors.buyerPubkey).trim().toLowerCase()
  return HEX64.test(pubkey) ? pubkey : null
}

export function liveReceiptSkipReason(input: LiveReceiptPublishInput): string | null {
  const { stored, session } = input
  if (!session?.pubkey) return 'no session'
  if (input.sandbox || stored.demo || stored.trade.sandbox) return 'practice trade'
  if (stored.trade.listing.sample) return 'sample listing'
  if (stored.trade.listing.reputationAttached === false) return 'anonymous listing'
  if (stored.trade.stage === 'canceled' || stored.trade.stage === 'forfeit') return 'not a completed sale'
  if (stored.settlement?.action === 'cancel' || stored.settlement?.action === 'forfeit') return 'not a completed sale'
  if (stored.trade.settlementAction === 'cancel' || stored.trade.settlementAction === 'forfeit') {
    return 'not a completed sale'
  }
  if (!receiptOutcomeForSettledTrade(stored)) return 'settlement not closed or partial'
  if (!confirmedSettlementTxid(stored)) return 'missing confirmed settlement txid'
  const role = roleForStoredTrade(stored, session)
  const counterparty = receiptCounterpartyPubkey(stored, role)
  if (!counterparty) return 'missing counterparty'
  if (counterparty === session.pubkey.toLowerCase()) return 'counterparty matches author'
  if (!receiptTermsHash(stored)) return 'missing terms hash'
  if (input.autoSignOnly && !sessionUsesLocalKey(session)) return 'signer approval required'
  return null
}

export function canPublishLiveTradeReceipt(input: LiveReceiptPublishInput): boolean {
  return liveReceiptSkipReason(input) === null
}

export async function maybePublishLiveTradeReceipt(input: LiveReceiptPublishInput): Promise<LiveReceiptPublishResult> {
  const skip = liveReceiptSkipReason(input)
  if (skip) return { published: false, skipped: skip }
  const session = input.session!
  const stored = input.stored
  const key = receiptPublishKey(stored.id, session.pubkey)
  if (hasPublishedTradeReceipt(stored.id, session.pubkey)) {
    return { published: false, skipped: 'already published' }
  }
  if (inFlight.has(key)) return { published: false, skipped: 'already publishing' }
  inFlight.add(key)
  const role = roleForStoredTrade(stored, session)
  const outcome = receiptOutcomeForSettledTrade(stored)!
  const settlementTxid = confirmedSettlementTxid(stored)!
  const termsHash = receiptTermsHash(stored)!
  const counterpartyPubkey = receiptCounterpartyPubkey(stored, role)!
  try {
    const event = await publishReceipt({
      session,
      tradeId: stored.trade.tradeId || stored.id,
      termsHash,
      counterpartyPubkey,
      role,
      outcome,
      settlementTxid,
      relays: input.relays,
      onStatus: input.onStatus,
    })
    rememberPublishedTradeReceipt(stored.id, session.pubkey)
    invalidateReputationSnapshots([session.pubkey, counterpartyPubkey, stored.trade.listing.pubkey])
    diagLog('nostr', 'receipt-publish', {
      tradeId: stored.id,
      outcome,
      txid: settlementTxid,
      eventId: event.id,
    })
    return { published: true, eventId: event.id }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not publish that trade receipt.'
    diagLog('nostr', 'receipt-publish', { tradeId: stored.id, error: message }, 'warn')
    return { published: false, skipped: message }
  } finally {
    inFlight.delete(key)
  }
}
