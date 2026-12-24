import { unwrapEvent, wrapEvent } from 'nostr-tools/nip17'
import type { Event as NostrEvent } from 'nostr-tools'
import { hexToBytes } from '../lib/bytes'
import { isHandshake, type HandshakePayload } from '../protocol/handshake'

export interface WrappedHandshake {
  payload: HandshakePayload
  rumor: unknown
  wrap: NostrEvent
  wrapForSender: NostrEvent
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
