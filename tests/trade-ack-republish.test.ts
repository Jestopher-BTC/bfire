/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import {
  applyLocalAction,
  applyVerifiedEvent,
  createOfferTrade,
  healStoredTrade,
  localRumorId,
  offerBodyFor,
  pendingResend,
  peerAckedSeq,
  stampPeerAck,
} from '../src/protocol/tradeRuntime'
import { verifyTradeEvent, type VerifiedTradeEvent } from '../src/protocol/tradeReducer'
import { createTradeSyncPolicy, decideIncomingTradeSync } from '../src/protocol/tradeSyncPolicy'
import {
  UNACKED_REPUBLISH_CAP_MS,
  stuckMessageEventMath,
  unackedRepublishDelayMs,
} from '../src/protocol/unackedRepublish'
import { markTradeDeliverySending, publishedWrapsFor, tradeDeliveriesFor } from '../src/protocol/tradeOutbox'
import { publishLiveTrade } from '../src/nostr/tradeSync'
import { resetWrapRelayAcks } from '../src/nostr/wrapRelayAcks'
import type { RelayClient } from '../src/nostr/relays'
import { buildProtocolSyncLog } from '../src/lib/protocolSyncLog'
import type { Session, StoredTrade } from '../src/types'

const listing = sampleListings()[0]

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function verified(event: NonNullable<StoredTrade['events']>[number]): VerifiedTradeEvent {
  return verifyTradeEvent({
    rumorId: event.rumorId,
    authorTradePubkey: event.authorTradePubkey,
    createdAt: event.createdAt,
    payload: event.envelope,
  })!
}

