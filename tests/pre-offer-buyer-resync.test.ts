import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { createLiveActors } from '../src/sandbox/engine'
import { sampleListings } from '../src/sandbox/samples'
import {
  applyLocalAction,
  applyVerifiedEvent,
  buyerTradeKey,
  createOfferTrade,
  healStoredTrade,
  offerBodyFor,
  peerTradeKey,
  resyncMissingFrom,
} from '../src/protocol/tradeRuntime'
import { verifyTradeEvent, type VerifiedTradeEvent } from '../src/protocol/tradeReducer'
import { buildProtocolSyncLog } from '../src/lib/protocolSyncLog'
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

/**
 * Reproduces trade_9f9390f22381aff1: the buyer opened a draft trade, emitted two trade.resync
 * events (seq 1, 2) that the seller dropped as "unknown trade", then sent trade.offer (seq 3)
 * and trade.chat (seq 4).
 */
function scenario() {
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
  let buyer = createOfferTrade({
    listing,
    tradeId: 'trade_9f9390f22381aff1',
    session: buyerSession,
    demo: false,
    userRole: 'buyer',
    actors: buyerActors,
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: '',
  })
  const buyerEvents: VerifiedTradeEvent[] = []
  for (const missingFrom of [1, 1]) {
    const res = applyLocalAction(buyer, buyerSession, 'buyer', 'trade.resync', { missingFrom })
    buyer = res.stored
    buyerEvents.push(res.event)
  }
  const offer = applyLocalAction(buyer, buyerSession, 'buyer', 'trade.offer', offerBodyFor(buyer, buyerSession))
  buyer = offer.stored
  buyerEvents.push(offer.event)
  const chat = applyLocalAction(buyer, buyerSession, 'buyer', 'trade.chat', { text: 'Hi Greg', msgId: 'msg_1' })
  buyer = chat.stored
  buyerEvents.push(chat.event)

  // Seller bootstraps the trade from the incoming offer, exactly like ingestTradeWrapNow.
  let seller = createOfferTrade({
    listing,
    tradeId: 'trade_9f9390f22381aff1',
    session: sellerSession,
    demo: false,
    userRole: 'seller',
    actors: createLiveActors(listing, sellerSession, 'seller'),
    buyerLud16: '',
    sellerLud16: 'seller@strike.me',
  })
  return { buyer, seller, buyerEvents, buyerTrade, sellerTrade, sellerSession, listing }
}

