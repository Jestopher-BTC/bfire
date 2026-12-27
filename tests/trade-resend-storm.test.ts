import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import {
  applyLocalAction,
  applyVerifiedEvent,
  createOfferTrade,
  hashStoredTrade,
  offerBodyFor,
  pendingResend,
} from '../src/protocol/tradeRuntime'
import { verifyTradeEvent, type VerifiedTradeEvent } from '../src/protocol/tradeReducer'
import {
  TRADE_RESEND_COOLDOWN_MS,
  TRADE_RESEND_MAX_ATTEMPTS,
  createTradeSyncPolicy,
  decideIncomingTradeSync,
  isTradeControlType,
  shouldSynthesizeFundFinalize,
} from '../src/protocol/tradeSyncPolicy'
import type { Role, Session, StoredTrade } from '../src/types'
import type { TradeEventType } from '../src/protocol/tradeEnvelope'

const listing = sampleListings()[0]

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function sessionFor(
  main: { pubkey: string },
  trade: { secret: string; pubkey: string },
  lud16: string,
): Session {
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

interface Party {
  role: Role
  session: Session
  stored: StoredTrade
  publishes: TradeEventType[]
}

function makeParty(role: Role, session: Session, stored: StoredTrade): Party {
  return { role, session, stored, publishes: [] }
}

function verifiedFrom(event: { rumorId: string; authorTradePubkey: string; createdAt: number; envelope: VerifiedTradeEvent['envelope'] }) {
  return verifyTradeEvent({
    rumorId: event.rumorId,
    authorTradePubkey: event.authorTradePubkey,
    createdAt: event.createdAt,
    payload: event.envelope,
  })!
}

function ingest(
  party: Party,
  event: VerifiedTradeEvent,
  policy: ReturnType<typeof createTradeSyncPolicy>,
  options?: { rumorId?: string },
) {
  const verified = options?.rumorId ? { ...event, rumorId: options.rumorId } : event
  const applied = applyVerifiedEvent(party.stored, verified, party.session)
  if (!applied.applied && applied.duplicate) {
    const decision = decideIncomingTradeSync({
      stored: party.stored,
      selfTradePubkey: party.session.tradePubkey!,
      envelope: verified.envelope,
      authorTradePubkey: verified.authorTradePubkey,
      applied: applied.applied,
      duplicate: true,
      needsResync: applied.needsResync,
      policy,
    })
    return { duplicate: true, decision, published: [] as TradeEventType[] }
  }
  let next = applied.stored
  const published: TradeEventType[] = []
  if (shouldSynthesizeFundFinalize(next)) {
    const timeoutAt =
      (next.trade.acceptedAt ?? 1) + Math.min(next.trade.listing.timeoutSec, 60 * 60 * 24 * 7)
    const finalized = applyLocalAction(next, party.session, party.role, 'trade.fund_finalize', { timeoutAt })
    next = finalized.stored
    published.push('trade.fund_finalize')
    party.publishes.push('trade.fund_finalize')
    policy.markPublished(finalized.event.rumorId)
  }
  party.stored = next
  const decision = decideIncomingTradeSync({
    stored: next,
    selfTradePubkey: party.session.tradePubkey!,
    envelope: verified.envelope,
    authorTradePubkey: verified.authorTradePubkey,
    applied: applied.applied,
    duplicate: applied.duplicate,
    needsResync: applied.needsResync,
    policy,
  })
  if (decision.resync) {
    const resync = applyLocalAction(next, party.session, party.role, 'trade.resync', {
      missingFrom: verified.envelope.seq,
    })
    party.stored = resync.stored
    policy.markResync(next.id)
    policy.markPublished(resync.event.rumorId)
    published.push('trade.resync')
    party.publishes.push('trade.resync')
  }
  if (decision.respondToResync) {
    policy.markResyncResponse(next.id)
    for (const pending of policy.selectSends(pendingResend(party.stored, party.session.tradePubkey!))) {
      published.push(pending.envelope.type)
      party.publishes.push(pending.envelope.type)
      policy.markPublished(pending.rumorId)
    }
  } else if (!decision.resync && decision.ack) {
    policy.noteAckNeeded(next.id, verified.envelope.seq)
  }
  return { duplicate: false, decision, published }
}

function flushAck(party: Party, policy: ReturnType<typeof createTradeSyncPolicy>) {
  const seq = policy.takeAckSeq(party.stored.id)
  if (seq == null) return null
  const ack = applyLocalAction(party.stored, party.session, party.role, 'trade.ack')
  party.stored = ack.stored
  party.publishes.push('trade.ack')
  policy.markPublished(ack.event.rumorId)
  return ack.event
}

function publishLocal(party: Party, type: TradeEventType, body: Record<string, unknown> = {}) {
  const result = applyLocalAction(party.stored, party.session, party.role, type, body)
  party.stored = result.stored
  party.publishes.push(type)
  return result.event
}

describe('trade resend storm protections', () => {
  it('excludes trade.ack and trade.resync from pendingResend and keeps fund_finalize retryable', () => {
    const buyerTrade = keys()
    const sellerTrade = keys()
    const buyerMain = keys()
    const session = sessionFor(buyerMain, buyerTrade, 'buyer@strike.me')
    let stored = createOfferTrade({
      listing: { ...listing, tradePubkey: sellerTrade.pubkey },
      tradeId: 'trade_pending',
      session,
      demo: false,
      userRole: 'buyer',
      actors: {
        buyerSecret: '',
        sellerSecret: '',
        buyerPubkey: buyerMain.pubkey,
        sellerPubkey: listing.pubkey,
        buyerArkSecret: session.arkSecretHex,
        sellerArkSecret: '',
        buyerArkPk: session.arkPubkey,
        sellerArkPk: '',
        buyerTradePubkey: buyerTrade.pubkey,
        sellerTradePubkey: sellerTrade.pubkey,
      },
      buyerLud16: 'buyer@strike.me',
      sellerLud16: '',
    })
    stored = applyLocalAction(stored, session, 'buyer', 'trade.offer', offerBodyFor(stored, session)).stored
    stored = applyLocalAction(stored, session, 'buyer', 'trade.ack').stored
    stored = applyLocalAction(stored, session, 'buyer', 'trade.resync', { missingFrom: 1 }).stored

    const pending = pendingResend(stored, buyerTrade.pubkey)
    expect(pending.every((event) => !isTradeControlType(event.envelope.type))).toBe(true)
    expect(pending.map((event) => event.envelope.type)).toEqual(['trade.offer'])
    expect(stored.events!.some((event) => event.envelope.type === 'trade.ack')).toBe(true)
    expect(stored.events!.some((event) => event.envelope.type === 'trade.resync')).toBe(true)

    stored = applyLocalAction(stored, session, 'seller', 'trade.accept', { sellerArkPk: sellerTrade.pubkey }).stored
    stored = applyLocalAction(stored, session, 'buyer', 'trade.fund_psbt', { role: 'buyer' }).stored
    stored = applyLocalAction(stored, session, 'seller', 'trade.fund_psbt', { role: 'seller' }).stored
    stored = applyLocalAction(stored, session, 'buyer', 'trade.fund_finalize', {
      timeoutAt: (stored.trade.acceptedAt ?? 1) + listing.timeoutSec,
    }).stored
    expect(pendingResend(stored, buyerTrade.pubkey).some((event) => event.envelope.type === 'trade.fund_finalize')).toBe(
      true,
    )
  })

  it('rate-limits resends of the same rumor with exponential backoff and a hard cap', () => {
    let now = 1_000_000
    const policy = createTradeSyncPolicy(() => now)
    const rumorId = 'rumor-offer-1'
    expect(policy.shouldSend(rumorId)).toBe(true)
    policy.markPublished(rumorId)
    expect(policy.shouldSend(rumorId)).toBe(false)
    expect(policy.canResend(rumorId)).toBe(false)

    now += TRADE_RESEND_COOLDOWN_MS - 1
    expect(policy.canResend(rumorId)).toBe(false)
    now += 1
    expect(policy.canResend(rumorId)).toBe(true)
    policy.markPublished(rumorId)

    now += TRADE_RESEND_COOLDOWN_MS
    expect(policy.canResend(rumorId)).toBe(false)
    now += TRADE_RESEND_COOLDOWN_MS
    expect(policy.canResend(rumorId)).toBe(true)
    policy.markPublished(rumorId)

    now += TRADE_RESEND_COOLDOWN_MS * 4
    expect(policy.canResend(rumorId)).toBe(true)
    policy.markPublished(rumorId)
    now += TRADE_RESEND_COOLDOWN_MS * 8
    expect(policy.canResend(rumorId)).toBe(false)
    expect(policy.wasPublished(rumorId)).toBe(true)
    expect(TRADE_RESEND_MAX_ATTEMPTS).toBe(3)
  })

  it('coalesces a burst of incoming seqs into one ack covering the latest seq', () => {
    const policy = createTradeSyncPolicy(() => 50)
    for (let seq = 1; seq <= 10; seq += 1) policy.noteAckNeeded('trade_burst', seq)
    expect(policy.pendingAckTradeIds()).toEqual(['trade_burst'])
    expect(policy.takeAckSeq('trade_burst')).toBe(10)
    expect(policy.takeAckSeq('trade_burst')).toBeNull()
  })

  it('emits zero acks, resyncs, or resends for self-echoes and duplicate wraps', () => {
    const buyerTrade = keys()
    const sellerTrade = keys()
    const buyerMain = keys()
    const sellerMain = keys()
    const buyerSession = sessionFor(buyerMain, buyerTrade, 'buyer@strike.me')
    const sellerSession = sessionFor(sellerMain, sellerTrade, 'seller@strike.me')
    const listingWithTrade = { ...listing, tradePubkey: sellerTrade.pubkey }
    const buyerStored = createOfferTrade({
      listing: listingWithTrade,
      tradeId: 'trade_echo',
      session: buyerSession,
      demo: false,
      userRole: 'buyer',
      actors: {
        buyerSecret: '',
        sellerSecret: '',
        buyerPubkey: buyerMain.pubkey,
        sellerPubkey: listing.pubkey,
        buyerArkSecret: buyerSession.arkSecretHex,
        sellerArkSecret: '',
        buyerArkPk: buyerSession.arkPubkey,
        sellerArkPk: sellerSession.arkPubkey,
        buyerTradePubkey: buyerTrade.pubkey,
        sellerTradePubkey: sellerTrade.pubkey,
      },
      buyerLud16: 'buyer@strike.me',
      sellerLud16: 'seller@strike.me',
    })
    const buyer = makeParty('buyer', buyerSession, buyerStored)
    const seller = makeParty(
      'seller',
      sellerSession,
      createOfferTrade({
        listing: listingWithTrade,
        tradeId: 'trade_echo',
        session: sellerSession,
        demo: false,
        userRole: 'seller',
        actors: {
          buyerSecret: '',
          sellerSecret: '',
          buyerPubkey: buyerMain.pubkey,
          sellerPubkey: listing.pubkey,
          buyerArkSecret: '',
          sellerArkSecret: sellerSession.arkSecretHex,
          buyerArkPk: buyerSession.arkPubkey,
          sellerArkPk: sellerSession.arkPubkey,
          buyerTradePubkey: buyerTrade.pubkey,
          sellerTradePubkey: sellerTrade.pubkey,
        },
        buyerLud16: 'buyer@strike.me',
        sellerLud16: 'seller@strike.me',
      }),
    )
    const policy = createTradeSyncPolicy(() => 10)
    const offer = publishLocal(buyer, 'trade.offer', offerBodyFor(buyer.stored, buyer.session))
    policy.markPublished(offer.rumorId)

    const selfEcho = ingest(buyer, verifiedFrom(offer), policy)
    expect(selfEcho.duplicate).toBe(true)
    expect(selfEcho.decision.ack).toBe(false)
    expect(selfEcho.decision.resync).toBe(false)
    expect(selfEcho.decision.respondToResync).toBe(false)
    expect(selfEcho.published).toEqual([])
    expect(flushAck(buyer, policy)).toBeNull()

    const first = ingest(seller, verifiedFrom(offer), policy)
    expect(first.duplicate).toBe(false)
    expect(first.decision.ack).toBe(true)
    const ack = flushAck(seller, policy)
    expect(ack?.envelope.type).toBe('trade.ack')

    const duplicate = ingest(seller, verifiedFrom(offer), policy, { rumorId: `${offer.rumorId}-resend` })
    expect(duplicate.duplicate).toBe(true)
    expect(duplicate.decision.ack).toBe(false)
    expect(duplicate.published).toEqual([])
    expect(flushAck(seller, policy)).toBeNull()
    expect(seller.publishes.filter((type) => type === 'trade.ack')).toHaveLength(1)
    expect(seller.publishes.filter((type) => type === 'trade.resync')).toHaveLength(0)
    expect(pendingResend(seller.stored, sellerTrade.pubkey)).toEqual([])
  })

  it('bounds acks and resends when a burst of incoming wraps arrives', () => {
    const buyerTrade = keys()
    const sellerTrade = keys()
    const buyerMain = keys()
    const sellerMain = keys()
    const buyerSession = sessionFor(buyerMain, buyerTrade, 'buyer@strike.me')
    const sellerSession = sessionFor(sellerMain, sellerTrade, 'seller@strike.me')
    const listingWithTrade = { ...listing, tradePubkey: sellerTrade.pubkey }
    const actors = {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey: buyerMain.pubkey,
      sellerPubkey: listing.pubkey,
      buyerArkSecret: buyerSession.arkSecretHex,
      sellerArkSecret: sellerSession.arkSecretHex,
      buyerArkPk: buyerSession.arkPubkey,
      sellerArkPk: sellerSession.arkPubkey,
      buyerTradePubkey: buyerTrade.pubkey,
      sellerTradePubkey: sellerTrade.pubkey,
    }
    const buyer = makeParty(
      'buyer',
      buyerSession,
      createOfferTrade({
        listing: listingWithTrade,
        tradeId: 'trade_burst',
        session: buyerSession,
        demo: false,
        userRole: 'buyer',
        actors,
        buyerLud16: 'buyer@strike.me',
        sellerLud16: 'seller@strike.me',
      }),
    )
    const seller = makeParty(
      'seller',
      sellerSession,
      createOfferTrade({
        listing: listingWithTrade,
        tradeId: 'trade_burst',
        session: sellerSession,
        demo: false,
        userRole: 'seller',
        actors,
        buyerLud16: 'buyer@strike.me',
        sellerLud16: 'seller@strike.me',
      }),
    )
    let now = 5_000
    const sellerPolicy = createTradeSyncPolicy(() => now)
    const buyerPolicy = createTradeSyncPolicy(() => now)
    const offer = publishLocal(buyer, 'trade.offer', offerBodyFor(buyer.stored, buyer.session))
    ingest(seller, verifiedFrom(offer), sellerPolicy)
    ingest(buyer, verifiedFrom(offer), buyerPolicy)
    const offerAck = flushAck(seller, sellerPolicy)
    if (offerAck) ingest(buyer, verifiedFrom(offerAck), buyerPolicy)
    const accept = publishLocal(seller, 'trade.accept', {
      sellerArkPk: sellerSession.arkPubkey,
      sellerLud16: 'seller@strike.me',
    })
    ingest(buyer, verifiedFrom(accept), buyerPolicy)
    ingest(seller, verifiedFrom(accept), sellerPolicy)
    const sellerAcceptAck = flushAck(seller, sellerPolicy)
    const buyerAcceptAck = flushAck(buyer, buyerPolicy)
    if (sellerAcceptAck) ingest(buyer, verifiedFrom(sellerAcceptAck), buyerPolicy)
    if (buyerAcceptAck) ingest(seller, verifiedFrom(buyerAcceptAck), sellerPolicy)

    const chats: VerifiedTradeEvent[] = []
    for (let i = 0; i < 10; i += 1) {
      chats.push(publishLocal(buyer, 'trade.chat', { text: `Burst ${i + 1}`, msgId: `msg_${i + 1}` }))
    }
    const before = seller.publishes.length
    for (const chat of chats) ingest(seller, verifiedFrom(chat), sellerPolicy)
    expect(seller.publishes.length).toBe(before)
    const ack = flushAck(seller, sellerPolicy)
    expect(ack?.envelope.type).toBe('trade.ack')
    expect(ack?.envelope.ackSeq).toBe(chats.at(-1)!.envelope.seq)
    expect(seller.publishes.filter((type) => type === 'trade.ack').length).toBeGreaterThanOrEqual(2)
    expect(seller.publishes.slice(before)).toEqual(['trade.ack'])

    const resync = applyLocalAction(buyer.stored, buyer.session, 'buyer', 'trade.resync', { missingFrom: 1 }).event
    const firstResync = ingest(seller, verifiedFrom(resync), sellerPolicy)
    expect(firstResync.decision.respondToResync).toBe(true)
    const secondResync = applyLocalAction(buyer.stored, buyer.session, 'buyer', 'trade.resync', { missingFrom: 1 })
    buyer.stored = secondResync.stored
    const blocked = ingest(seller, verifiedFrom(secondResync.event), sellerPolicy)
    expect(blocked.decision.respondToResync).toBe(false)
    now += 15_000
    const laterResync = applyLocalAction(buyer.stored, buyer.session, 'buyer', 'trade.resync', { missingFrom: 1 })
    buyer.stored = laterResync.stored
    const allowed = ingest(seller, verifiedFrom(laterResync.event), sellerPolicy)
    expect(allowed.decision.respondToResync).toBe(true)
  })

  it('completes offer through release with one publish per trade step', () => {
    const buyerTrade = keys()
    const sellerTrade = keys()
    const buyerMain = keys()
    const sellerMain = keys()
    const buyerSession = sessionFor(buyerMain, buyerTrade, 'buyer@strike.me')
    const sellerSession = sessionFor(sellerMain, sellerTrade, 'seller@strike.me')
    const listingWithTrade = { ...listing, tradePubkey: sellerTrade.pubkey }
    const actors = {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey: buyerMain.pubkey,
      sellerPubkey: listing.pubkey,
      buyerArkSecret: buyerSession.arkSecretHex,
      sellerArkSecret: sellerSession.arkSecretHex,
      buyerArkPk: buyerSession.arkPubkey,
      sellerArkPk: sellerSession.arkPubkey,
      buyerTradePubkey: buyerTrade.pubkey,
      sellerTradePubkey: sellerTrade.pubkey,
    }
    const buyer = makeParty(
      'buyer',
      buyerSession,
      createOfferTrade({
        listing: listingWithTrade,
        tradeId: 'trade_happy',
        session: buyerSession,
        demo: false,
        userRole: 'buyer',
        actors,
        buyerLud16: 'buyer@strike.me',
        sellerLud16: 'seller@strike.me',
      }),
    )
    const seller = makeParty(
      'seller',
      sellerSession,
      createOfferTrade({
        listing: listingWithTrade,
        tradeId: 'trade_happy',
        session: sellerSession,
        demo: false,
        userRole: 'seller',
        actors,
        buyerLud16: 'buyer@strike.me',
        sellerLud16: 'seller@strike.me',
      }),
    )
    const buyerPolicy = createTradeSyncPolicy(() => 20)
    const sellerPolicy = createTradeSyncPolicy(() => 20)

    function relay(from: Party, to: Party, event: VerifiedTradeEvent, toPolicy: ReturnType<typeof createTradeSyncPolicy>) {
      ingest(from, verifiedFrom(event), from.role === 'buyer' ? buyerPolicy : sellerPolicy)
      const result = ingest(to, verifiedFrom(event), toPolicy)
      for (const type of result.published) {
        const published = to.stored.events!.filter((item) => item.envelope.type === type).at(-1)
        if (published) ingest(from, verifiedFrom(published), from.role === 'buyer' ? buyerPolicy : sellerPolicy)
      }
      const ack = flushAck(to, toPolicy)
      if (ack) ingest(from, verifiedFrom(ack), from.role === 'buyer' ? buyerPolicy : sellerPolicy)
    }

    function maybeFinalize(party: Party, peer: Party, policy: ReturnType<typeof createTradeSyncPolicy>) {
      if (!shouldSynthesizeFundFinalize(party.stored)) return
      const timeoutAt =
        (party.stored.trade.acceptedAt ?? 1) + Math.min(party.stored.trade.listing.timeoutSec, 60 * 60 * 24 * 7)
      const finalized = applyLocalAction(party.stored, party.session, party.role, 'trade.fund_finalize', { timeoutAt })
      party.stored = finalized.stored
      party.publishes.push('trade.fund_finalize')
      policy.markPublished(finalized.event.rumorId)
      relay(party, peer, finalized.event, peer.role === 'buyer' ? buyerPolicy : sellerPolicy)
    }

    relay(buyer, seller, publishLocal(buyer, 'trade.offer', offerBodyFor(buyer.stored, buyer.session)), sellerPolicy)
    relay(
      seller,
      buyer,
      publishLocal(seller, 'trade.accept', { sellerArkPk: sellerSession.arkPubkey, sellerLud16: 'seller@strike.me' }),
      buyerPolicy,
    )
    relay(buyer, seller, publishLocal(buyer, 'trade.fund_psbt', { role: 'buyer', sats: buyer.stored.trade.payoff.buyerLock }), sellerPolicy)
    relay(seller, buyer, publishLocal(seller, 'trade.fund_psbt', { role: 'seller', sats: seller.stored.trade.payoff.sellerBond }), buyerPolicy)
    maybeFinalize(seller, buyer, sellerPolicy)
    maybeFinalize(buyer, seller, buyerPolicy)

    expect(buyer.stored.trade.stage).toBe('locked')
    expect(seller.stored.trade.stage).toBe('locked')
    expect(buyer.publishes.filter((type) => type === 'trade.fund_finalize').length).toBeLessThanOrEqual(1)
    expect(seller.publishes.filter((type) => type === 'trade.fund_finalize').length).toBeLessThanOrEqual(1)

    relay(
      buyer,
      seller,
      publishLocal(buyer, 'trade.delivery_info', { mode: 'meetup', details: 'Front desk' }),
      sellerPolicy,
    )
    relay(seller, buyer, publishLocal(seller, 'trade.fulfill', { mode: 'meetup', details: 'Front desk' }), buyerPolicy)
    relay(buyer, seller, publishLocal(buyer, 'trade.release'), sellerPolicy)

    expect(buyer.stored.trade.stage).toBe('closed')
    expect(seller.stored.trade.stage).toBe('closed')
    expect(hashStoredTrade(buyer.stored)).toBe(hashStoredTrade(seller.stored))

    const dataPublishes = [...buyer.publishes, ...seller.publishes].filter((type) => !isTradeControlType(type))
    const ackPublishes = [...buyer.publishes, ...seller.publishes].filter((type) => type === 'trade.ack')
    expect(dataPublishes.length).toBeLessThanOrEqual(9)
    expect(ackPublishes.length).toBeLessThanOrEqual(9)
    expect([...buyer.publishes, ...seller.publishes].length).toBeLessThan(24)
    expect(buyer.publishes.filter((type) => type === 'trade.resync')).toHaveLength(0)
    expect(seller.publishes.filter((type) => type === 'trade.resync')).toHaveLength(0)
  })
})
