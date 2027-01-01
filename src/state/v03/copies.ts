/**
 * Encrypted copies that a device sends to itself, so that a restore knows what the lost device knew.
 * The peer does not read them. Only a seal by this wallet's copy key is accepted.
 * Each own message is copied one time. The state holds what no message shows, the offer one time,
 * and the core messages this device received from the other trader, so a restore can explain the contract
 * before those messages arrive again from the relays.
 */
import { decrypt, encrypt, getConversationKey } from 'nostr-tools/nip44'
import { finalizeEvent, generateSecretKey, getEventHash, verifyEvent, type Event as NostrEvent } from 'nostr-tools/pure'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8 } from '../../lib/bytes'
import { isHex32, isObject } from '../../protocol/v03/canonical'
import type { Rumor } from '../../protocol/v03/transport'
import type { Agreement, Role } from '../../protocol/v03/types'
import type { Attempt, SavedFallback } from './record'

const DAY = 24 * 60 * 60
const TWO_DAYS = 2 * DAY
/** Older NIP-44 libraries refuse a plaintext longer than this. The seal and the wrap both stay inside it. */
export const MAX_PLAINTEXT_BYTES = 65_535
/**
 * Some relays refuse a gift wrap whose JSON is 32,768 bytes or more (`invalid: gift wrap larger than 32768 bytes`).
 * Each wrap this device publishes stays strictly under that size. Older, larger wraps still open on restore.
 */
export const MAX_WRAP_BYTES = 32_768
const LABEL = 'bfire-v03-copy/1'

export interface CopyState {
  /** Rises when the state changes. A restore keeps the choices of the newest state. */
  n: number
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
  /** The allocation that this device already signed for a payout on Bitcoin. */
  signedPayout?: { output: string; buyer: number; seller: number }
  /** Miner fees that this device paid, by transaction id. A restore must not start the limit again. */
  fees?: Record<string, number>
  waiting?: { txid: string; since: number; rate: number }
  floor?: { txid: string; rate: number; since: number }
  /** The day's miner-fee spends of this device, for the day limit of all trades together. */
  daySpends?: { at: number; sats: number }[]
  /** The user asked to publish on Bitcoin. A restart continues from here. */
  leaving?: { operatorGone: boolean }
  deadlineLimit?: number
  opened?: boolean
  /** The offer, one time, so a state copy can restore the trade if the offer copy is lost. */
  offer?: Rumor
  /**
   * Core messages received from the other trader (`accept`, `lock`, `propose`, `approve`, `reject`, re-offer ask/agree/decline/withdraw).
   * Optional: a copy from an older build has no such field, and restore then works as it did before.
   * Named apart from `peer`, which is the other trader's key.
   */
  peerMessages?: Rumor[]
}

export interface CopyPayload {
  v: 1
  trade: string
  rumor?: Rumor
  state?: CopyState
}

export interface OpenedCopy {
  trade: string
  rumor?: Rumor
  state?: CopyState
}

function randomBelow(max: number): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]! % max
}

const hashOf = (text: string) => bytesToHex(sha256(utf8(text)))
const sizeOf = (text: string) => utf8(text).length

/** The copy key talks only to itself, so the conversation key is the same for every copy. */
function conversation(secret: Uint8Array, pubkey: string): Uint8Array {
  return getConversationKey(secret, pubkey)
}

function sealOf(content: string, secret: Uint8Array, self: string, now: number): NostrEvent {
  return finalizeEvent(
    {
      kind: 13,
      created_at: now - randomBelow(TWO_DAYS),
      tags: [],
      content: encrypt(content, conversation(secret, self)),
    },
    secret,
  )
}

function wrapSeal(content: string, secret: Uint8Array, self: string, keepUntil: number, now: number): NostrEvent | null {
  if (sizeOf(content) > MAX_PLAINTEXT_BYTES) return null
  const seal = sealOf(content, secret, self, now)
  const plain = JSON.stringify(seal)
  if (sizeOf(plain) > MAX_PLAINTEXT_BYTES) return null
  const wrapKey = generateSecretKey()
  const expiration = keepUntil + 14 * DAY + randomBelow(7 * DAY)
  return finalizeEvent(
    {
      kind: 1059,
      created_at: now - randomBelow(TWO_DAYS),
      tags: [['p', self], ['expiration', String(expiration)]],
      content: encrypt(plain, getConversationKey(wrapKey, self)),
    },
    wrapKey,
  )
}