describe('pre-offer buyer resync deadlock (trade_9f9390f22381aff1)', () => {
  it('never aliases the buyer trade key to the seller trade key when the seller bootstraps a trade', () => {
    const { seller, sellerTrade } = scenario()
    expect(seller.actors.buyerTradePubkey).not.toBe(sellerTrade.pubkey)
    expect(seller.buyerTradePubkey).not.toBe(sellerTrade.pubkey)
  })

  it('resolves the buyer key from the buffered offer even after the seller sent many local resyncs', () => {
    const ctx = scenario()
    let seller = ctx.seller
    // Offer (seq 3) and chat (seq 4) arrive; seq 1-2 are missing, so both are buffered.
    seller = applyVerifiedEvent(seller, ctx.buyerEvents[2], ctx.sellerSession).stored
    seller = applyVerifiedEvent(seller, ctx.buyerEvents[3], ctx.sellerSession).stored
    expect(buyerTradeKey(seller)).toBe(ctx.buyerTrade.pubkey)
    expect(peerTradeKey(seller, 'seller')).toBe(ctx.buyerTrade.pubkey)

    // Seller emits many local resyncs; missingFrom must still track the buyer's sequence.
    for (let i = 0; i < 5; i += 1) {
      const peer = peerTradeKey(seller, 'seller')
      // The buffered offer heals on arrival, so the buyer sequence is the applied offer/chat, never the seller's own.
      expect(peer).toBe(ctx.buyerTrade.pubkey)
      seller = applyLocalAction(seller, ctx.sellerSession, 'seller', 'trade.resync', {
        missingFrom: resyncMissingFrom(seller, peer),
      }).stored
    }
    const log = buildProtocolSyncLog({ stored: seller, localTradePubkey: ctx.sellerTrade.pubkey })
    expect(log.sequences.buyerSeq).not.toBe(log.sequences.sellerSeq)
    // Local trade.resync events are control events and do not consume the seller's state seq.
    expect(log.sequences.sellerSeq).toBe(0)
  })

  it('applies the buffered offer and chat once buyer seq 1-2 arrive', () => {
    const ctx = scenario()
    let seller = ctx.seller
    seller = applyVerifiedEvent(seller, ctx.buyerEvents[2], ctx.sellerSession).stored
    seller = applyVerifiedEvent(seller, ctx.buyerEvents[3], ctx.sellerSession).stored
    seller = applyVerifiedEvent(seller, ctx.buyerEvents[0], ctx.sellerSession).stored
    seller = applyVerifiedEvent(seller, ctx.buyerEvents[1], ctx.sellerSession).stored
    expect(seller.trade.stage).toBe('offered')
    expect(seller.bufferedEvents ?? []).toEqual([])
    expect(seller.trade.chat?.some((item) => item.text === 'Hi Greg')).toBe(true)
  })

  it('heals the buffered offer on its own when the missing prefix can never be replayed', () => {
    const ctx = scenario()
    let seller = ctx.seller
    seller = applyVerifiedEvent(seller, ctx.buyerEvents[2], ctx.sellerSession).stored
    seller = applyVerifiedEvent(seller, ctx.buyerEvents[3], ctx.sellerSession).stored
    expect(seller.trade.stage).toBe('offered')
    expect(seller.bufferedEvents ?? []).toEqual([])
  })

  it('self-heals a legacy stuck trade whose actors.buyerTradePubkey is the seller key', () => {
    const ctx = scenario()
    let seller = ctx.seller
    seller = applyVerifiedEvent(seller, ctx.buyerEvents[2], ctx.sellerSession).stored
    seller = applyVerifiedEvent(seller, ctx.buyerEvents[3], ctx.sellerSession).stored
    for (let i = 0; i < 20; i += 1) {
      seller = applyLocalAction(seller, ctx.sellerSession, 'seller', 'trade.resync', { missingFrom: i + 1 }).stored
    }
    // Reconstruct the corrupted legacy record: offer + chat buffered, buyer key aliased to seller.
    const legacy: StoredTrade = JSON.parse(JSON.stringify(seller))
    legacy.trade = { ...legacy.trade, stage: 'idle', chat: [] }
    legacy.bufferedEvents = [ctx.buyerEvents[2], ctx.buyerEvents[3]].map((event) => ({
      rumorId: event.rumorId,
      authorTradePubkey: event.authorTradePubkey,
      createdAt: event.createdAt,
      envelope: event.envelope,
    }))
    legacy.events = (legacy.events ?? []).filter((event) => event.authorTradePubkey === ctx.sellerTrade.pubkey)
    legacy.buyerTradePubkey = ''
    legacy.trade.buyerTradePubkey = ''
    legacy.actors = { ...legacy.actors, buyerTradePubkey: ctx.sellerTrade.pubkey }

    expect(peerTradeKey(legacy, 'seller')).toBe(ctx.buyerTrade.pubkey)
    expect(peerTradeKey(legacy, 'seller')).not.toBe(ctx.sellerTrade.pubkey)
    const log = buildProtocolSyncLog({ stored: legacy, localTradePubkey: ctx.sellerTrade.pubkey })
    // Buyer resyncs no longer consume seq, so the offer is buyer state seq 1 and the chat seq 2.
    // The log re-reduces the stored events, so the buffered offer and chat heal here too.
    expect(log.sequences.buyerSeq).toBe(2)
    // Seller only emitted legacy trade.resync control events, which no longer count as state seq.
    expect(log.sequences.sellerSeq).toBe(0)

    const healed = healStoredTrade(legacy)
    expect(healed.trade.stage).toBe('offered')
    expect(healed.bufferedEvents ?? []).toEqual([])
    expect(healed.actors.buyerTradePubkey).toBe(ctx.buyerTrade.pubkey)
    expect(healed.trade.chat?.some((item) => item.text === 'Hi Greg')).toBe(true)
  })
})
