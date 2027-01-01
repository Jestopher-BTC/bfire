import { canonicalize, isHex32, isObject } from './canonical'
import type { Role, TradeMessage } from './types'

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string }
export const fail = (error: string): { ok: false; error: string } => ({ ok: false, error })

export const CHAT_EXT = 'chat/1'
export const DELIVERY_EXT = 'delivery/1'
export const REPUTATION_EXT = 'reputation/1'
export const REOFFER_EXT = 'reoffer/1'

export const PACKAGE2_EXTENSIONS: ReadonlySet<string> = new Set([CHAT_EXT, DELIVERY_EXT, REPUTATION_EXT])

function hasControl(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0)
    if (code < 32 && code !== 9 && code !== 10) return true
    if (code === 127) return true
  }
  return false
}

export function canonicalError(value: unknown): string | null {
  try {
    canonicalize(value)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : 'Value is not protocol JSON'
  }
}

/** Trimmed text with a length limit. Control characters other than tab and newline are refused. */
export function textError(value: unknown, max: number, empty: string, tooLong: string): string | null {
  if (typeof value !== 'string') return empty
  if (/\p{Surrogate}/u.test(value) || hasControl(value)) return 'Text is not valid'
  const text = value.trim()
  if (!text) return empty
  if (text.length > max) return tooLong
  return null
}

export function trimmed(value: string): string {
  return value.trim()
}

export function partyOf(author: string, buyer: string, seller: string): Role | null {
  if (author === buyer) return 'buyer'
  if (author === seller) return 'seller'
  return null
}

export function peerOf(role: Role, buyer: string, seller: string): string {
  return role === 'buyer' ? seller : buyer
}

/** The author must be a party, and the recipient must be the other party. */
export function partyError(message: TradeMessage, buyer: string, seller: string): string | null {
  if (!isHex32(buyer) || !isHex32(seller) || buyer === seller) return 'The trade keys are not valid'
  const role = partyOf(message.author, buyer, seller)
  if (!role) return 'The author is not a party to this trade'
  if (message.recipient !== peerOf(role, buyer, seller)) return 'The recipient is not the other trader'
  return null
}

export function tradeRefError(message: TradeMessage, tradeId: string): string | null {
  if (!isHex32(tradeId) || message.trade !== tradeId) return 'The message is not for this trade'
  if (message.re !== tradeId) return 'The message must name the trade'
  return null
}

export function uniqueTradeMessages(tradeId: string, messages: Iterable<TradeMessage>): TradeMessage[] {
  const unique = new Map<string, TradeMessage>()
  for (const message of messages) {
    if (message.trade === tradeId) unique.set(message.id, message)
  }
  return [...unique.values()].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export function extTerms(ext: unknown, id: string): Record<string, unknown> | null {
  if (!isObject(ext) || !Object.hasOwn(ext, id)) return null
  return isObject(ext[id]) ? ext[id] : null
}
