import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8 } from '../lib/bytes'
import { PROTOCOL_VERSION } from './constants'
import type { Listing } from '../types'

export const TRADE_EVENT_TYPES = [
  'trade.offer',
  'trade.accept',
  'trade.decline',
  'trade.withdraw',
  'trade.fund_psbt',
  'trade.fund_finalize',
  'trade.fulfill',
  'trade.delivery_info',
  'trade.chat',
  'trade.release',
  'trade.cancel_request',
  'trade.cancel_approve',
  'trade.cancel_decline',
  'trade.split_propose',
  'trade.split_accept',
  'trade.split_decline',
  'trade.forfeit',
  'trade.resync',
  'trade.ack',
] as const

export type TradeEventType = (typeof TRADE_EVENT_TYPES)[number]

export interface TradeEnvelope {
  bf: typeof PROTOCOL_VERSION
  type: TradeEventType
  tradeId: string
  seq: number
  lamport: number
  prev: string | null
  ackSeq: number
  termsHash: string
  body: Record<string, unknown>
}

export interface TradeTermsInput {
  naddr: string
  priceSats: number
  bondRatio: number
  timeoutAt: number
  escrow: {
    arkServer: string
    forfeit: string
    timeoutSec: number
    bondRatio: number
  }
}

const HEX_PUBKEY = /^[0-9a-f]{64}$/i
const HEX_HASH = /^[0-9a-f]{64}$/i

export function sha256Hex(text: string): string {
  return bytesToHex(sha256(utf8(text)))
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
}

export function termsFromListing(listing: Listing, timeoutAt = 0): TradeTermsInput {
  return {
    naddr: listing.naddr,
    priceSats: listing.priceSats,
    bondRatio: listing.bondRatio,
    timeoutAt,
    escrow: {
      arkServer: listing.arkServer,
      forfeit: listing.forfeit,
      timeoutSec: listing.timeoutSec,
      bondRatio: listing.bondRatio,
    },
  }
}

export function computeTermsHash(terms: TradeTermsInput): string {
  return sha256Hex(
    canonicalJson({
      naddr: terms.naddr,
      price: terms.priceSats,
      bond: terms.bondRatio,
      timeoutAt: terms.timeoutAt,
      escrow: terms.escrow,
    }),
  )
}

export function listingTradePubkey(listing: Pick<Listing, 'event' | 'tradePubkey'>): string | null {
  if (listing.tradePubkey && HEX_PUBKEY.test(listing.tradePubkey)) return listing.tradePubkey.toLowerCase()
  const tag = listing.event?.tags?.find((item) => item[0] === 'tp')
  const value = tag?.[1] ?? ''
  if (!HEX_PUBKEY.test(value)) return null
  if (tag?.[2] && tag[2] !== 'v1') return null
  return value.toLowerCase()
}

export function validateTradeEnvelope(value: unknown): { ok: true; envelope: TradeEnvelope } | { ok: false; error: string } {
  if (envelopeHasForbiddenClockFields(value)) return { ok: false, error: 'Clock fields are not allowed on trade envelopes' }
  if (!isTradeEnvelope(value)) return { ok: false, error: 'Trade envelope is not valid' }
  return { ok: true, envelope: value }
}

export function isTradeEnvelope(value: unknown): value is TradeEnvelope {
  if (!value || typeof value !== 'object') return false
  const v = value as Partial<TradeEnvelope>
  return (
    v.bf === PROTOCOL_VERSION &&
    typeof v.type === 'string' &&
    (TRADE_EVENT_TYPES as readonly string[]).includes(v.type) &&
    typeof v.tradeId === 'string' &&
    v.tradeId.length > 0 &&
    Number.isInteger(v.seq) &&
    (v.seq as number) >= 1 &&
    Number.isInteger(v.lamport) &&
    (v.lamport as number) >= 1 &&
    (v.prev === null || typeof v.prev === 'string') &&
    Number.isInteger(v.ackSeq) &&
    (v.ackSeq as number) >= 0 &&
    typeof v.termsHash === 'string' &&
    HEX_HASH.test(v.termsHash) &&
    Boolean(v.body) &&
    typeof v.body === 'object' &&
    !Array.isArray(v.body)
  )
}

export function isHexPubkey(value: unknown): value is string {
  return typeof value === 'string' && HEX_PUBKEY.test(value)
}

export function envelopeHasForbiddenClockFields(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  if ('clock' in record || 'clockAt' in record || 'flakeDeadline' in record) return true
  if (record.body && typeof record.body === 'object') {
    const body = record.body as Record<string, unknown>
    if ('clock' in body || 'clockAt' in body || 'flakeDeadline' in body) return true
  }
  return false
}
