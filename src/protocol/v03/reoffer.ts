import { closedSetError, isObject, isUint } from './canonical'
import { canonicalError, fail, partyError, uniqueTradeMessages, type Checked } from './ext'
import type { Role, TradeMessage } from './types'
import type { Proposal } from './trade'

export const REOFFER_EXT = 'reoffer/1'
export const REOFFER_ASK = 'reoffer/1/ask'
export const REOFFER_AGREE = 'reoffer/1/agree'
export const REOFFER_DECLINE = 'reoffer/1/decline'
/** After this wait with no answer, the seller UI says the buyer's app needs an update. A late answer still counts. */
export const REOFFER_WAIT_SEC = 10 * 60

export const REOFFER_WARNING =
  'The lock will be released, the buyer gets everything back, and nothing is held until the buyer re-offers and it locks again. Either side can walk away in between, so do not ship anything yet.'

export interface ReofferAsk {
  id: string
  from: Role
  price: number
  createdAt: number
}

export interface ReofferAnswer {
  id: string
  from: Role
  kind: 'agree' | 'decline'
  price: number | null
  re: string
  createdAt: number
}

function priceError(value: unknown): string | null {
  return isUint(value) && (value as number) > 0 ? null : 'The new price is not valid'
}

export function reofferAskError(body: unknown): string | null {
  if (!isObject(body)) return 'The re-offer request is not valid'
  return closedSetError(body, ['price']) ?? canonicalError(body) ?? priceError(body.price)
}

export function reofferAgreeError(body: unknown): string | null {
  if (!isObject(body)) return 'The re-offer answer is not valid'
  return closedSetError(body, ['price']) ?? canonicalError(body) ?? priceError(body.price)
}

export function reofferDeclineError(body: unknown): string | null {
  if (!isObject(body)) return 'The re-offer answer is not valid'
  return closedSetError(body, []) ?? canonicalError(body)
}

export function parseReofferAsk(
  message: TradeMessage,
  parties: { buyer: string; seller: string; tradeId: string },
): Checked<ReofferAsk> {
  if (message.type !== REOFFER_ASK) return fail('This is not a re-offer request')
  const error =
    (message.trade !== parties.tradeId || message.re !== parties.tradeId ? 'The message is not for this trade' : null) ??
    partyError(message, parties.buyer, parties.seller) ??
    reofferAskError(message.body)
  if (error) return fail(error)
  if (message.author !== parties.seller) return fail('Only the seller asks to refund and re-offer')
  return { ok: true, value: { id: message.id, from: 'seller', price: message.body.price as number, createdAt: message.createdAt } }
}

export function parseReofferAnswer(
  message: TradeMessage,
  parties: { buyer: string; seller: string; tradeId: string },
): Checked<ReofferAnswer> {
  if (message.type !== REOFFER_AGREE && message.type !== REOFFER_DECLINE) return fail('This is not a re-offer answer')
  if (message.trade !== parties.tradeId || !message.re) return fail('The message is not for this trade')
  const party = partyError(message, parties.buyer, parties.seller)
  if (party) return fail(party)
  if (message.author !== parties.buyer) return fail('Only the buyer answers a re-offer request')
  if (message.type === REOFFER_AGREE) {
    const error = reofferAgreeError(message.body)
    if (error) return fail(error)
    return {
      ok: true,
      value: { id: message.id, from: 'buyer', kind: 'agree', price: message.body.price as number, re: message.re, createdAt: message.createdAt },
    }
  }
  const error = reofferDeclineError(message.body)
  if (error) return fail(error)
  return { ok: true, value: { id: message.id, from: 'buyer', kind: 'decline', price: null, re: message.re, createdAt: message.createdAt } }
}

export function readReoffer(input: {
  tradeId: string
  messages: Iterable<TradeMessage>
  buyer: string
  seller: string
}): { asks: ReofferAsk[]; answers: ReofferAnswer[] } {
  const asks: ReofferAsk[] = []
  const answers: ReofferAnswer[] = []
  for (const message of uniqueTradeMessages(input.tradeId, input.messages)) {
    const ask = parseReofferAsk(message, input)
    if (ask.ok) asks.push(ask.value)
    const answer = parseReofferAnswer(message, input)
    if (answer.ok) answers.push(answer.value)
  }
  return { asks, answers }
}

export function latestAsk(asks: ReofferAsk[]): ReofferAsk | null {
  return asks.at(-1) ?? null
}

export function answerFor(ask: ReofferAsk, answers: ReofferAnswer[]): ReofferAnswer | null {
  return answers.find((item) => item.re === ask.id) ?? null
}

export function acceptedReofferPrice(
  messages: Iterable<TradeMessage>,
  tradeId: string,
  buyer: string,
  seller: string,
): number | null {
  const { asks, answers } = readReoffer({ tradeId, messages, buyer, seller })
  for (const ask of [...asks].reverse()) {
    const answer = answerFor(ask, answers)
    if (answer?.kind === 'agree' && answer.price === ask.price) return ask.price
  }
  return null
}

export function pendingReofferAsk(
  messages: Iterable<TradeMessage>,
  tradeId: string,
  buyer: string,
  seller: string,
): ReofferAsk | null {
  const { asks, answers } = readReoffer({ tradeId, messages, buyer, seller })
  const ask = latestAsk(asks)
  if (!ask || answerFor(ask, answers)) return null
  return ask
}

export function declinedReofferAsk(
  messages: Iterable<TradeMessage>,
  tradeId: string,
  buyer: string,
  seller: string,
): ReofferAsk | null {
  const { asks, answers } = readReoffer({ tradeId, messages, buyer, seller })
  const ask = latestAsk(asks)
  if (!ask) return null
  return answerFor(ask, answers)?.kind === 'decline' ? ask : null
}

/** Optional tag on a refund `propose`. Old apps ignore unknown body fields and would auto co-sign a full refund. */
export function reofferTagPrice(body: Record<string, unknown>): number | null {
  if (!isObject(body.reoffer)) return null
  return isUint(body.reoffer.price) && (body.reoffer.price as number) > 0 ? (body.reoffer.price as number) : null
}

export function isReofferRefund(proposal: Proposal): boolean {
  return proposal.action.kind === 'settle' && reofferTagPrice(proposal.message.body) !== null
}