function openTrade() {
  const buyer = keys()
  const seller = keys()
  const listingWithTrade = { ...listing, tradePubkey: seller.pubkey, pubkey: seller.pubkey }
  const actors = {
    buyerSecret: buyer.secret,
    sellerSecret: seller.secret,
    buyerPubkey: buyer.pubkey,
    sellerPubkey: seller.pubkey,
    buyerArkSecret: bytesToHex(generateSecretKey()),
    sellerArkSecret: bytesToHex(generateSecretKey()),
    buyerArkPk: getPublicKey(generateSecretKey()),
    sellerArkPk: getPublicKey(generateSecretKey()),
    buyerTradePubkey: buyer.pubkey,
    sellerTradePubkey: seller.pubkey,
    buyerTradeSecret: buyer.secret,
    sellerTradeSecret: seller.secret,
  }
  let buyerStored = createOfferTrade({
    listing: listingWithTrade,
    tradeId: 'trade_pre_outbox',
    session: null,
    demo: false,
    userRole: 'buyer',
    actors,
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
  let sellerStored = createOfferTrade({
    listing: listingWithTrade,
    tradeId: 'trade_pre_outbox',
    session: null,
    demo: false,
    userRole: 'seller',
    actors,
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
  buyerStored = applyLocalAction(buyerStored, null, 'buyer', 'trade.offer', offerBodyFor(buyerStored, null)).stored
  sellerStored = applyVerifiedEvent(sellerStored, verified(buyerStored.events!.at(-1)!)).stored
  sellerStored = applyLocalAction(sellerStored, null, 'seller', 'trade.accept', {
    sellerArkPk: actors.sellerArkPk,
  }).stored
  buyerStored = applyVerifiedEvent(buyerStored, verified(sellerStored.events!.at(-1)!)).stored
  return { buyer, seller, buyerStored, sellerStored }
}

/** Buyer seq 1 is the offer. Eight more chats bring the buyer to seq 10. */
function buyerThroughSeq10() {
  const opened = openTrade()
  let { buyerStored, sellerStored } = opened
  for (let seq = 2; seq <= 10; seq += 1) {
    buyerStored = applyLocalAction(buyerStored, null, 'buyer', 'trade.chat', {
      text: `buyer ${seq}`,
      msgId: `msg_buyer_${seq}`,
    }).stored
  }
  for (const event of buyerStored.events ?? []) {
    if (event.authorTradePubkey !== opened.buyer.pubkey) continue
    if (event.envelope.seq > 8) continue
    sellerStored = applyVerifiedEvent(sellerStored, verified(event)).stored
  }
  sellerStored = applyLocalAction(sellerStored, null, 'seller', 'trade.chat', {
    text: 'seen through 8',
    msgId: 'msg_seller_ack_8',
  }).stored
  const sellerAck = sellerStored.events!.at(-1)!
  expect(sellerAck.envelope.ackSeq).toBe(8)
  buyerStored = applyVerifiedEvent(buyerStored, verified(sellerAck)).stored
  return { ...opened, buyerStored, sellerStored }
}

function buyerSession(buyer: { secret: string; pubkey: string }): Session {
  return {
    method: 'local',
    pubkey: buyer.pubkey,
    npub: 'npub1test',
    lud16: 'buyer@wallet.com',
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
    tradeSecretHex: buyer.secret,
    tradePubkey: buyer.pubkey,
    vaultUnlocked: true,
  }
}

function recordingClient(accept: (relay: string) => boolean) {
  const calls: { id: string; relay: string }[] = []
  const client: RelayClient = {
    publish(relays, event) {
      return relays.map((relay) => {
        calls.push({ id: event.id, relay })
        return accept(relay) ? Promise.resolve(relay) : Promise.reject(new Error('rejected'))
      })
    },
    querySync: async () => [],
  }
  return { client, calls }
}

describe('peer ack republish', () => {
  beforeEach(() => {
    localStorage.clear()
    resetWrapRelayAcks()
  })

  it('reuses the same signed wrap ids on retry and does not create a new wrap', async () => {
    const { buyer, buyerStored } = buyerThroughSeq10()
    const offer = buyerStored.events!.find(
      (event) => event.authorTradePubkey === buyer.pubkey && event.envelope.seq === 9,
    )!
    markTradeDeliverySending({
      rumorId: offer.rumorId,
      tradeId: buyerStored.id,
      type: offer.envelope.type,
      seq: offer.envelope.seq,
    })
    const relays = ['wss://relay.primal.net', 'wss://nos.lol']
    const first = recordingClient(() => true)
    const published = await publishLiveTrade(buyerStored, buyerSession(buyer), relays, {
      envelope: offer.envelope,
      client: first.client,
    })
    const ids = published.wraps.map((wrap) => wrap.id)
    expect(ids.length).toBe(2)
    expect(new Set(ids).size).toBe(2)
    expect(publishedWrapsFor(offer.rumorId).map((wrap) => wrap.id)).toEqual(ids)

    const second = recordingClient(() => true)
    const again = await publishLiveTrade(buyerStored, buyerSession(buyer), relays, {
      envelope: offer.envelope,
      client: second.client,
    })
    expect(again.wraps.map((wrap) => wrap.id)).toEqual(ids)
    expect(publishedWrapsFor(offer.rumorId).map((wrap: NostrEvent) => wrap.id)).toEqual(ids)
    // Both relays already OK'd these event ids in this session, so the retry sends nothing.
    expect(second.calls).toEqual([])
  })

  it('retries only relays that have not OK\'d that event id', async () => {
    const { buyer, buyerStored } = buyerThroughSeq10()
    const offer = buyerStored.events!.find(
      (event) => event.authorTradePubkey === buyer.pubkey && event.envelope.seq === 9,
    )!
    markTradeDeliverySending({
      rumorId: offer.rumorId,
      tradeId: buyerStored.id,
      type: offer.envelope.type,
      seq: offer.envelope.seq,
    })
    const relays = ['wss://relay.primal.net', 'wss://nos.lol']
    const first = recordingClient((relay) => relay.includes('primal'))
    const published = await publishLiveTrade(buyerStored, buyerSession(buyer), relays, {
      envelope: offer.envelope,
      client: first.client,
    })
    const ids = new Set(published.wraps.map((wrap) => wrap.id))
    const second = recordingClient(() => true)
    await publishLiveTrade(buyerStored, buyerSession(buyer), relays, {
      envelope: offer.envelope,
      client: second.client,
    })
    expect(second.calls.length).toBeGreaterThan(0)
    expect(second.calls.every((call) => ids.has(call.id))).toBe(true)
    expect(second.calls.every((call) => call.relay.includes('nos.lol'))).toBe(true)
  })

  it('republishes pre-outbox seqs 9 and 10 after an upgrade until the peer acks them', () => {
    const { buyer, buyerStored } = buyerThroughSeq10()
    const upgraded = stampPeerAck(healStoredTrade({ ...buyerStored, peerAckSeq: undefined }), buyer.pubkey)

    expect(tradeDeliveriesFor(upgraded.id)).toEqual([])
    expect(upgraded.peerAckSeq).toBe(8)
    expect(peerAckedSeq(upgraded, buyer.pubkey)).toBe(8)
    expect(pendingResend(upgraded, buyer.pubkey).map((event) => event.envelope.seq)).toEqual([9, 10])

    const log = buildProtocolSyncLog({ stored: upgraded, localTradePubkey: buyer.pubkey })
    expect(log.sequences.peerAckSeq).toBe(8)
    expect(log.sequences.pendingSeqs).toEqual([9, 10])
    expect(log.deliveries).toEqual([])
  })

  it('stops republishing once the peer ack covers the latest local seq', () => {
    const { buyer, sellerStored, buyerStored } = buyerThroughSeq10()
    let seller = sellerStored
    let buyerNext = buyerStored
    for (const seq of [9, 10]) {
      const missed = buyerStored.events!.find(
        (event) => event.authorTradePubkey === buyer.pubkey && event.envelope.seq === seq,
      )!
      seller = applyVerifiedEvent(seller, verified(missed)).stored
    }
    seller = applyLocalAction(seller, null, 'seller', 'trade.ack').stored
    const ack = seller.events!.at(-1)!
    expect(ack.envelope.ackSeq).toBe(10)
    buyerNext = applyVerifiedEvent(buyerNext, verified(ack)).stored
    const stamped = stampPeerAck(buyerNext, buyer.pubkey)
    expect(stamped.peerAckSeq).toBe(10)
    expect(pendingResend(stamped, buyer.pubkey)).toEqual([])
  })

  it('dedupes a republished rumor and still acks the highest contiguous seq', () => {
    const { buyer, buyerStored, sellerStored } = buyerThroughSeq10()
    const missed = buyerStored.events!.find(
      (event) => event.authorTradePubkey === buyer.pubkey && event.envelope.seq === 9,
    )!
    const first = applyVerifiedEvent(sellerStored, verified(missed))
    expect(first.applied).toBe(true)
    expect(first.duplicate).toBe(false)

    const replay = verified(missed)
    expect(localRumorId(replay.authorTradePubkey, replay.envelope, replay.createdAt)).toBe(missed.rumorId)
    const second = applyVerifiedEvent(first.stored, replay)
    expect(second.duplicate).toBe(true)
    expect(second.applied).toBe(false)
    expect(second.stored.trade.chat?.filter((item) => item.msgId === 'msg_buyer_9')).toHaveLength(1)

    const policy = createTradeSyncPolicy()
    const decision = decideIncomingTradeSync({
      stored: second.stored,
      selfTradePubkey: first.stored.sellerTradePubkey || '',
      envelope: replay.envelope,
      authorTradePubkey: replay.authorTradePubkey,
      applied: second.applied,
      duplicate: second.duplicate,
      needsResync: second.needsResync,
      policy,
    })
    expect(decision.ack).toBe(true)
  })

  it('acks the contiguous seq and requests resync when a later seq arrives first', () => {
    const { buyer, buyerStored, sellerStored } = buyerThroughSeq10()
    const late = buyerStored.events!.find(
      (event) => event.authorTradePubkey === buyer.pubkey && event.envelope.seq === 10,
    )!
    const gap = applyVerifiedEvent(sellerStored, verified(late))
    expect(gap.needsResync).toBe(true)
    expect(gap.buffered).toBe(true)

    const policy = createTradeSyncPolicy()
    const decision = decideIncomingTradeSync({
      stored: gap.stored,
      selfTradePubkey: gap.stored.sellerTradePubkey || '',
      envelope: late.envelope,
      authorTradePubkey: late.authorTradePubkey,
      applied: gap.applied,
      duplicate: gap.duplicate,
      needsResync: gap.needsResync,
      policy,
    })
    expect(decision.ack).toBe(true)
    expect(decision.resync).toBe(true)
  })

  it('spaces unacked republishes at 30s, 2m, 10m, 30m, then every 30m', () => {
    expect(unackedRepublishDelayMs(0)).toBe(30_000)
    expect(unackedRepublishDelayMs(1)).toBe(120_000)
    expect(unackedRepublishDelayMs(2)).toBe(600_000)
    expect(unackedRepublishDelayMs(3)).toBe(1_800_000)
    expect(unackedRepublishDelayMs(4)).toBe(1_800_000)
    expect(unackedRepublishDelayMs(20)).toBe(UNACKED_REPUBLISH_CAP_MS)
    const day = stuckMessageEventMath(24 * 60 * 60 * 1000)
    expect(day.scheduledRepublishRounds).toBe(50)
    expect(day.previousRepublishRounds).toBe(3600)
    expect(day.previousNewEventIds).toBe(7200)
    expect(day.reusedEventIds).toBe(2)
  })

  it('stops selecting a message once the peer ack covers it', () => {
    const { buyer, buyerStored, sellerStored } = buyerThroughSeq10()
    let seller = sellerStored
    let buyerNext = buyerStored
    for (const seq of [9, 10]) {
      const missed = buyerStored.events!.find(
        (event) => event.authorTradePubkey === buyer.pubkey && event.envelope.seq === seq,
      )!
      seller = applyVerifiedEvent(seller, verified(missed)).stored
    }
    seller = applyLocalAction(seller, null, 'seller', 'trade.ack').stored
    buyerNext = applyVerifiedEvent(buyerNext, verified(seller.events!.at(-1)!)).stored
    expect(pendingResend(stampPeerAck(buyerNext, buyer.pubkey), buyer.pubkey)).toEqual([])
  })
})
