/**
 * Encrypted copies that a device sends to itself, so that a restore knows what the lost device knew.
 * The peer does not read them. Only a seal by this wallet's copy key is accepted.
 */
import { decrypt, encrypt, getConversationKey } from 'nostr-tools/nip44'
import { finalizeEvent, generateSecretKey, getEventHash, verifyEvent, type Event as NostrEvent } from 'nostr-tools/pure'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8 } from '../../lib/bytes'
import { isHex32, isObject } from '../../protocol/v03/canonical'
import type { Rumor } from '../../protocol/v03/transport'
import type { Agreement, Role, TradeMessage } from '../../protocol/v03/types'
import type { Attempt, SavedFallback } from './record'

const DAY = 24 * 60 * 60
const TWO_DAYS = 2 * DAY
/** Inner copy JSON. A rumor of 40,960 bytes plus state can be larger, so a long copy is split. */
export const MAX_COPY_BYTES = 60_000
const LABEL = 'bfire-v03-copy/1'

export interface CopyState {
  role: Role
  peer: string
  relays: string[]
  tradeKeyName: string
  contractKeyName: string
  listing: unknown
  lockApproved: boolean
  terms?: Agreement
  attempts: Attempt[]
  fallbacks: Record<string, SavedFallback>
  deadlineLimit?: number
  opened?: boolean
  sent: Rumor[]
  received: TradeMessage[]
}

export interface CopyPayload {
  v: 1
  trade: string
  rumor?: Rumor
  state: CopyState
}

export interface OpenedCopy {
  trade: string
  rumor?: Rumor
  state: CopyState
}

function randomBelow(max: number): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]! % max
}

const hashOf = (text: string) => bytesToHex(sha256(utf8(text)))

/** The copy key talks only to itself, so the conversation key is the same for every copy. */
const conversations = new Map<string, Uint8Array>()
function conversation(secret: Uint8Array, pubkey: string): Uint8Array {
  const id = `${bytesToHex(secret)}:${pubkey}`
  const known = conversations.get(id)
  if (known) return known
  const key = getConversationKey(secret, pubkey)
  conversations.set(id, key)
  return key
}

function wrapSeal(content: string, secret: Uint8Array, self: string, keepUntil: number, now: number): NostrEvent {
  const seal = finalizeEvent(
    {
      kind: 13,
      created_at: now - randomBelow(TWO_DAYS),
      tags: [],
      content: encrypt(content, conversation(secret, self)),
    },
    secret,
  )
  const wrapKey = generateSecretKey()
  const expiration = keepUntil + 14 * DAY + randomBelow(7 * DAY)
  return finalizeEvent(
    {
      kind: 1059,
      created_at: now - randomBelow(TWO_DAYS),
      tags: [['p', self], ['expiration', String(expiration)]],
      content: encrypt(JSON.stringify(seal), getConversationKey(wrapKey, self)),
    },
    wrapKey,
  )
}

function partsOf(text: string): string[] {
  if (utf8(text).length <= MAX_COPY_BYTES) return [JSON.stringify({ bf: LABEL, body: text })]
  const id = hashOf(text)
  const size = MAX_COPY_BYTES - 200
  const parts = Math.ceil(text.length / size)
  return Array.from({ length: parts }, (_, part) => JSON.stringify({ bf: LABEL, id, part, parts, data: text.slice(part * size, (part + 1) * size) }))
}

/** Gift wraps of one copy, split when the original rumor and the state do not fit in one wrap. */
export function wrapCopy(input: {
  payload: CopyPayload
  secret: Uint8Array
  self: string
  keepUntil: number
  now: number
}): NostrEvent[] {
  const text = JSON.stringify(input.payload)
  return partsOf(text).map((content) => wrapSeal(content, input.secret, input.self, input.keepUntil, input.now))
}

