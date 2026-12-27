import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { createLiveActors } from '../src/sandbox/engine'
import { sampleListings } from '../src/sandbox/samples'
import {
  applyLocalAction,
  applyVerifiedEvent,
  createOfferTrade,
  healStoredTrade,
  offerBodyFor,
} from '../src/protocol/tradeRuntime'
import { verifyTradeEvent, type VerifiedTradeEvent } from '../src/protocol/tradeReducer'
import type { Session, StoredTrade } from '../src/types'

const baseListing = sampleListings()[0]

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function sessionFor(main: { pubkey: string }, trade: { secret: string; pubkey: string }): Session {
  return {
    method: 'nip46',
    pubkey: main.pubkey,
    npub: 'npub1test',
    lud16: 'seller@strike.me',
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

function setup(tradeId: string) {
  const buyerMain = keys()
  const buyerTrade = keys()
  const sellerMain = keys()
  const sellerTrade = keys()
  const listing = { ...baseListing, pubkey: sellerMain.pubkey, tradePubkey: sellerTrade.pubkey }
  const buyerSession = sessionFor(buyerMain, buyerTrade)
  const sellerSession = sessionFor(sellerMain, sellerTrade)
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
    sellerLud16: '',
  })
  const seller = createOfferTrade({
    listing,
    tradeId,
    session: sellerSession,
    demo: false,
    userRole: 'seller',
    actors: createLiveActors(listing, sellerSession, 'seller'),
    buyerLud16: '',
    sellerLud16: 'seller@strike.me',
  })
  return { buyer, seller, buyerSession, sellerSession, buyerTrade, sellerTrade, listing }
}

const isControl = (event: { envelope: { type: string } }) =>
  event.envelope.type === 'trade.resync' || event.envelope.type === 'trade.ack'

/** Rewrite an event as an older build would have numbered it (control events consumed seq). */
function legacy(event: VerifiedTradeEvent, seq: number): VerifiedTradeEvent {
  const body = { ...event.envelope.body }
  delete body.controlOutOfBand
  delete body.controlBeforeState
  return { ...event, rumorId: `${event.rumorId}-legacy-${seq}`, envelope: { ...event.envelope, seq, body } }
}

