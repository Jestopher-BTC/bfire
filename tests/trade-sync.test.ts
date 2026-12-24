import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { wrapEvent as wrapGift } from 'nostr-tools/nip59'
import { bytesToHex } from '../src/lib/bytes'
import { unwrapTradePayloadWithSecret, wrapTradePayloadWithSecret } from '../src/nostr/messages'
import { createLiveActors, createTrade, startBoarding } from '../src/sandbox/engine'
import { sampleListings } from '../src/sandbox/samples'
import {
  buildTradeSyncPayload,
  mergeTradeSync,
  roleForStoredTrade,
} from '../src/protocol/tradeSync'
import type { Session, StoredTrade } from '../src/types'

const listing = sampleListings()[0]

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

async function liveStored(buyer: Session, sellerPubkey: string): Promise<StoredTrade> {
  const actors = createLiveActors(listing, buyer, 'buyer')
  actors.sellerPubkey = sellerPubkey
  const created = createTrade(listing, actors, buyer.lud16, '', false)
  const boarded = await startBoarding(created)
  return {
    id: boarded.tradeId,
    demo: false,
    userRole: 'buyer',
    trade: boarded,
    actors,
    updatedAt: 1_700_000_000,
  }
}

function sessionFor(secret: string, pubkey: string, arkSecret: string, lud16: string): Session {
  return {
    method: 'ephemeral',
    pubkey,
    npub: 'npub1test',
    secretHex: secret,
    lud16,
    arkSecretHex: arkSecret,
    arkPubkey: getPublicKey(generateSecretKey()),
  }
}

describe('NIP-17 trade sync', () => {
  it('wraps and unwraps a trade payload between buyer and seller keys', async () => {
    const buyer = keys()
    const seller = keys()
    const buyerSession = sessionFor(buyer.secret, buyer.pubkey, bytesToHex(generateSecretKey()), 'buyer@strike.me')
    const stored = await liveStored(buyerSession, seller.pubkey)
    const payload = buildTradeSyncPayload(stored, 'trade_offer', stored.updatedAt)

    const wrap = wrapTradePayloadWithSecret(buyer.secret, seller.pubkey, payload)
    expect(wrap.kind).toBe(1059)
    expect(wrap.tags.some((tag) => tag[0] === 'p' && tag[1] === seller.pubkey)).toBe(true)

    const unwrapped = unwrapTradePayloadWithSecret(wrap, seller.secret)
    expect(unwrapped.rumor.pubkey).toBe(buyer.pubkey)
    expect(unwrapped.payload.tradeId).toBe(stored.id)
    expect(unwrapped.payload.buyerPubkey).toBe(buyer.pubkey)
    expect(unwrapped.payload.sellerPubkey).toBe(seller.pubkey)
    expect(unwrapped.payload.listingTitle).toBe(listing.title)
  })

  it('ignores forged rumors whose sender is neither buyer nor seller', async () => {
    const buyer = keys()
    const seller = keys()
    const attacker = keys()
    const buyerSession = sessionFor(buyer.secret, buyer.pubkey, bytesToHex(generateSecretKey()), 'buyer@strike.me')
    const stored = await liveStored(buyerSession, seller.pubkey)
    const payload = buildTradeSyncPayload(stored, 'trade_offer', stored.updatedAt)

    const forgedWrap = wrapGift(
      {
        kind: 14,
        content: JSON.stringify(payload),
        tags: [['p', seller.pubkey]],
      },
      Uint8Array.from(Buffer.from(attacker.secret, 'hex')),
      seller.pubkey,
    )
    const unwrapped = unwrapTradePayloadWithSecret(forgedWrap, seller.secret)
    expect(unwrapped.rumor.pubkey).toBe(attacker.pubkey)

    const merged = mergeTradeSync({
      existing: undefined,
      payload: unwrapped.payload,
      rumorPubkey: unwrapped.rumor.pubkey,
      sessionPubkey: seller.pubkey,
    })
    expect(merged.accepted).toBe(false)
    expect(merged.stored).toBeNull()
  })

  it('lets a newer updatedAt win, ignores duplicates, and gives the seller the seller role', async () => {
    const buyer = keys()
    const seller = keys()
    const buyerSession = sessionFor(buyer.secret, buyer.pubkey, bytesToHex(generateSecretKey()), 'buyer@strike.me')
    const stored = await liveStored(buyerSession, seller.pubkey)
    const first = buildTradeSyncPayload(stored, 'trade_offer', 100)

    const incoming = mergeTradeSync({
      existing: undefined,
      payload: first,
      rumorPubkey: buyer.pubkey,
      sessionPubkey: seller.pubkey,
      wrapId: 'wrap-1',
    })
    expect(incoming.accepted).toBe(true)
    expect(incoming.stored?.userRole).toBe('seller')
    expect(roleForStoredTrade(incoming.stored!, seller.pubkey)).toBe('seller')
    expect(incoming.incoming).toBe(true)

    const duplicate = mergeTradeSync({
      existing: incoming.stored!,
      payload: first,
      rumorPubkey: buyer.pubkey,
      sessionPubkey: seller.pubkey,
      wrapId: 'wrap-1',
      seenWrapIds: new Set(['wrap-1']),
    })
    expect(duplicate.accepted).toBe(false)
    expect(duplicate.duplicate).toBe(true)

    const older = mergeTradeSync({
      existing: { ...incoming.stored!, updatedAt: 200, trade: { ...incoming.stored!.trade, stage: 'boarding' } },
      payload: { ...first, updatedAt: 150, state: 'boarded', trade: { ...first.trade, stage: 'boarded' } },
      rumorPubkey: buyer.pubkey,
      sessionPubkey: seller.pubkey,
    })
    expect(older.accepted).toBe(false)
    expect(older.stored?.updatedAt).toBe(200)

    const newer = mergeTradeSync({
      existing: incoming.stored!,
      payload: {
        ...first,
        updatedAt: 300,
        state: 'boarded',
        trade: { ...first.trade, stage: 'boarded', buyerBoarded: true, sellerBoarded: true },
      },
      rumorPubkey: buyer.pubkey,
      sessionPubkey: seller.pubkey,
    })
    expect(newer.accepted).toBe(true)
    expect(newer.stored?.trade.stage).toBe('boarded')
    expect(newer.stored?.updatedAt).toBe(300)
    expect(newer.stored?.userRole).toBe('seller')
  })

  it('uses the signed-in buyer key instead of a random sandbox buyer in live actors', () => {
    const buyer = keys()
    const session = sessionFor(buyer.secret, buyer.pubkey, bytesToHex(generateSecretKey()), 'buyer@strike.me')
    session.arkPubkey = getPublicKey(Uint8Array.from(Buffer.from(session.arkSecretHex, 'hex')))
    const actors = createLiveActors(listing, session, 'buyer')
    expect(actors.buyerPubkey).toBe(session.pubkey)
    expect(actors.sellerPubkey).toBe(listing.pubkey)
    expect(actors.buyerArkPk).toBe(session.arkPubkey)
    expect(actors.buyerSecret).toBe(session.secretHex)
    expect(actors.sellerSecret).toBe('')
  })
})
