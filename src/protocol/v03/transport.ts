import { createRumor, createSeal } from 'nostr-tools/nip59'
import { decrypt, encrypt, getConversationKey } from 'nostr-tools/nip44'
import { finalizeEvent, generateSecretKey, getEventHash, verifyEvent, type Event as NostrEvent } from 'nostr-tools/pure'
import { utf8 } from '../../lib/bytes'
import { isHex32, isObject } from './canonical'
import { BF_VERSION, MAX_RUMOR_BYTES, TRADE_MESSAGE_KIND, type TradeMessage } from './types'
import { v03MessageAcceptedOnNetwork } from '../networkIsolation'
import { arkadeNetwork } from '../../ark/config'
import type { ArkadeNetworkName } from '../constants'

const DAY = 24 * 60 * 60
const TWO_DAYS = 2 * DAY
const EXT_TYPE = /^[a-z0-9.:-]+\/[0-9]+\/[a-z0-9-]+$/
const CORE_TYPE = /^[a-z]+$/

export interface Rumor {
  id: string
  pubkey: string
  created_at: number
  kind: number
  tags: string[][]
  content: string
}

function randomBelow(max: number): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]! % max
}

export function createTradeRumor(input: {
  secret: Uint8Array
  recipient: string
  createdAt: number
  type: string
  trade?: string
  re?: string
  body: Record<string, unknown>
  network?: ArkadeNetworkName
}): Rumor {
  const network = input.network ?? arkadeNetwork()
  const content = JSON.stringify({
    bf: BF_VERSION,
    type: input.type,
    ...(input.trade ? { trade: input.trade } : {}),
    ...(input.re ? { re: input.re } : {}),
    ...(network === 'mutinynet' ? { network: 'mutinynet' } : {}),
    body: input.body,
  })
  const rumor = createRumor(
    { kind: TRADE_MESSAGE_KIND, created_at: input.createdAt, tags: [['p', input.recipient]], content },
    input.secret,
  ) as Rumor
  if (utf8(JSON.stringify(rumor)).length > MAX_RUMOR_BYTES) throw new Error('This message is too large to send')
  return rumor
}

/** `keepUntil` is the offer expiry or the deadline. The random part hides it from relays. */
export function wrapTradeRumor(input: {
  rumor: Rumor
  secret: Uint8Array
  recipient: string
  keepUntil: number
  now: number
}): NostrEvent {
  const seal = createSeal(input.rumor as Parameters<typeof createSeal>[0], input.secret, input.recipient)
  const wrapKey = generateSecretKey()
  const expiration = input.keepUntil + 14 * DAY + randomBelow(7 * DAY)
  return finalizeEvent(
    {
      kind: 1059,
      created_at: input.now - randomBelow(TWO_DAYS),
      tags: [['p', input.recipient], ['expiration', String(expiration)]],
      content: encrypt(JSON.stringify(seal), getConversationKey(wrapKey, input.recipient)),
    },
    wrapKey,
  )
}

/**
 * Rebuild a rumor from a stored message, when the original rumor was not kept.
 * Returns null if the rebuilt id is not the message id, so a copy never carries a rumor that would fail the usual checks.
 */
export function rumorFromMessage(message: TradeMessage, network?: ArkadeNetworkName): Rumor | null {
  const content = JSON.stringify({
    bf: BF_VERSION,
    type: message.type,
    ...(message.type === 'offer' ? {} : { trade: message.trade, ...(message.re ? { re: message.re } : {}) }),
    ...(network === 'mutinynet' ? { network: 'mutinynet' } : {}),
    body: message.body,
  })
  const rumor: Rumor = {
    id: '',
    pubkey: message.author,
    created_at: message.createdAt,
    kind: TRADE_MESSAGE_KIND,
    tags: [['p', message.recipient]],
    content,
  }
  rumor.id = getEventHash(rumor)
  return rumor.id === message.id ? rumor : null
}

/** Decrypt and check a message. Returns null for anything that is not a valid v0.3 trade rumor. */
export function openTradeRumor(wrap: NostrEvent, secret: Uint8Array, self: string): Rumor | null {
  try {
    if (wrap.kind !== 1059) return null
    const seal = JSON.parse(decrypt(wrap.content, getConversationKey(secret, wrap.pubkey))) as NostrEvent
    if (seal.kind !== 13 || !verifyEvent(seal)) return null
    const text = decrypt(seal.content, getConversationKey(secret, seal.pubkey))
    if (utf8(text).length > MAX_RUMOR_BYTES) return null
    const rumor = JSON.parse(text) as Rumor
    if (rumor.kind !== TRADE_MESSAGE_KIND || rumor.pubkey !== seal.pubkey) return null
    if (rumor.id !== getEventHash(rumor)) return null
    const recipients = rumor.tags.filter((tag) => tag[0] === 'p')
    if (recipients.length !== 1 || recipients[0]![1] !== self) return null
    return rumor
  } catch {
    return null
  }
}

/** Decrypt and check a message. Returns null for anything that is not a valid v0.3 trade message. */
export function openTradeWrap(wrap: NostrEvent, secret: Uint8Array, self: string): TradeMessage | null {
  const rumor = openTradeRumor(wrap, secret, self)
  if (!rumor) return null
  try {
    return parseRumor(rumor)
  } catch {
    return null
  }
}

export function parseRumor(rumor: Rumor, network?: ArkadeNetworkName): TradeMessage | null {
  const content: unknown = JSON.parse(rumor.content)
  if (!isObject(content) || content.bf !== BF_VERSION || !isObject(content.body)) return null
  if (
    network &&
    !v03MessageAcceptedOnNetwork(
      { network: content.network, body: content.body as { params?: { network?: unknown; operator?: unknown } } },
      network,
    )
  ) {
    return null
  }
  const { type, trade, re } = content
  if (typeof type !== 'string' || !(CORE_TYPE.test(type) || EXT_TYPE.test(type))) return null
  const base = {
    id: rumor.id,
    author: rumor.pubkey,
    recipient: rumor.tags.find((tag) => tag[0] === 'p')?.[1] ?? '',
    createdAt: rumor.created_at,
    type,
    body: content.body,
  }
  if (type === 'offer') return trade === undefined && re === undefined ? { ...base, trade: rumor.id, re: null } : null
  return isHex32(trade) && isHex32(re) ? { ...base, trade, re } : null
}