describe('control events do not consume state seq numbers', () => {
  it('keeps state events contiguous when resync/ack are emitted before and between them, even if every control event is dropped', () => {
    const ctx = setup('trade_control_seq')
    let buyer = ctx.buyer
    let seller = ctx.seller
    const buyerOut: VerifiedTradeEvent[] = []
    const sellerOut: VerifiedTradeEvent[] = []
    const emit = (who: 'buyer' | 'seller', type: Parameters<typeof applyLocalAction>[3], body: Record<string, unknown> = {}) => {
      if (who === 'buyer') {
        const res = applyLocalAction(buyer, ctx.buyerSession, 'buyer', type, body)
        buyer = res.stored
        buyerOut.push(res.event)
        return res.event
      }
      const res = applyLocalAction(seller, ctx.sellerSession, 'seller', type, body)
      seller = res.stored
      sellerOut.push(res.event)
      return res.event
    }

    // Buyer draft resyncs before the offer.
    emit('buyer', 'trade.resync', { missingFrom: 1 })
    emit('buyer', 'trade.ack')
    const offer = emit('buyer', 'trade.offer', offerBodyFor(buyer, ctx.buyerSession))
    expect(offer.envelope.seq).toBe(1)
    emit('buyer', 'trade.resync', { missingFrom: 1 })

    // Seller drops every buyer control event; only state events are delivered.
    seller = applyVerifiedEvent(seller, offer, ctx.sellerSession).stored
    expect(seller.trade.stage).toBe('offered')
    expect(seller.bufferedEvents ?? []).toEqual([])

    // Seller resyncs/acks before its first state event (accept).
    for (let i = 0; i < 27; i += 1) emit('seller', i % 2 ? 'trade.ack' : 'trade.resync', { missingFrom: 1 })
    const accept = emit('seller', 'trade.accept', { sellerArkPk: seller.actors.sellerArkPk })
    expect(accept.envelope.seq).toBe(1)
    emit('seller', 'trade.ack')
    const sellerChat = emit('seller', 'trade.chat', { text: 'Accepted', msgId: 'msg_s1' })
    expect(sellerChat.envelope.seq).toBe(2)
    emit('seller', 'trade.resync', { missingFrom: 1 })
    const sellerFund = emit('seller', 'trade.fund_psbt', { role: 'seller', sats: seller.trade.payoff.sellerBond })
    expect(sellerFund.envelope.seq).toBe(3)

    for (const event of sellerOut.filter((item) => !isControl(item))) {
      buyer = applyVerifiedEvent(buyer, event, ctx.buyerSession).stored
    }
    expect(buyer.trade.stage).toBe('boarding')
    expect(buyer.trade.sellerBoarded).toBe(true)
    expect(buyer.bufferedEvents ?? []).toEqual([])
    expect(buyer.trade.chat?.some((item) => item.text === 'Accepted')).toBe(true)

    // Control events stay valid envelopes (seq >= 1) and are marked out-of-band.
    for (const event of [...buyerOut, ...sellerOut].filter(isControl)) {
      expect(event.envelope.seq).toBeGreaterThanOrEqual(1)
      expect(event.envelope.body.controlOutOfBand).toBe(true)
      expect(verified(event)).not.toBeNull()
    }
  })

  it('applies out-of-band control events that arrive, without advancing or gapping the state sequence', () => {
    const ctx = setup('trade_control_delivered')
    let buyer = ctx.buyer
    let seller = ctx.seller
    buyer = applyLocalAction(buyer, ctx.buyerSession, 'buyer', 'trade.offer', offerBodyFor(buyer, ctx.buyerSession)).stored
    seller = applyVerifiedEvent(seller, verified(buyer.events!.at(-1)!), ctx.sellerSession).stored
    const pre = applyLocalAction(seller, ctx.sellerSession, 'seller', 'trade.resync', { missingFrom: 1 })
    seller = pre.stored
    buyer = applyVerifiedEvent(buyer, pre.event, ctx.buyerSession).stored
    const accept = applyLocalAction(seller, ctx.sellerSession, 'seller', 'trade.accept', { sellerArkPk: seller.actors.sellerArkPk })
    seller = accept.stored
    const ack = applyLocalAction(seller, ctx.sellerSession, 'seller', 'trade.ack')
    seller = ack.stored
    buyer = applyVerifiedEvent(buyer, ack.event, ctx.buyerSession).stored
    buyer = applyVerifiedEvent(buyer, accept.event, ctx.buyerSession).stored
    expect(buyer.trade.stage).toBe('accepted')
    expect(buyer.bufferedEvents ?? []).toEqual([])
  })
})

