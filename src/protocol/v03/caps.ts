import { isObject } from './canonical'
import type { TradeMessage } from './types'

/** Optional capability that older apps ignore. Both traders must advertise it before a top-up starts. */
export const TOP_UP_CAP = 'topUp'

/** Shown when this app can add funds and the other app has not advertised that it can. */
export const TOP_UP_UPDATE_REQUIRED = "The other side's app needs an update to add funds"

const capsIn = (value: unknown): string[] => {
  if (!isObject(value) || !Array.isArray(value.caps)) return []
  return value.caps.filter((item): item is string => typeof item === 'string')
}

/** Capabilities named on a lock, propose or approve. Unknown names are ignored. */
export function messageCaps(message: TradeMessage): string[] {
  const body = message.body
  const fromContract = capsIn(body.contract)
  const fromBody = capsIn(body)
  return [...new Set([...fromContract, ...fromBody])]
}

export function advertisesTopUp(messages: Iterable<TradeMessage>, author: string): boolean {
  for (const message of messages) {
    if (message.author === author && messageCaps(message).includes(TOP_UP_CAP)) return true
  }
  return false
}

/** Both parties must have advertised `topUp`. An unconfirmed peer cannot start a top-up. */
export function bothSupportTopUp(messages: Iterable<TradeMessage>, buyerKey: string, sellerKey: string): boolean {
  const list = [...messages]
  return advertisesTopUp(list, buyerKey) && advertisesTopUp(list, sellerKey)
}
