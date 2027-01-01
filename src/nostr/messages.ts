import { unwrapEvent as unwrapNip17, wrapEvent } from 'nostr-tools/nip17'
import { getEventHash, type Event as NostrEvent } from 'nostr-tools/pure'
import { hexToBytes } from '../lib/bytes'
import { isHandshake, type HandshakePayload } from '../protocol/handshake'
import { GIFT_WRAP_KIND, RUMOR_KIND } from '../protocol/constants'
import { isTradeEnvelope, type TradeEnvelope } from '../protocol/tradeEnvelope'
import { stampTradeEnvelopeNetwork, tradeEnvelopeAcceptedOnNetwork } from '../protocol/networkIsolation'
import { isSettlementWrapPayload, type SettlementWrapPayload } from '../ark/settlement'
import type { Session } from '../types'
import { Nip44UnavailableError } from './auth'

export interface WrappedHandshake {
  payload: HandshakePayload
  rumor: unknown
  wrap: NostrEvent
  wrapForSender: NostrEvent
}

export interface UnwrappedTradeRumor {
  rumor: {
    id: string
    pubkey: string
    created_at: number
    kind: number
    tags: string[][]
    content: string
  }
  payload: TradeEnvelope
}

/** `nostr-tools` checks the seal signature and author. The rumor id is still self-reported, so check it here. */
function unwrapEvent(wrap: NostrEvent, recipientSecret: Uint8Array) {
  const rumor = unwrapNip17(wrap, recipientSecret)
  if (rumor.id !== getEventHash(rumor)) throw new Error('Rumor id does not match its content')
  return rumor
}

export function wrapHandshake(
  senderSecretHex: string,
  recipientPubkey: string,
  senderPubkey: string,
  payload: HandshakePayload,
): WrappedHandshake {
  const sender = hexToBytes(senderSecretHex)
  const message = JSON.stringify(payload)
  const createdAt = Math.floor(Date.now() / 1000)
  const wrap = wrapEvent(sender, { publicKey: recipientPubkey }, message, undefined, undefined, createdAt)
  const wrapForSender = wrapEvent(sender, { publicKey: senderPubkey }, message, undefined, undefined, createdAt)
  const rumor = unwrapEvent(wrapForSender, sender)
  return { payload, rumor, wrap, wrapForSender }
}

export function unwrapHandshake(wrap: NostrEvent, recipientSecretHex: string): HandshakePayload {
  const rumor = unwrapEvent(wrap, hexToBytes(recipientSecretHex))
  const parsed = JSON.parse(rumor.content) as unknown
  if (!isHandshake(parsed)) throw new Error('Not a BFire handshake payload')
  return parsed
}

export function tradeRumorTemplate(
  senderTradePubkey: string,
  recipientTradePubkey: string,
  payload: TradeEnvelope,
  createdAt: number,
) {
  const rumor = {
    kind: RUMOR_KIND,
    created_at: createdAt,
    tags: [
      ['p', recipientTradePubkey],
      ['t', 'bfire'],
      ['bfire', payload.type],
      ['trade', payload.tradeId],
    ],
    content: JSON.stringify(payload),
    pubkey: senderTradePubkey,
  }
  return { ...rumor, id: getEventHash(rumor) }
}

export function wrapTradePayloadWithSecret(
  senderSecretHex: string,
  recipientPubkey: string,
  payload: TradeEnvelope,
  createdAt = Math.floor(Date.now() / 1000),
): NostrEvent {
  const sender = hexToBytes(senderSecretHex)
  return wrapEvent(
    sender,
    { publicKey: recipientPubkey },
    JSON.stringify(stampTradeEnvelopeNetwork(payload as unknown as Record<string, unknown>)),
    undefined,
    undefined,
    createdAt,
  )
}

export function unwrapTradePayloadWithSecret(wrap: NostrEvent, recipientSecretHex: string): UnwrappedTradeRumor {
  const rumor = unwrapEvent(wrap, hexToBytes(recipientSecretHex))
  const parsed = JSON.parse(rumor.content) as unknown
  if (!isTradeEnvelope(parsed)) throw new Error('Not a BFire trade envelope')
  if (!tradeEnvelopeAcceptedOnNetwork(parsed as TradeEnvelope & { network?: unknown }, null)) {
    throw new Error('This trade message is for a different network')
  }
  return { rumor, payload: parsed }
}

function requireTradeSecret(session: Session): string {
  if (!session.tradeSecretHex) throw new Error('Unlock the BFire vault before sending trade messages.')
  return session.tradeSecretHex
}

export async function wrapTradePayload(
  session: Session,
  recipientTradePubkey: string,
  payload: TradeEnvelope,
  createdAt?: number,
): Promise<NostrEvent> {
  return wrapTradePayloadWithSecret(requireTradeSecret(session), recipientTradePubkey, payload, createdAt)
}

export async function unwrapTradePayload(session: Session, wrap: NostrEvent): Promise<UnwrappedTradeRumor> {
  if (wrap.kind !== GIFT_WRAP_KIND) throw new Error('Not a NIP-17 gift wrap')
  return unwrapTradePayloadWithSecret(wrap, requireTradeSecret(session))
}

export function wrapSettlementPayloadWithSecret(
  senderSecretHex: string,
  recipientPubkey: string,
  payload: SettlementWrapPayload,
  createdAt = Math.floor(Date.now() / 1000),
): NostrEvent {
  const sender = hexToBytes(senderSecretHex)
  return wrapEvent(sender, { publicKey: recipientPubkey }, JSON.stringify(payload), undefined, undefined, createdAt)
}

export function unwrapSettlementPayloadWithSecret(
  wrap: NostrEvent,
  recipientSecretHex: string,
): { rumor: UnwrappedTradeRumor['rumor']; payload: SettlementWrapPayload } {
  const rumor = unwrapEvent(wrap, hexToBytes(recipientSecretHex))
  const parsed = JSON.parse(rumor.content) as unknown
  if (!isSettlementWrapPayload(parsed)) throw new Error('Not a BFire settlement wrap')
  return { rumor, payload: parsed }
}

export async function wrapSettlementPayload(
  session: Session,
  recipientTradePubkey: string,
  payload: SettlementWrapPayload,
): Promise<NostrEvent> {
  return wrapSettlementPayloadWithSecret(requireTradeSecret(session), recipientTradePubkey, payload)
}

export async function unwrapSettlementPayload(
  session: Session,
  wrap: NostrEvent,
): Promise<{ rumor: UnwrappedTradeRumor['rumor']; payload: SettlementWrapPayload }> {
  if (wrap.kind !== GIFT_WRAP_KIND) throw new Error('Not a NIP-17 gift wrap')
  return unwrapSettlementPayloadWithSecret(wrap, requireTradeSecret(session))
}

export { Nip44UnavailableError }