describe('legacy control-event gaps (trade_9f9390f22381aff1 buyer side)', () => {
  /** Buyer at offered; seller emitted legacy resyncs at seq 1-27, then accept 28, chat 29, fund_psbt 30. */
  function buyerSide() {
    const ctx = setup('trade_9f9390f22381aff1')
    let buyer = ctx.buyer
    let seller = ctx.seller
    buyer = applyLocalAction(buyer, ctx.buyerSession, 'buyer', 'trade.offer', offerBodyFor(buyer, ctx.buyerSession)).stored
    seller = applyVerifiedEvent(seller, verified(buyer.events!.at(-1)!), ctx.sellerSession).stored
    const accept = applyLocalAction(seller, ctx.sellerSession, 'seller', 'trade.accept', { sellerArkPk: seller.actors.sellerArkPk })
    seller = accept.stored
    const chat = applyLocalAction(seller, ctx.sellerSession, 'seller', 'trade.chat', { text: 'Accepted', msgId: 'msg_s' })
    seller = chat.stored
    const fund = applyLocalAction(seller, ctx.sellerSession, 'seller', 'trade.fund_psbt', {
      role: 'seller',
      sats: seller.trade.payoff.sellerBond,
    })
    seller = fund.stored
    expect(buyer.trade.stage).toBe('offered')
    return {
      ctx,
      buyer,
      accept: legacy(accept.event, 28),
      chat: legacy(chat.event, 29),
      fund: legacy(fund.event, 30),
    }
  }

  it('applies seller accept, chat, and fund_psbt even though seller seq 1-27 never arrive', () => {
    const s = buyerSide()
    let buyer = s.buyer
    buyer = applyVerifiedEvent(buyer, s.accept, s.ctx.buyerSession).stored
    buyer = applyVerifiedEvent(buyer, s.chat, s.ctx.buyerSession).stored
    buyer = applyVerifiedEvent(buyer, s.fund, s.ctx.buyerSession).stored
    expect(buyer.trade.stage).toBe('boarding')
    expect(buyer.trade.sellerBoarded).toBe(true)
    expect(buyer.bufferedEvents ?? []).toEqual([])
    expect(buyer.trade.chat?.some((item) => item.text === 'Accepted')).toBe(true)
  })

  it('heals an already-saved stuck buyer trade on reload', () => {
    const s = buyerSide()
    const stuck: StoredTrade = JSON.parse(JSON.stringify(s.buyer))
    stuck.bufferedEvents = [s.accept, s.chat, s.fund].map((event) => ({
      rumorId: event.rumorId,
      authorTradePubkey: event.authorTradePubkey,
      createdAt: event.createdAt,
      envelope: event.envelope,
    }))
    expect(stuck.trade.stage).toBe('offered')
    const healed = healStoredTrade(stuck)
    expect(healed.trade.stage).toBe('boarding')
    expect(healed.trade.sellerBoarded).toBe(true)
    expect(healed.bufferedEvents ?? []).toEqual([])
  })

  it('still buffers a genuine mid-stream state gap and asks for a resync', () => {
    const s = buyerSide()
    let buyer = s.buyer
    // Seller accept (state seq 1) delivered normally.
    const accept = { ...s.accept, envelope: { ...s.accept.envelope, seq: 1 } }
    buyer = applyVerifiedEvent(buyer, accept, s.ctx.buyerSession).stored
    expect(buyer.trade.stage).toBe('accepted')
    // Seller chat (seq 2) is missing; fund_psbt (seq 3) arrives.
    const fund = { ...s.fund, envelope: { ...s.fund.envelope, seq: 3 } }
    const result = applyVerifiedEvent(buyer, fund, s.ctx.buyerSession)
    expect(result.buffered).toBe(true)
    expect(result.needsResync).toBe(true)
    expect(result.stored.trade.stage).toBe('accepted')
    expect(result.stored.bufferedEvents?.length).toBe(1)
  })

  it('does not skip a gap when the earliest buffered event is not valid for the current stage', () => {
    const s = buyerSide()
    // Buyer still offered; seller fund_psbt cannot apply before accept, so keep waiting for resync.
    const fund = { ...s.fund, envelope: { ...s.fund.envelope, seq: 30 } }
    const result = applyVerifiedEvent(s.buyer, fund, s.ctx.buyerSession)
    expect(result.stored.trade.stage).toBe('offered')
    expect(result.stored.bufferedEvents?.length).toBe(1)
    expect(result.needsResync).toBe(true)
  })
})

