import { closedSetError, isHex32, isObject, isUint } from './canonical'
import { canonicalError, fail, partyError, uniqueTradeMessages, type Checked } from './ext'
import type { Role, TradeMessage } from './types'
import type { Proposal } from './trade'

export const REOFFER_EXT = 'reoffer/1'
export const REOFFER_ASK = 'reoffer/1/ask'
export const REOFFER_AGREE = 'reoffer/1/agree'
export const REOFFER_DECLINE = 'reoffer/1/decline'
export const REOFFER_WITHDRAW = 'reoffer/1/withdraw'
/** After this wait with no answer, the seller UI says the buyer's app needs an update. */
export const REOFFER_WAIT_SEC = 10 * 60
/** An ask lasts 24 hours. After that, an agree does not count. */
export const REOFFER_EXPIRE_SEC = 24 * 60 * 60

export const REOFFER_WARNING =
  'The lock will be released, the buyer gets everything back, and nothing is held until the buyer re-offers and it locks again. Either side can walk away in between, so do not ship anything yet.'

export interface ReofferAsk {
  id: string
  from: Role
  price: number
  createdAt: number
  /** Unix seconds. Null when an older app omitted the field. */
  expires: number | null
  /** Live agreement hash at the ask. Null when an older app omitted the field. */
  agreement: string | null
}

export interface ReofferAnswer {
  id: string
  from: Role
  kind: 'agree' | 'decline'
  price: number | null
  re: string
  createdAt: number
}

export interface ReofferWithdraw {
  id: string
  from: Role
  re: string
  createdAt: number
}

export interface ReofferLive {
  now: number
  agreementHash: string | null
  /** When false, a settled trade can still report the price that was agreed. */
  live?: boolean
}

function priceError(value: unknown): string | null {
  return isUint(value) && (value as number) > 0 ? null : 'The new price is not valid'
}

export function reofferAskError(body: unknown): string | null {
  if (!isObject(body)) return 'The re-offer request is not valid'
  const shape = closedSetError(body, ['price'], ['expires', 'agreement']) ?? canonicalError(body) ?? priceError(body.price)
  if (shape) return shape
  if (Object.hasOwn(body, 'expires') && !isUint(body.expires)) return 'The re-offer request is not valid'
  if (Object.hasOwn(body, 'agreement') && !isHex32(body.agreement)) return 'The re-offer request is not valid'
  return null
}

export function reofferAgreeError(body: unknown): string | null {
  if (!isObject(body)) return 'The re-offer answer is not valid'
  return closedSetError(body, ['price']) ?? canonicalError(body) ?? priceError(body.price)
}

export function reofferDeclineError(body: unknown): string | null {
  if (!isObject(body)) return 'The re-offer answer is not valid'
  return closedSetError(body, []) ?? canonicalError(body)
}

