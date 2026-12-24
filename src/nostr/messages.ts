import { unwrapEvent, wrapEvent } from 'nostr-tools/nip17'
import { createWrap } from 'nostr-tools/nip59'
import { getEventHash, verifyEvent, type Event as NostrEvent } from 'nostr-tools/pure'
import { hexToBytes } from '../lib/bytes'
import { isHandshake, type HandshakePayload } from '../protocol/handshake'
import { GIFT_WRAP_KIND, RUMOR_KIND, SEAL_KIND } from '../protocol/constants'
import { isTradeSyncPayload, type TradeSyncPayload } from '../protocol/tradeSync'
import type { Session } from '../types'
import {
  Nip44UnavailableError,
  nip44DecryptWithSession,
  nip44EncryptWithSession,
  signEventWithSession,
} from './auth'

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
  payload: TradeSyncPayload
}

function randomNow(): number {
  const now = Math.round(Date.now() / 1000)
  return Math.round(now - Math.random() * 2 * 24 * 60 * 60)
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

function tradeRumorTemplate(senderPubkey: string, recipientPubkey: string, payload: TradeSyncPayload, createdAt: number) {
  const rumor = {
    kind: RUMOR_KIND,
    created_at: createdAt,
    tags: [
      ['p', recipientPubkey],
      ['t', 'bfire'],
      ['bfire', payload.type],
      ['trade', payload.tradeId],
    ],
    content: JSON.stringify(payload),
    pubkey: senderPubkey,
  }
  return { ...rumor, id: getEventHash(rumor) }
}

export function wrapTradePayloadWithSecret(
  senderSecretHex: string,
  recipientPubkey: string,
  payload: TradeSyncPayload,
  createdAt = Math.floor(Date.now() / 1000),
): NostrEvent {
  const sender = hexToBytes(senderSecretHex)
  return wrapEvent(sender, { publicKey: recipientPubkey }, JSON.stringify(payload), undefined, undefined, createdAt)
}

export function unwrapTradePayloadWithSecret(wrap: NostrEvent, recipientSecretHex: string): UnwrappedTradeRumor {
  const rumor = unwrapEvent(wrap, hexToBytes(recipientSecretHex))
  const parsed = JSON.parse(rumor.content) as unknown
  if (!isTradeSyncPayload(parsed)) throw new Error('Not a BFire trade sync payload')
  return { rumor, payload: parsed }
}

export async function wrapTradePayload(
  session: Session,
  recipientPubkey: string,
  payload: TradeSyncPayload,
): Promise<NostrEvent> {
  if (session.method === 'ephemeral' && session.secretHex) {
    return wrapTradePayloadWithSecret(session.secretHex, recipientPubkey, payload)
  }

  const createdAt = Math.floor(Date.now() / 1000)
  const rumor = tradeRumorTemplate(session.pubkey, recipientPubkey, payload, createdAt)
  const sealContent = await nip44EncryptWithSession(session, recipientPubkey, JSON.stringify(rumor))
  const seal = await signEventWithSession(session, {
    kind: SEAL_KIND,
    created_at: randomNow(),
    tags: [],
    content: sealContent,
  })
  return createWrap(seal, recipientPubkey)
}

export async function unwrapTradePayload(session: Session, wrap: NostrEvent): Promise<UnwrappedTradeRumor> {
  if (wrap.kind !== GIFT_WRAP_KIND) throw new Error('Not a NIP-17 gift wrap')
  if (session.method === 'ephemeral' && session.secretHex) {
    return unwrapTradePayloadWithSecret(wrap, session.secretHex)
  }

  const sealJson = await nip44DecryptWithSession(session, wrap.pubkey, wrap.content)
  const seal = JSON.parse(sealJson) as NostrEvent
  if (seal.kind !== SEAL_KIND) throw new Error('Not a NIP-17 seal')
  if (!verifyEvent(seal)) throw new Error('Trade seal signature is invalid')
  const rumorJson = await nip44DecryptWithSession(session, seal.pubkey, seal.content)
  const rumor = JSON.parse(rumorJson) as UnwrappedTradeRumor['rumor']
  if (rumor.pubkey !== seal.pubkey) throw new Error('Trade rumor sender does not match the seal')
  const parsed = JSON.parse(rumor.content) as unknown
  if (!isTradeSyncPayload(parsed)) throw new Error('Not a BFire trade sync payload')
  return { rumor, payload: parsed }
}

export { Nip44UnavailableError }