function wrapSize(wrap: NostrEvent): number {
  return sizeOf(JSON.stringify(wrap))
}

function fits(content: string, secret: Uint8Array, self: string, now: number): boolean {
  const wrap = wrapSeal(content, secret, self, now, now)
  return wrap !== null && wrapSize(wrap) < MAX_WRAP_BYTES
}

function partsOf(text: string, secret: Uint8Array, self: string, now: number): string[] {
  const whole = JSON.stringify({ bf: LABEL, body: text })
  if (fits(whole, secret, self, now)) return [whole]
  const id = hashOf(text)
  // JSON escaping and the two encryption layers both grow the text. Start under the limit and shrink until each part fits.
  let size = Math.max(1, Math.floor(text.length / 2))
  for (;;) {
    const parts = Math.ceil(text.length / size)
    const chunks = Array.from({ length: parts }, (_, part) => JSON.stringify({ bf: LABEL, id, part, parts, data: text.slice(part * size, (part + 1) * size) }))
    if (parts >= 2 && chunks.every((chunk) => fits(chunk, secret, self, now))) return chunks
    if (size === 1) throw new Error('A copy does not fit in the wrap limit')
    size = Math.max(1, Math.floor(size / 2))
  }
}

/** Gift wraps of one copy. Split when a wrap would reach 32,768 bytes, or when the seal plaintext would pass 65,535 bytes. */
export function wrapCopy(input: {
  payload: CopyPayload
  secret: Uint8Array
  self: string
  keepUntil: number
  now: number
}): NostrEvent[] {
  const text = JSON.stringify(input.payload)
  return partsOf(text, input.secret, input.self, input.now).map((content) => {
    const wrap = wrapSeal(content, input.secret, input.self, input.keepUntil, input.now)
    if (!wrap || wrapSize(wrap) >= MAX_WRAP_BYTES) throw new Error('A copy does not fit in the wrap limit')
    return wrap
  })
}

function readRumor(value: unknown): Rumor | undefined {
  if (!isObject(value) || typeof value.id !== 'string' || typeof value.pubkey !== 'string' || typeof value.content !== 'string') return undefined
  if (typeof value.kind !== 'number' || typeof value.created_at !== 'number' || !Array.isArray(value.tags)) return undefined
  const rumor = value as unknown as Rumor
  return rumor.id === getEventHash(rumor) ? rumor : undefined
}

function readState(value: unknown): CopyState | null {
  if (!isObject(value) || (value.role !== 'buyer' && value.role !== 'seller')) return null
  if (typeof value.n !== 'number' || !Number.isInteger(value.n) || value.n < 1) return null
  if (typeof value.peer !== 'string' || typeof value.tradeKeyName !== 'string' || typeof value.contractKeyName !== 'string') return null
  if (!Array.isArray(value.relays) || !Array.isArray(value.attempts)) return null
  if (!isObject(value.fallbacks) || typeof value.lockApproved !== 'boolean') return null
  if (value.offer !== undefined && !readRumor(value.offer)) return null
  // A missing `peerMessages` field is an older copy. A present field that is not a list is ignored, and restore continues.
  if (value.peerMessages !== undefined && !Array.isArray(value.peerMessages)) {
    const rest = { ...value }
    delete rest.peerMessages
    return rest as unknown as CopyState
  }
  return value as unknown as CopyState
}

/** A rumor inside a copy. The id must match the hash, as it must for a rumor that arrived in a wrap. */
export function readCopyRumor(value: unknown): Rumor | undefined {
  return readRumor(value)
}

function readPayload(text: string): OpenedCopy | null {
  try {
    const value: unknown = JSON.parse(text)
    if (!isObject(value) || value.v !== 1 || !isHex32(value.trade)) return null
    const state = value.state === undefined ? undefined : readState(value.state)
    if (value.state !== undefined && !state) return null
    const rumor = value.rumor === undefined ? undefined : readRumor(value.rumor)
    if (value.rumor !== undefined && !rumor) return null
    if (!state && !rumor) return null
    return { trade: value.trade, ...(state ? { state } : {}), ...(rumor ? { rumor } : {}) }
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

/** Decrypt a wrap to the copy key. The seal must be by that same key. */
export function openCopyWrap(wrap: NostrEvent, secret: Uint8Array, self: string): { payload?: OpenedCopy; fragment?: CopyFragment } | null {
  return readCopyWrap(wrap, secret, self)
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
