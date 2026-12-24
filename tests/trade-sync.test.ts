import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { wrapEvent as wrapGift } from 'nostr-tools/nip59'
import { bytesToHex } from '../src/lib/bytes'
import { unwrapTradePayloadWithSecret, wrapTradePayloadWithSecret } from '../src/nostr/messages'
import { createLiveActors } from '../src/sandbox/engine'
import { sampleListings } from '../src/sandbox/samples'
import { computeTermsHash, termsFromListing } from '../src/protocol/tradeEnvelope'
import { applyLocalAction, createOfferTrade, hashStoredTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { roleForStoredTrade } from '../src/protocol/tradeSync'
import type { Session } from '../src/types'

const listing = sampleListings()[0]

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function sessionFor(main: { secret: string; pubkey: string }, trade: { secret: string; pubkey: string }): Session {
  return {
    method: 'nip46',
    pubkey: main.pubkey,
    npub: 'npub1test',
    lud16: 'buyer@strike.me',
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
    tradeSecretHex: trade.secret,
    tradePubkey: trade.pubkey,
    vaultUnlocked: true,
  }
}

describe('NIP-17 trade envelopes', () => {
  it('wraps and unwraps a v0.2 envelope with trade keys', () => {
    const buyerTrade = keys()
    const sellerTrade = keys()
    const envelope = {
      bf: '0.2' as const,
      type: 'trade.offer' as const,
      tradeId: 'trade_test',
      seq: 1,
      lamport: 1,
      prev: null,
      ackSeq: 0,
      termsHash: computeTermsHash(termsFromListing(listing, 0)),
      body: { listingNaddr: listing.naddr },
    }
    const wrap = wrapTradePayloadWithSecret(buyerTrade.secret, sellerTrade.pubkey, envelope)
    expect(wrap.kind).toBe(1059)
    expect(wrap.tags.some((tag) => tag[0] === 'p' && tag[1] === sellerTrade.pubkey)).toBe(true)
    const unwrapped = unwrapTradePayloadWithSecret(wrap, sellerTrade.secret)
    expect(unwrapped.rumor.pubkey).toBe(buyerTrade.pubkey)
    expect(unwrapped.payload.tradeId).toBe('trade_test')
    expect(unwrapped.payload.type).toBe('trade.offer')
  })

  it('ignores a forged rumor that is not a trade party after reduce', () => {
    const buyerMain = keys()
    const buyerTrade = keys()
    const sellerTrade = keys()
    const attacker = keys()
    const session = sessionFor(buyerMain, buyerTrade)
    const actors = createLiveActors(listing, session, 'buyer')
    actors.sellerTradePubkey = sellerTrade.pubkey
    let stored = createOfferTrade({
      listing,
      tradeId: 'trade_forge',
      session,
      demo: false,
      userRole: 'buyer',
      actors,
      buyerLud16: 'buyer@strike.me',
      sellerLud16: '',
    })
    stored = applyLocalAction(stored, session, 'buyer', 'trade.offer', offerBodyFor(stored, session)).stored
    const forged = wrapGift(
      {
        kind: 14,
        content: JSON.stringify(stored.events![0].envelope),
        tags: [['p', sellerTrade.pubkey]],
      },
      Uint8Array.from(Buffer.from(attacker.secret, 'hex')),
      sellerTrade.pubkey,
    )
    const unwrapped = unwrapTradePayloadWithSecret(forged, sellerTrade.secret)
    expect(unwrapped.rumor.pubkey).toBe(attacker.pubkey)
    expect(unwrapped.rumor.pubkey).not.toBe(buyerTrade.pubkey)
    expect(unwrapped.rumor.pubkey).not.toBe(sellerTrade.pubkey)
  })

  it('gives the seller the seller role from the trade key', () => {
    const buyerMain = keys()
    const sellerMain = keys()
    const buyerTrade = keys()
    const sellerTrade = keys()
    const buyerSession = sessionFor(buyerMain, buyerTrade)
    const actors = createLiveActors(listing, buyerSession, 'buyer')
    actors.sellerPubkey = sellerMain.pubkey
    actors.sellerTradePubkey = sellerTrade.pubkey
    let stored = createOfferTrade({
      listing,
      tradeId: 'trade_role',
      session: buyerSession,
      demo: false,
      userRole: 'buyer',
      actors,
      buyerLud16: 'buyer@strike.me',
      sellerLud16: '',
    })
    stored = applyLocalAction(stored, buyerSession, 'buyer', 'trade.offer', offerBodyFor(stored, buyerSession)).stored
    expect(roleForStoredTrade(stored, { pubkey: sellerMain.pubkey, tradePubkey: sellerTrade.pubkey })).toBe('seller')
    expect(hashStoredTrade(stored)).toHaveLength(64)
  })

  it('uses the signed-in buyer key instead of a random sandbox buyer in live actors', () => {
    const buyer = keys()
    const trade = keys()
    const session = sessionFor(buyer, trade)
    session.arkPubkey = getPublicKey(Uint8Array.from(Buffer.from(session.arkSecretHex, 'hex')))
    const actors = createLiveActors(listing, session, 'buyer')
    expect(actors.buyerPubkey).toBe(session.pubkey)
    expect(actors.sellerPubkey).toBe(listing.pubkey)
    expect(actors.buyerArkPk).toBe(session.arkPubkey)
    expect(actors.buyerTradePubkey).toBe(session.tradePubkey)
  })
})