describe('legacy mid-stream control-event gaps (trade_9f9390f22381aff1 seller side)', () => {
  /**
   * Seller applied buyer offer (legacy seq 3) and chat (seq 4), then accepted and locked its bond
   * (boarding). Buyer legacy resyncs arrived at seq 5-10, 12-14, 16, 18 (11, 15, 17 lost), then the
   * buyer's deposit trade.fund_psbt (19, 20) and chat "Paid" (21).
   */
  function sellerSide() {
    const ctx = setup('trade_9f9390f22381aff1_seller')
    let buyer = ctx.buyer
    let seller = ctx.seller
    const offer = applyLocalAction(buyer, ctx.buyerSession, 'buyer', 'trade.offer', offerBodyFor(buyer, ctx.buyerSession))
    buyer = offer.stored
    seller = applyVerifiedEvent(seller, legacy(offer.event, 3), ctx.sellerSession).stored
    const hi = applyLocalAction(buyer, ctx.buyerSession, 'buyer', 'trade.chat', { text: 'Hi Greg', msgId: 'msg_hi' })
    buyer = hi.stored
    seller = applyVerifiedEvent(seller, legacy(hi.event, 4), ctx.sellerSession).stored
    const accept = applyLocalAction(seller, ctx.sellerSession, 'seller', 'trade.accept', { sellerArkPk: seller.actors.sellerArkPk })
    seller = accept.stored
    buyer = applyVerifiedEvent(buyer, accept.event, ctx.buyerSession).stored
    const sellerFund = applyLocalAction(seller, ctx.sellerSession, 'seller', 'trade.fund_psbt', {
      role: 'seller',
      sats: seller.trade.payoff.sellerBond,
    })
    seller = sellerFund.stored
    buyer = applyVerifiedEvent(buyer, sellerFund.event, ctx.buyerSession).stored
    expect(seller.trade.stage).toBe('boarding')

    const resync = applyLocalAction(buyer, ctx.buyerSession, 'buyer', 'trade.resync', { missingFrom: 1 })
    buyer = resync.stored
    const arrived = [5, 6, 7, 8, 9, 10, 12, 13, 14, 16, 18]
    const resyncs = arrived.map((seq) => legacy(resync.event, seq))

    const fund1 = applyLocalAction(buyer, ctx.buyerSession, 'buyer', 'trade.fund_psbt', {
      role: 'buyer',
      sats: buyer.trade.payoff.buyerTotal,
    })
    buyer = fund1.stored
    const fund2 = applyLocalAction(buyer, ctx.buyerSession, 'buyer', 'trade.fund_psbt', {
      role: 'buyer',
      sats: buyer.trade.payoff.buyerTotal,
    })
    buyer = fund2.stored
    const paid = applyLocalAction(buyer, ctx.buyerSession, 'buyer', 'trade.chat', { text: 'Paid', msgId: 'msg_paid' })
    buyer = paid.stored
    return {
      ctx,
      seller,
      resyncs,
      fund1: legacy(fund1.event, 19),
      fund2: legacy(fund2.event, 20),
      paid: legacy(paid.event, 21),
    }
  }

  it('applies the buyer deposit and chat buffered behind lost legacy resync seqs 11, 15, 17', () => {
    const s = sellerSide()
    let seller = s.seller
    for (const event of s.resyncs) seller = applyVerifiedEvent(seller, event, s.ctx.sellerSession).stored
    seller = applyVerifiedEvent(seller, s.fund1, s.ctx.sellerSession).stored
    seller = applyVerifiedEvent(seller, s.fund2, s.ctx.sellerSession).stored
    seller = applyVerifiedEvent(seller, s.paid, s.ctx.sellerSession).stored
    expect(seller.bufferedEvents ?? []).toEqual([])
    expect(seller.trade.buyerBoarded).toBe(true)
    expect(seller.trade.chat?.some((item) => item.text === 'Paid')).toBe(true)
  })

  it('heals an already-saved stuck seller trade on reload', () => {
    const s = sellerSide()
    const stuck: StoredTrade = JSON.parse(JSON.stringify(s.seller))
    stuck.events = [
      ...(stuck.events ?? []),
      ...s.resyncs.map((event) => ({
        rumorId: event.rumorId,
        authorTradePubkey: event.authorTradePubkey,
        createdAt: event.createdAt,
        envelope: event.envelope,
      })),
    ]
    stuck.bufferedEvents = [s.fund1, s.fund2, s.paid].map((event) => ({
      rumorId: event.rumorId,
      authorTradePubkey: event.authorTradePubkey,
      createdAt: event.createdAt,
      envelope: event.envelope,
    }))
    expect(stuck.trade.buyerBoarded).toBeFalsy()
    const healed = healStoredTrade(stuck)
    expect(healed.bufferedEvents ?? []).toEqual([])
    expect(healed.trade.buyerBoarded).toBe(true)
    expect(healed.trade.chat?.some((item) => item.text === 'Paid')).toBe(true)
  })

  it('still buffers a genuine mid-stream buyer state gap when the buyer sent no legacy control events', () => {
    const s = sellerSide()
    let seller = s.seller
    // Current-build buyer: deposit seq 5 missing, seq 6 arrives.
    const fund = { ...s.fund1, rumorId: s.fund1.rumorId + '-clean', envelope: { ...s.fund1.envelope, seq: 6 } }
    const result = applyVerifiedEvent(seller, fund, s.ctx.sellerSession)
    expect(result.buffered).toBe(true)
    expect(result.needsResync).toBe(true)
    expect(result.stored.trade.buyerBoarded).toBeFalsy()
    expect(result.stored.bufferedEvents?.length).toBe(1)
    const healed = healStoredTrade(JSON.parse(JSON.stringify(result.stored)))
    expect(healed.bufferedEvents?.length).toBe(1)
    expect(healed.trade.buyerBoarded).toBeFalsy()
  })

  it('does not skip a legacy mid-stream gap when the earliest buffered state event is invalid for the stage', () => {
    const s = sellerSide()
    let seller = s.seller
    for (const event of s.resyncs) seller = applyVerifiedEvent(seller, event, s.ctx.sellerSession).stored
    // A second buyer offer cannot apply mid-trade, so keep waiting instead of skipping.
    const offerAgain: VerifiedTradeEvent = {
      ...s.paid,
      rumorId: s.paid.rumorId + '-offer',
      envelope: {
        ...s.paid.envelope,
        type: 'trade.offer',
        seq: 19,
        body: { ...(seller.events!.find((e) => e.envelope.type === 'trade.offer')!.envelope.body) },
      },
    }
    const result = applyVerifiedEvent(seller, offerAgain, s.ctx.sellerSession)
    expect(result.stored.bufferedEvents?.length).toBe(1)
  })

  const record = (event: VerifiedTradeEvent) => ({
    rumorId: event.rumorId,
    authorTradePubkey: event.authorTradePubkey,
    createdAt: event.createdAt,
    envelope: event.envelope,
  })

  function stuckSeller(order: (s: ReturnType<typeof sellerSide>) => VerifiedTradeEvent[]) {
    const s = sellerSide()
    const stuck: StoredTrade = JSON.parse(JSON.stringify(s.seller))
    stuck.events = [...(stuck.events ?? []), ...s.resyncs.map(record)]
    stuck.bufferedEvents = order(s).map(record)
    return { s, stuck }
  }

  const appliedSeqs = (stored: StoredTrade) =>
    (stored.events ?? [])
      .filter((event) => event.envelope.seq >= 19)
      .map((event) => `${event.envelope.type}:${event.envelope.seq}`)
      .sort()

  it('heals buffered deposit events stored newest-first behind a later chat', () => {
    const { stuck } = stuckSeller((s) => [s.paid, s.fund2, s.fund1])
    const healed = healStoredTrade(stuck)
    expect(healed.trade.buyerBoarded).toBe(true)
    expect(healed.bufferedEvents ?? []).toEqual([])
    expect(appliedSeqs(healed)).toEqual(['trade.chat:21', 'trade.fund_psbt:19', 'trade.fund_psbt:20'])
    expect(healed.trade.chat?.some((item) => item.text === 'Paid')).toBe(true)
  })

  it('heals buffered deposit events stored out of order ahead of the chat', () => {
    const { stuck } = stuckSeller((s) => [s.fund2, s.fund1, s.paid])
    const healed = healStoredTrade(stuck)
    expect(healed.trade.buyerBoarded).toBe(true)
    expect(healed.bufferedEvents ?? []).toEqual([])
    expect(appliedSeqs(healed)).toEqual(['trade.chat:21', 'trade.fund_psbt:19', 'trade.fund_psbt:20'])
  })

  it('does not let a standalone chat behind a legacy gap jump past an unarrived deposit', () => {
    const { s, stuck } = stuckSeller((s) => [s.paid])
    const healed = healStoredTrade(stuck)
    expect(healed.trade.buyerBoarded).toBeFalsy()
    expect((healed.bufferedEvents ?? []).map((event) => event.envelope.seq)).toEqual([21])
    expect(appliedSeqs(healed)).toEqual([])

    let seller = applyVerifiedEvent(healed, s.fund1, s.ctx.sellerSession).stored
    seller = applyVerifiedEvent(seller, s.fund2, s.ctx.sellerSession).stored
    expect(seller.trade.buyerBoarded).toBe(true)
    expect(seller.bufferedEvents ?? []).toEqual([])
    expect(appliedSeqs(seller)).toEqual(['trade.chat:21', 'trade.fund_psbt:19', 'trade.fund_psbt:20'])
    expect(seller.trade.chat?.some((item) => item.text === 'Paid')).toBe(true)
  })

  it('does not let a live chat behind a legacy gap jump past an unarrived deposit', () => {
    const s = sellerSide()
    let seller = s.seller
    for (const event of s.resyncs) seller = applyVerifiedEvent(seller, event, s.ctx.sellerSession).stored
    seller = applyVerifiedEvent(seller, s.paid, s.ctx.sellerSession).stored
    expect((seller.bufferedEvents ?? []).map((event) => event.envelope.seq)).toEqual([21])
    seller = applyVerifiedEvent(seller, s.fund1, s.ctx.sellerSession).stored
    seller = applyVerifiedEvent(seller, s.fund2, s.ctx.sellerSession).stored
    expect(seller.trade.buyerBoarded).toBe(true)
    expect(seller.bufferedEvents ?? []).toEqual([])
    expect(appliedSeqs(seller)).toEqual(['trade.chat:21', 'trade.fund_psbt:19', 'trade.fund_psbt:20'])
  })
})