export function reofferWithdrawError(body: unknown): string | null {
  if (!isObject(body)) return 'The re-offer withdraw is not valid'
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
  return {
    ok: true,
    value: {
      id: message.id,
      from: 'seller',
      price: message.body.price as number,
      createdAt: message.createdAt,
      expires: isUint(message.body.expires) ? message.body.expires : null,
      agreement: isHex32(message.body.agreement) ? message.body.agreement : null,
    },
  }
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

export function parseReofferWithdraw(
  message: TradeMessage,
  parties: { buyer: string; seller: string; tradeId: string },
): Checked<ReofferWithdraw> {
  if (message.type !== REOFFER_WITHDRAW) return fail('This is not a re-offer withdraw')
  if (message.trade !== parties.tradeId || !message.re) return fail('The message is not for this trade')
  const party = partyError(message, parties.buyer, parties.seller)
  if (party) return fail(party)
  if (message.author !== parties.seller) return fail('Only the seller withdraws a re-offer request')
  const error = reofferWithdrawError(message.body)
  if (error) return fail(error)
  return { ok: true, value: { id: message.id, from: 'seller', re: message.re, createdAt: message.createdAt } }
}

export function readReoffer(input: {
  tradeId: string
  messages: Iterable<TradeMessage>
  buyer: string
  seller: string
}): { asks: ReofferAsk[]; answers: ReofferAnswer[]; withdraws: ReofferWithdraw[] } {
  const asks: ReofferAsk[] = []
  const answers: ReofferAnswer[] = []
  const withdraws: ReofferWithdraw[] = []
  for (const message of uniqueTradeMessages(input.tradeId, input.messages)) {
    const ask = parseReofferAsk(message, input)
    if (ask.ok) asks.push(ask.value)
    const answer = parseReofferAnswer(message, input)
    if (answer.ok) answers.push(answer.value)
    const withdraw = parseReofferWithdraw(message, input)
    if (withdraw.ok) withdraws.push(withdraw.value)
  }
  return { asks, answers, withdraws }
}

export function latestAsk(asks: ReofferAsk[]): ReofferAsk | null {
  return asks.at(-1) ?? null
}

/** The last moment this ask can be answered. Older asks without `expires` still last 24 hours from their time. */
export function askExpiresAt(ask: ReofferAsk): number {
  const cap = ask.createdAt + REOFFER_EXPIRE_SEC
  if (ask.expires === null) return cap
  return Math.min(ask.expires, cap)
}

export function askIsOpen(ask: ReofferAsk, live: ReofferLive): boolean {
  if (live.live === false) return true
  if (live.now >= askExpiresAt(ask)) return false
  if (ask.agreement !== null && live.agreementHash !== null && ask.agreement !== live.agreementHash) return false
  return true
}

/** True when this ask is bound to the live terms. Older asks without a hash stay unbound. */
export function askIsBound(ask: ReofferAsk, agreementHash: string | null): boolean {
  return ask.agreement !== null && agreementHash !== null && ask.agreement === agreementHash
}

export function withdrawnAsk(ask: ReofferAsk, withdraws: ReofferWithdraw[]): boolean {
  return withdraws.some((item) => item.re === ask.id)
}

/** Any decline for this ask is final. Timestamps do not revive it. */
export function answerFor(ask: ReofferAsk, answers: ReofferAnswer[]): ReofferAnswer | null {
  const mine = answers.filter((item) => item.re === ask.id)
  const decline = mine.find((item) => item.kind === 'decline')
  if (decline) return decline
  return mine.find((item) => item.kind === 'agree' && item.price === ask.price) ?? mine.find((item) => item.kind === 'agree') ?? null
}

function currentAsk(
  messages: Iterable<TradeMessage>,
  tradeId: string,
  buyer: string,
  seller: string,
): { ask: ReofferAsk; answers: ReofferAnswer[]; withdraws: ReofferWithdraw[] } | null {
  const { asks, answers, withdraws } = readReoffer({ tradeId, messages, buyer, seller })
  const ask = latestAsk(asks)
  if (!ask || withdrawnAsk(ask, withdraws)) return null
  return { ask, answers, withdraws }
}

export function acceptedReofferPrice(
  messages: Iterable<TradeMessage>,
  tradeId: string,
  buyer: string,
  seller: string,
  live?: ReofferLive,
): number | null {
  const current = currentAsk(messages, tradeId, buyer, seller)
  if (!current) return null
  const { ask, answers } = current
  if (live && !askIsOpen(ask, live)) return null
  const answer = answerFor(ask, answers)
  if (answer?.kind === 'agree' && answer.price === ask.price) return ask.price
  return null
}

/** Bound, unexpired agreement that may drive a refund. Unbound older asks never qualify. */
export function boundAcceptedReofferPrice(
  messages: Iterable<TradeMessage>,
  tradeId: string,
  buyer: string,
  seller: string,
  live: ReofferLive,
): number | null {
  const current = currentAsk(messages, tradeId, buyer, seller)
  if (!current) return null
  const { ask, answers } = current
  if (!askIsBound(ask, live.agreementHash) || !askIsOpen(ask, { ...live, live: true })) return null
  const answer = answerFor(ask, answers)
  if (answer?.kind === 'agree' && answer.price === ask.price) return ask.price
  return null
}

export function pendingReofferAsk(
  messages: Iterable<TradeMessage>,
  tradeId: string,
  buyer: string,
  seller: string,
  live?: ReofferLive,
): ReofferAsk | null {
  const current = currentAsk(messages, tradeId, buyer, seller)
  if (!current) return null
  if (live && !askIsOpen(current.ask, live)) return null
  if (answerFor(current.ask, current.answers)) return null
  return current.ask
}

export function declinedReofferAsk(
  messages: Iterable<TradeMessage>,
  tradeId: string,
  buyer: string,
  seller: string,
): ReofferAsk | null {
  const current = currentAsk(messages, tradeId, buyer, seller)
  if (!current) return null
  return answerFor(current.ask, current.answers)?.kind === 'decline' ? current.ask : null
}

export function agreedReofferAsk(
  messages: Iterable<TradeMessage>,
  tradeId: string,
  buyer: string,
  seller: string,
  live?: ReofferLive,
): ReofferAsk | null {
  const current = currentAsk(messages, tradeId, buyer, seller)
  if (!current) return null
  if (live && !askIsOpen(current.ask, live)) return null
  const answer = answerFor(current.ask, current.answers)
  return answer?.kind === 'agree' && answer.price === current.ask.price ? current.ask : null
}

/** Optional tag on a refund `propose`. Old apps ignore unknown body fields and would auto co-sign a full refund. */
export function reofferTagPrice(body: Record<string, unknown>): number | null {
  if (!isObject(body.reoffer)) return null
  return isUint(body.reoffer.price) && (body.reoffer.price as number) > 0 ? (body.reoffer.price as number) : null
}

export function isReofferRefund(proposal: Proposal): boolean {
  return proposal.action.kind === 'settle' && reofferTagPrice(proposal.message.body) !== null
}
