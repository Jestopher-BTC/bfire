import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { createLiveActors } from '../src/sandbox/engine'
import { sampleListings } from '../src/sandbox/samples'
import {
  applyLocalAction,
  applyVerifiedEvent,
  createOfferTrade,
  hashStoredTrade,
  offerBodyFor,
  reducedFromStored,
} from '../src/protocol/tradeRuntime'
import { contiguousPeerSeq, verifyTradeEvent, type VerifiedTradeEvent } from '../src/protocol/tradeReducer'
import { resyncMissingFrom } from '../src/protocol/tradeRuntime'
import type { Session, StoredTrade } from '../src/types'

const baseListing = sampleListings()[0]!

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function sessionFor(main: { pubkey: string }, trade: { secret: string; pubkey: string }, lud16: string): Session {
  return {
    method: 'local',
    pubkey: main.pubkey,
    npub: 'npub1test',
    lud16,
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
    tradeSecretHex: trade.secret,
    tradePubkey: trade.pubkey,
    vaultUnlocked: true,
  }
}

function verified(event: { rumorId: string; authorTradePubkey: string; createdAt: number; envelope: VerifiedTradeEvent['envelope'] }) {
  return verifyTradeEvent({
    rumorId: event.rumorId,
    authorTradePubkey: event.authorTradePubkey,
    createdAt: event.createdAt,
    payload: event.envelope,
  })!
}

function chatSnapshot(stored: StoredTrade) {
  return (stored.trade.chat ?? []).map((item) => ({
    msgId: item.msgId,
    from: item.from,
    text: item.text,
    seq: item.seq,
  }))
}

function stateSnapshot(stored: StoredTrade) {
  return {
    stage: stored.trade.stage,
    chat: chatSnapshot(stored),
    hash: hashStoredTrade(stored),
    buyerBoarded: stored.trade.buyerBoarded,
    sellerBoarded: stored.trade.sellerBoarded,
  }
}

function setup(tradeId: string) {
  const buyerMain = keys()
  const buyerTrade = keys()
  const sellerMain = keys()
  const sellerTrade = keys()
  const listing = { ...baseListing, pubkey: sellerMain.pubkey, tradePubkey: sellerTrade.pubkey }
  const buyerSession = sessionFor(buyerMain, buyerTrade, 'buyer@wallet.com')
  const sellerSession = sessionFor(sellerMain, sellerTrade, 'seller@strike.me')
  const buyerActors = createLiveActors(listing, buyerSession, 'buyer')
  buyerActors.sellerTradePubkey = sellerTrade.pubkey
  buyerActors.buyerTradePubkey = buyerTrade.pubkey
  const buyer = createOfferTrade({
    listing,
    tradeId,
    session: buyerSession,
    demo: false,
    userRole: 'buyer',
    actors: buyerActors,
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@strike.me',
  })
  const seller = createOfferTrade({
    listing,
    tradeId,
    session: sellerSession,
    demo: false,
    userRole: 'seller',
    actors: createLiveActors(listing, sellerSession, 'seller'),
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@strike.me',
  })
  return { buyer, seller, buyerSession, sellerSession, listing }
}

function buildHappyPath(tradeId: string) {
  const ctx = setup(tradeId)
  let buyer = ctx.buyer
  let seller = ctx.seller
  const events: VerifiedTradeEvent[] = []

  const offer = applyLocalAction(buyer, ctx.buyerSession, 'buyer', 'trade.offer', offerBodyFor(buyer, ctx.buyerSession))
  buyer = offer.stored
  events.push(offer.event)
  seller = applyVerifiedEvent(seller, offer.event, ctx.sellerSession).stored

  const buyerChat = applyLocalAction(buyer, ctx.buyerSession, 'buyer', 'trade.chat', {
    text: 'Can we meet Saturday?',
    msgId: 'msg_buyer_1',
  })
  buyer = buyerChat.stored
  events.push(buyerChat.event)
  seller = applyVerifiedEvent(seller, buyerChat.event, ctx.sellerSession).stored

  const sellerChat = applyLocalAction(seller, ctx.sellerSession, 'seller', 'trade.chat', {
    text: 'Saturday works.',
    msgId: 'msg_seller_1',
  })
  seller = sellerChat.stored
  events.push(sellerChat.event)
  buyer = applyVerifiedEvent(buyer, sellerChat.event, ctx.buyerSession).stored

  const accept = applyLocalAction(seller, ctx.sellerSession, 'seller', 'trade.accept', {
    sellerArkPk: seller.actors.sellerArkPk,
  })
  seller = accept.stored
  events.push(accept.event)
  buyer = applyVerifiedEvent(buyer, accept.event, ctx.buyerSession).stored

  const buyerFund = applyLocalAction(buyer, ctx.buyerSession, 'buyer', 'trade.fund_psbt', {
    role: 'buyer',
    sats: buyer.trade.payoff.buyerLock,
  })
  buyer = buyerFund.stored
  events.push(buyerFund.event)
  seller = applyVerifiedEvent(seller, buyerFund.event, ctx.sellerSession).stored

  const sellerFund = applyLocalAction(seller, ctx.sellerSession, 'seller', 'trade.fund_psbt', {
    role: 'seller',
    sats: seller.trade.payoff.sellerBond,
  })
  seller = sellerFund.stored
  events.push(sellerFund.event)
  buyer = applyVerifiedEvent(buyer, sellerFund.event, ctx.buyerSession).stored

  return { ctx, events, buyer, seller }
}

