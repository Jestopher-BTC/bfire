/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import {
  maybePublishLiveTradeReceipt,
  resetPublishedTradeReceiptsForTests,
} from '../src/lib/tradeReceiptPublish'
import { npubFromPubkey } from '../src/nostr/keys'
import { unsignedReceiptEvent, computeReputation, parseReceiptEvent } from '../src/protocol/reputation'
import type { Listing, Session, StoredTrade } from '../src/types'

const published: NostrEvent[] = []
const publishEvent = vi.fn(async (event: NostrEvent) => {
  published.push(event)
  return { ok: ['wss://relay.example'], failed: [], reasons: {} }
})

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    publishEvent: (...args: unknown[]) => publishEvent(...(args as [NostrEvent])),
  }
})

const TERMS = '11'.repeat(32)
const TXID = 'ab'.repeat(32)

function actor() {
  const secret = generateSecretKey()
  return { secret, pubkey: getPublicKey(secret), secretHex: bytesToHex(secret) }
}

const seller = actor()
const buyer = actor()

function sessionFor(person: ReturnType<typeof actor>, lud16: string): Session {
  return {
    method: 'local',
    pubkey: person.pubkey,
    npub: npubFromPubkey(person.pubkey),
    secretHex: person.secretHex,
    lud16,
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
  }
}

function listing(reputationAttached = true): Listing {
  return {
    id: 'listing_receipt',
    d: 'receipt-camera',
    pubkey: seller.pubkey,
    title: 'Receipt camera',
    summary: 'A camera',
    description: 'Used for receipt publishing checks',
    priceSats: 42000,
    geohash: '9q8yy',
    location: 'San Francisco',
    status: 'sold',
    arkServer: 'https://arkade.example',
    bondRatio: 1,
    timeoutSec: 3600,
    forfeit: 'opensats@npub.cash',
    expiration: 0,
    image: '/listings/camera.svg',
    images: [],
    category: 'goods',
    event: {
      id: '00'.repeat(32),
      pubkey: seller.pubkey,
      created_at: 1,
      kind: 30402,
      tags: [],
      content: '',
      sig: '00'.repeat(64),
    },
    naddr: 'naddr1receipt',
    sample: false,
    reputationAttached,
  }
}

function liveTrade(options: {
  stage?: StoredTrade['trade']['stage']
  demo?: boolean
  sandbox?: boolean
  reputationAttached?: boolean
  settleArkTxid?: string | null
  settlementAction?: StoredTrade['trade']['settlementAction']
  role?: StoredTrade['userRole']
} = {}): StoredTrade {
  const stage = options.stage ?? 'closed'
  const item = listing(options.reputationAttached !== false)
  return {
    id: 'trade_receipt_live',
    demo: Boolean(options.demo),
    userRole: options.role ?? 'seller',
    trade: {
      tradeId: 'trade_receipt_live',
      listing: item,
      stage,
      sandbox: Boolean(options.sandbox),
      buyerLud16: 'buyer@wallet.com',
      sellerLud16: 'seller@strike.me',
      buyerArkPk: '',
      sellerArkPk: '',
      buyerBoarded: true,
      sellerBoarded: true,
      flakeDeadline: null,
      timeoutAt: null,
      handoffMode: 'meetup',
      handoffDetails: '',
      partialDelta: 0,
      escrow: null,
      payoff: {
        priceSats: item.priceSats,
        bondRatio: item.bondRatio,
        sellerBond: item.priceSats,
        buyerBond: item.priceSats,
        buyerLock: item.priceSats * 2,
        totalLocked: item.priceSats * 3,
        happy: { seller: item.priceSats * 2, buyer: item.priceSats },
        cancel: { seller: item.priceSats, buyer: item.priceSats * 2 },
        forfeit: { donation: item.priceSats * 3, seller: 0, buyer: 0 },
      },
      handshake: [],
      log: [],
      invoices: {},
      payouts: {},
      clock: 0,
      termsHash: TERMS,
      settleArkTxid: options.settleArkTxid === null ? undefined : (options.settleArkTxid ?? TXID),
      settlementAction: options.settlementAction,
    },
    actors: {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey: buyer.pubkey,
      sellerPubkey: seller.pubkey,
      buyerArkSecret: '',
      sellerArkSecret: '',
      buyerArkPk: '',
      sellerArkPk: '',
    },
    settlement:
      options.settleArkTxid === null
        ? undefined
        : {
            action: options.settlementAction ?? (stage === 'partial' ? 'partial' : 'close'),
            status: 'submitted',
            arkTxid: options.settleArkTxid ?? TXID,
          },
  }
}

beforeEach(() => {
  localStorage.clear()
  published.length = 0
  publishEvent.mockClear()
  publishEvent.mockImplementation(async (event: NostrEvent) => {
    published.push(event)
    return { ok: ['wss://relay.example'], failed: [], reasons: {} }
  })
  resetPublishedTradeReceiptsForTests()
})

afterEach(() => {
  localStorage.clear()
  resetPublishedTradeReceiptsForTests()
})