function readRumor(value: unknown): Rumor | undefined {
  if (!isObject(value) || typeof value.id !== 'string' || typeof value.pubkey !== 'string' || typeof value.content !== 'string') return undefined
  if (typeof value.kind !== 'number' || typeof value.created_at !== 'number' || !Array.isArray(value.tags)) return undefined
  const rumor = value as unknown as Rumor
  return rumor.id === getEventHash(rumor) ? rumor : undefined
}

function readState(value: unknown): CopyState | null {
  if (!isObject(value) || (value.role !== 'buyer' && value.role !== 'seller')) return null
  if (typeof value.peer !== 'string' || typeof value.tradeKeyName !== 'string' || typeof value.contractKeyName !== 'string') return null
  if (!Array.isArray(value.relays) || !Array.isArray(value.attempts) || !Array.isArray(value.sent) || !Array.isArray(value.received)) return null
  if (!isObject(value.fallbacks) || typeof value.lockApproved !== 'boolean') return null
  return value as unknown as CopyState
}

function readPayload(text: string): OpenedCopy | null {
  try {
    const value: unknown = JSON.parse(text)
    if (!isObject(value) || value.v !== 1 || !isHex32(value.trade)) return null
    const state = readState(value.state)
    if (!state) return null
    const rumor = value.rumor === undefined ? undefined : readRumor(value.rumor)
    if (value.rumor !== undefined && !rumor) return null
    return { trade: value.trade, state, ...(rumor ? { rumor } : {}) }
  } catch {
    return null
  }
}

export interface CopyFragment {
  id: string
  part: number
  parts: number
  data: string
}

const openedWraps = new Map<string, { payload?: OpenedCopy; fragment?: CopyFragment } | null>()

/** Decrypt a wrap to the copy key. The seal must be by that same key. */
export function openCopyWrap(wrap: NostrEvent, secret: Uint8Array, self: string): { payload?: OpenedCopy; fragment?: CopyFragment } | null {
  const cached = openedWraps.get(`${wrap.id}:${bytesToHex(secret)}:${self}`)
  if (cached !== undefined) return cached
  const opened = readCopyWrap(wrap, secret, self)
  openedWraps.set(`${wrap.id}:${bytesToHex(secret)}:${self}`, opened)
  return opened
}

function readCopyWrap(wrap: NostrEvent, secret: Uint8Array, self: string): { payload?: OpenedCopy; fragment?: CopyFragment } | null {
  try {
    if (wrap.kind !== 1059) return null
    const seal = JSON.parse(decrypt(wrap.content, getConversationKey(secret, wrap.pubkey))) as NostrEvent
    if (seal.kind !== 13 || !verifyEvent(seal) || seal.pubkey !== self) return null
    const text = decrypt(seal.content, conversation(secret, seal.pubkey))
    const outer: unknown = JSON.parse(text)
    if (!isObject(outer) || outer.bf !== LABEL) return null
    if (typeof outer.body === 'string') {
      const payload = readPayload(outer.body)
      return payload ? { payload } : null
    }
    if (typeof outer.id === 'string' && typeof outer.part === 'number' && typeof outer.parts === 'number' && typeof outer.data === 'string') {
      if (!Number.isInteger(outer.part) || !Number.isInteger(outer.parts) || outer.parts < 2 || outer.part < 0 || outer.part >= outer.parts) return null
      return { fragment: { id: outer.id, part: outer.part, parts: outer.parts, data: outer.data } }
    }
    return null
  } catch {
    return null
  }
}

export function joinCopyFragments(fragments: CopyFragment[]): OpenedCopy | null {
  if (fragments.length === 0) return null
  const { id, parts } = fragments[0]!
  if (fragments.length !== parts || fragments.some((item) => item.id !== id || item.parts !== parts)) return null
  const data = Array.from({ length: parts }, (_, part) => fragments.find((item) => item.part === part)?.data)
  if (data.some((item) => item === undefined)) return null
  const text = data.join('')
  return hashOf(text) === id ? readPayload(text) : null
}

export const stateHash = (state: CopyState) => hashOf(JSON.stringify(state))