function deliver(stored: StoredTrade, session: Session, events: VerifiedTradeEvent[]): StoredTrade {
  let next = stored
  for (const event of events) {
    next = applyVerifiedEvent(next, verified(event), session).stored
  }
  return next
}

function swapAdjacent(events: VerifiedTradeEvent[], index: number): VerifiedTradeEvent[] {
  const next = [...events]
  const current = next[index]!
  next[index] = next[index + 1]!
  next[index + 1] = current
  return next
}

describe('out-of-order trade delivery converges', () => {
  it('applies a late seller chat after trade.accept skipped the gap', () => {
    const { ctx, events } = buildHappyPath('trade_late_chat')
    let buyer = deliver(ctx.buyer, ctx.buyerSession, events.filter((event) => event.envelope.type === 'trade.offer' || event.envelope.type === 'trade.chat' && event.authorTradePubkey === ctx.buyerSession.tradePubkey))
    const chat = events.find((event) => event.envelope.type === 'trade.chat' && event.authorTradePubkey === ctx.sellerSession.tradePubkey)!
    const accept = events.find((event) => event.envelope.type === 'trade.accept')!
    buyer = applyVerifiedEvent(buyer, accept, ctx.buyerSession).stored
    expect(buyer.trade.stage).toBe('accepted')
    expect(contiguousPeerSeq(reducedFromStored(buyer), accept.authorTradePubkey)).toBe(chat.envelope.seq - 1)
    expect(resyncMissingFrom(buyer, accept.authorTradePubkey)).toBe(chat.envelope.seq)
    buyer = applyVerifiedEvent(buyer, chat, ctx.buyerSession).stored
    expect(buyer.trade.chat?.some((item) => item.text === 'Saturday works.')).toBe(true)
    expect(contiguousPeerSeq(reducedFromStored(buyer), accept.authorTradePubkey)).toBe(accept.envelope.seq)
    expect(resyncMissingFrom(buyer, accept.authorTradePubkey)).toBe(accept.envelope.seq + 1)
  })

  it('delivers every adjacent trade event pair to both devices in both orders', () => {
    const built = buildHappyPath('trade_pair_all')
    const baselineBuyer = deliver(built.ctx.buyer, built.ctx.buyerSession, built.events)
    const baselineSeller = deliver(built.ctx.seller, built.ctx.sellerSession, built.events)
    expect(chatSnapshot(baselineBuyer)).toEqual(chatSnapshot(baselineSeller))
    expect(stateSnapshot(baselineBuyer).stage).toBe(stateSnapshot(baselineSeller).stage)
    expect(chatSnapshot(baselineBuyer).map((item) => item.text)).toEqual(['Can we meet Saturday?', 'Saturday works.'])

    for (let index = 0; index < built.events.length - 1; index += 1) {
      const swapped = swapAdjacent(built.events, index)
      const buyerForward = deliver(built.ctx.buyer, built.ctx.buyerSession, built.events)
      const buyerReverse = deliver(built.ctx.buyer, built.ctx.buyerSession, swapped)
      const sellerForward = deliver(built.ctx.seller, built.ctx.sellerSession, built.events)
      const sellerReverse = deliver(built.ctx.seller, built.ctx.sellerSession, swapped)

      expect(chatSnapshot(buyerForward)).toEqual(chatSnapshot(baselineBuyer))
      expect(chatSnapshot(buyerReverse)).toEqual(chatSnapshot(baselineBuyer))
      expect(chatSnapshot(sellerForward)).toEqual(chatSnapshot(baselineSeller))
      expect(chatSnapshot(sellerReverse)).toEqual(chatSnapshot(baselineSeller))
      expect(chatSnapshot(buyerReverse)).toEqual(chatSnapshot(sellerReverse))

      expect(stateSnapshot(buyerForward)).toEqual(stateSnapshot(baselineBuyer))
      expect(stateSnapshot(buyerReverse)).toEqual(stateSnapshot(baselineBuyer))
      expect(stateSnapshot(sellerForward)).toEqual(stateSnapshot(baselineSeller))
      expect(stateSnapshot(sellerReverse)).toEqual(stateSnapshot(baselineSeller))
      expect(stateSnapshot(buyerReverse).stage).toEqual(stateSnapshot(sellerReverse).stage)
      expect(stateSnapshot(buyerReverse).buyerBoarded).toEqual(stateSnapshot(sellerReverse).buyerBoarded)
      expect(stateSnapshot(buyerReverse).sellerBoarded).toEqual(stateSnapshot(sellerReverse).sellerBoarded)
    }
  })
})