describe('live trade receipt publishing', () => {
  it('publishes a closed live settlement receipt that fetchReputationSnapshot can count', async () => {
    const stored = liveTrade({ stage: 'closed', role: 'seller' })
    const sellerResult = await maybePublishLiveTradeReceipt({
      stored,
      session: sessionFor(seller, 'seller@strike.me'),
      relays: ['wss://relay.example'],
    })
    expect(sellerResult.published).toBe(true)
    expect(published).toHaveLength(1)
    const sellerReceipt = published[0]!
    expect(sellerReceipt.kind).toBe(30403)
    expect(parseReceiptEvent(sellerReceipt)?.settlementTxid).toBe(TXID)
    expect(sellerReceipt.tags).toEqual(
      expect.arrayContaining([
        ['d', `bfire-receipt:trade_receipt_live:${seller.pubkey}`],
        ['t', 'bfire-receipt'],
        ['trade', 'trade_receipt_live'],
        ['terms', TERMS],
        ['p', buyer.pubkey],
        ['role', 'seller'],
        ['outcome', 'closed'],
        ['tx', TXID],
      ]),
    )

    const buyerReceipt = finalizeEvent(
      unsignedReceiptEvent({
        tradeId: 'trade_receipt_live',
        termsHash: TERMS,
        authorPubkey: buyer.pubkey,
        counterpartyPubkey: seller.pubkey,
        role: 'buyer',
        outcome: 'closed',
        settlementTxid: TXID,
        createdAt: sellerReceipt.created_at + 1,
      }),
      buyer.secret,
    )
    const snapshot = computeReputation(seller.pubkey, [sellerReceipt, buyerReceipt], [])
    expect(snapshot.verifiedTrades).toHaveLength(1)
    expect(snapshot.uniqueCounterparties).toBe(1)
    expect(snapshot.verifiedTrades[0]?.outcome).toBe('closed')
  })

  it('publishes a partial live settlement receipt with the confirmed txid', async () => {
    const stored = liveTrade({ stage: 'partial', role: 'buyer', settlementAction: 'partial' })
    const result = await maybePublishLiveTradeReceipt({
      stored,
      session: sessionFor(buyer, 'buyer@wallet.com'),
      relays: ['wss://relay.example'],
    })
    expect(result.published).toBe(true)
    const receipt = published[0]!
    expect(parseReceiptEvent(receipt)?.outcome).toBe('partial')
    expect(parseReceiptEvent(receipt)?.role).toBe('buyer')
    expect(parseReceiptEvent(receipt)?.settlementTxid).toBe(TXID)
    expect(receipt.tags).toEqual(expect.arrayContaining([['tx', TXID], ['outcome', 'partial']]))
  })

  it('does not publish anonymous, practice, canceled, forfeit, or unconfirmed trades', async () => {
    const sellerSession = sessionFor(seller, 'seller@strike.me')
    const cases: Array<{ stored: StoredTrade; sandbox?: boolean }> = [
      { stored: liveTrade({ reputationAttached: false }) },
      { stored: liveTrade({ demo: true }) },
      { stored: liveTrade({ sandbox: true }) },
      { stored: liveTrade(), sandbox: true },
      { stored: liveTrade({ stage: 'canceled', settlementAction: 'cancel' }) },
      { stored: liveTrade({ stage: 'forfeit', settlementAction: 'forfeit' }) },
      { stored: liveTrade({ settleArkTxid: null }) },
      { stored: liveTrade({ settleArkTxid: 'not-a-txid' }) },
    ]
    for (const item of cases) {
      const result = await maybePublishLiveTradeReceipt({
        stored: item.stored,
        session: sellerSession,
        sandbox: item.sandbox,
        relays: ['wss://relay.example'],
      })
      expect(result.published).toBe(false)
    }
    expect(publishEvent).not.toHaveBeenCalled()
    expect(published).toHaveLength(0)
  })

  it('does not publish the same trade receipt twice after a refresh or re-render', async () => {
    const stored = liveTrade({ stage: 'closed' })
    const session = sessionFor(seller, 'seller@strike.me')
    const first = await maybePublishLiveTradeReceipt({ stored, session, relays: ['wss://relay.example'] })
    const second = await maybePublishLiveTradeReceipt({ stored, session, relays: ['wss://relay.example'] })
    expect(first.published).toBe(true)
    expect(second.published).toBe(false)
    expect(second.skipped).toBe('already published')
    expect(publishEvent).toHaveBeenCalledTimes(1)
  })

  it('does not fail settlement when receipt publishing cannot reach a relay', async () => {
    publishEvent.mockImplementation(async () => ({ ok: [], failed: ['wss://relay.example'], reasons: {} }))
    const stored = liveTrade({ stage: 'closed' })
    await expect(
      maybePublishLiveTradeReceipt({
        stored,
        session: sessionFor(seller, 'seller@strike.me'),
        relays: ['wss://relay.example'],
      }),
    ).resolves.toEqual(expect.objectContaining({ published: false }))
    expect(stored.trade.stage).toBe('closed')
    expect(stored.trade.settleArkTxid).toBe(TXID)
  })
})
