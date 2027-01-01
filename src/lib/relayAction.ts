import { isTradeControlType } from '../protocol/tradeSyncPolicy'
import { peerAckedSeq } from '../protocol/tradeRuntime'
import type { StoredTrade } from '../types'

export type RelayActionPhase = 'sending' | 'sent' | 'failed'

export interface RelayActionStatus {
  tradeId: string
  type: string
  rumorId: string
  ok: number
  total: number
  phase: RelayActionPhase
}

export interface PublishRelayObserver {
  onRelay?: (relay: string, ok: boolean) => void
}

const ACTION_NOUNS: Record<string, string> = {
  'trade.offer': 'offer',
  'trade.accept': 'accept',
  'trade.decline': 'reject',
  'trade.withdraw': 'withdraw',
  'trade.release': 'release',
  'trade.split_propose': 'term change',
  'trade.split_accept': 'term change',
  'trade.split_decline': 'term change',
  'trade.cancel_request': 'term change',
  'trade.cancel_approve': 'term change',
  'trade.cancel_decline': 'term change',
  offer: 'offer',
  accept: 'accept',
  reject: 'reject',
  propose: 'proposal',
  approve: 'approval',
  lock: 'lock',
  'chat/1/text': 'message',
}

/** v0.3 publish returns after two relays accept, or after one accept and the grace period. */
export function v03ActionPhase(ok: number, returned: boolean): RelayActionPhase {
  if (!returned) return 'sending'
  return ok > 0 ? 'sent' : 'failed'
}

export function relayActionNoun(type: string): string {
  return ACTION_NOUNS[type] ?? 'update'
}

export function isTrackedTradeAction(type: string): boolean {
  return type in ACTION_NOUNS
}

export function sendingActionCopy(type: string, ok: number, total: number): string {
  return `Sending ${relayActionNoun(type)}… ${ok} of ${total} relays confirmed`
}

export function failedActionCopy(type: string): string {
  return `No relay confirmed this ${relayActionNoun(type)}.`
}

export function sentActionCopy(type: string, ok: number, total: number): string {
  return `${capitalize(relayActionNoun(type))} sent to ${ok} of ${total} relays.`
}

function capitalize(value: string): string {
  return value ? value[0]!.toUpperCase() + value.slice(1) : value
}

export function tradeEventSeenByPeer(
  stored: StoredTrade,
  localTradePubkey: string,
  rumorId: string,
): boolean {
  const mine = (stored.events ?? []).find((event) => event.rumorId === rumorId)
  if (!mine || !localTradePubkey) return false
  if (peerAckedSeq(stored, localTradePubkey) >= mine.envelope.seq) return true
  return (stored.events ?? []).some((event) => {
    if (event.authorTradePubkey === localTradePubkey) return false
    if (isTradeControlType(event.envelope.type) && event.envelope.type !== 'trade.ack') return false
    return event.envelope.seq > 0 && (event.createdAt > mine.createdAt || event.envelope.ackSeq >= mine.envelope.seq)
  })
}

export function tradeEventTick(
  stored: StoredTrade,
  localTradePubkey: string,
  rumorId: string,
  delivered: boolean,
): 'sent' | 'seen' | null {
  if (!delivered) return null
  return tradeEventSeenByPeer(stored, localTradePubkey, rumorId) ? 'seen' : 'sent'
}
