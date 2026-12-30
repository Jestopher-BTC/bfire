import { closedSetError, isObject } from './canonical'
import {
  canonicalError,
  fail,
  partyError,
  partyOf,
  textError,
  tradeRefError,
  trimmed,
  uniqueTradeMessages,
  type Checked,
} from './ext'
import type { Role, TradeMessage } from './types'

export const CHAT_TEXT_TYPE = 'chat/1/text'
export const CHAT_TEXT_MAX = 2_000

export interface ChatLine {
  id: string
  from: Role
  text: string
  createdAt: number
}

export function chatTextError(body: unknown): string | null {
  if (!isObject(body)) return 'Chat message is not valid'
  return (
    closedSetError(body, ['text']) ??
    canonicalError(body) ??
    textError(body.text, CHAT_TEXT_MAX, 'Chat message is empty', 'Chat message is too long')
  )
}

export function parseChatText(
  message: TradeMessage,
  parties: { buyer: string; seller: string; tradeId: string },
): Checked<ChatLine> {
  if (message.type !== CHAT_TEXT_TYPE) return fail('This is not a chat message')
  const error =
    tradeRefError(message, parties.tradeId) ?? partyError(message, parties.buyer, parties.seller) ?? chatTextError(message.body)
  if (error) return fail(error)
  return {
    ok: true,
    value: {
      id: message.id,
      from: partyOf(message.author, parties.buyer, parties.seller)!,
      text: trimmed(message.body.text as string),
      createdAt: message.createdAt,
    },
  }
}

/** Chat from the set of messages. Order does not depend on arrival. Unknown types are ignored. */
export function readChat(input: {
  tradeId: string
  messages: Iterable<TradeMessage>
  buyer: string
  seller: string
}): ChatLine[] {
  const lines: ChatLine[] = []
  for (const message of uniqueTradeMessages(input.tradeId, input.messages)) {
    const parsed = parseChatText(message, input)
    if (parsed.ok) lines.push(parsed.value)
  }
  return lines
}

export function chatExtError(value: unknown): string | null {
  if (!isObject(value)) return 'Chat terms are not valid'
  return closedSetError(value, []) ?? canonicalError(value)
}
