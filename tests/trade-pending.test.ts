/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OPERATOR_PINS } from '../src/ark/bondEscrow1/pins'
import { BOND_ESCROW_1 } from '../src/ark/bondEscrow1/terms'
import {
  countTradesNeedYou,
  markTradeSeen,
  readTradeLastSeen,
  syncAppBadge,
  tradesNeedYouLabel,
  v02TradeNeedsAction,
  v02TradeNeedsYou,
  v03TradeNeedsAction,
  v03TradeNeedsYou,
} from '../src/lib/tradePending'
import { setV03TradeSnapshot } from '../src/lib/v03TradeSnapshot'
import type { TradeSummary } from '../src/state/v03/desk'
import type { Proposal } from '../src/protocol/v03/trade'
import type { Role, TradeMessage } from '../src/protocol/v03/types'
import type { Listing, Session, StoredTrade, TradeStage } from '../src/types'
import type { Event as NostrEvent } from 'nostr-tools/pure'

const pin = OPERATOR_PINS.mutinynet[0]!
const now = 1_800_000_000
const far = now + 7 * 86_400
const TRADE = '11'.repeat(32)
const OFFER = '13'.repeat(32)
const WAIT = '14'.repeat(32)
const BUYER = '77'.repeat(32)
const SELLER = '66'.repeat(32)
const params = {
  network: 'mutinynet',
  operator: pin.operator,
  operatorKey: pin.operatorKey,
  exitDelay: 2048,
  buyerDeposit: 1000,
  sellerDeposit: 1000,
  deadline: far,
  advance: 0,
  fallback: pin.fallback,
}
const refund = { buyer: 6000, seller: 1000 }
const release = { buyer: 1000, seller: 6000 }
const split = { buyer: 3000, seller: 4000 }

function listingEvent(title: string, d: string): NostrEvent {
  return {
    id: d.padEnd(64, 'a').slice(0, 64),
    pubkey: '33'.repeat(32),
    created_at: now,
    kind: 30402,
    tags: [
      ['d', d],
      ['title', title],
      ['price', '5000', 'sats'],
    ],
    content: '',
    sig: '55'.repeat(64),
  }
}

function message(partial: Partial<TradeMessage> & Pick<TradeMessage, 'id' | 'type'>): TradeMessage {
  return {
    author: '66'.repeat(32),
    recipient: '77'.repeat(32),
    createdAt: now - 60,
    trade: partial.trade ?? TRADE,
    re: partial.re ?? null,
    body: {},
    ...partial,
  }
}

function proposal(input: {
  id?: string
  from: Role
  action: Proposal['action']
  approved?: boolean
}): Proposal {
  const id = input.id ?? 'p1'
  return {
    id,
    from: input.from,
    action: input.action,
    approved: input.approved ?? false,
    rejected: false,
    message: message({ id, type: 'propose', trade: TRADE }),
  }
}

function summary(input: {
  id?: string
  role?: Role
  state: TradeSummary['trade']['state']
  at?: number
  lockApproved?: boolean
  proposals?: Proposal[]
  received?: TradeMessage[]
  sent?: TradeSummary['record']['sent']
  expires?: number
  deadline?: number
}): TradeSummary {
  const id = input.id ?? TRADE
  const role = input.role ?? 'buyer'
  const at = input.at ?? now - 60
  const locked = input.state === 'locked' || input.state === 'settled' || input.state === 'expired'
  const deadline = input.deadline ?? far
  return {
    record: {
      v: 1,
      id,
      role,
      peer: SELLER,
      relays: ['wss://relay.example'],
      tradeKeyName: 'trade',
      contractKeyName: 'contract',
      listing: listingEvent('Camera', id),
      sent: input.sent ?? [],
      received: input.received ?? [message({ id: `${id}-chat`, type: 'chat/1/text', trade: id, createdAt: at })],
      lockApproved: input.lockApproved ?? true,
      attempts: [],
      fallbacks: {},
      place: locked ? { kind: 'locked', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) } : { kind: 'none' },
      fees: {},
      lookAt: 0,
      slowAt: 0,
      opened: true,
    },
    trade: {
      id,
      state: input.state,
      reason: input.state === 'ended' ? 'rejected' : null,
      offer: {
        listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:${id}` },
        price: 5000,
        contract: BOND_ESCROW_1,
        params: { ...params, deadline },
        buyer: { key: BUYER, contract: {} },
        ext: {},
        expires: input.expires ?? far,
        relays: ['wss://relay.example'],
      },
      profile: {
        id: BOND_ESCROW_1,
        amendableParams: ['buyerDeposit', 'deadline', 'advance'],
        termsError: () => null,
        offerError: () => null,
        amendError: () => null,
        liveAmendError: () => null,
        allocationError: () => null,
        release: () => release,
        refund: () => refund,
        deadline: () => deadline,
        lastLockTime: () => deadline - 86_400,
      },
      agreement: locked || input.state === 'accepted' ? {
        bf: '0.3',
        offer: id,
        listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:${id}` },
        price: 5000,
        contract: BOND_ESCROW_1,
        params: { ...params, deadline },
        buyer: { key: BUYER, contract: {} },
        seller: { key: SELLER, contract: {} },
        ext: {},
      } : null,
      hash: null,
      baseId: id,
      conflict: false,
      unknownTerms: false,
      proposals: input.proposals ?? [],
      locks: [],
    },
  }
}

function listing(): Listing {
  return {
    d: 'escrow-camera',
    pubkey: '33'.repeat(32),
    title: 'Escrow film camera',
    summary: 'Escrow film camera',
    description: 'A camera',
    priceSats: 42000,
    geohash: '9q8yy',
    location: 'San Francisco',
    bondRatio: 1,
    timeoutSec: 14 * 86_400,
    forfeit: 'opensats@npub.cash',
    expirationHours: 24,
    image: '/listings/camera.svg',
    category: 'goods',
    createdAt: now,
    event: listingEvent('Escrow film camera', 'escrow-camera'),
    sample: false,
    fulfillment: 'shipping',
  } as Listing
}

function v02(input: {
  id?: string
  stage: TradeStage
  role?: Role
  at?: number
  shipped?: boolean
  deliveryReady?: boolean
  buyerBoarded?: boolean
  sellerBoarded?: boolean
  timeoutAt?: number | null
  offerExpiresAt?: number | null
  cancelRequest?: StoredTrade['trade']['cancelRequest']
  splitRequest?: StoredTrade['trade']['splitRequest']
}): StoredTrade {
  const id = input.id ?? 'v02-1'
  const at = input.at ?? now - 60
  const listingItem = listing()
  const role = input.role ?? 'seller'
  return {
    id,
    demo: false,
    userRole: role,
    updatedAt: at,
    trade: {
      tradeId: id,
      listing: listingItem,
      stage: input.stage,
      sandbox: false,
      buyerLud16: 'buyer@wallet.com',
      sellerLud16: 'seller@strike.me',
      buyerArkPk: '',
      sellerArkPk: '',
      buyerBoarded: input.buyerBoarded ?? false,
      sellerBoarded: input.sellerBoarded ?? false,
      flakeDeadline: null,
      timeoutAt: input.timeoutAt ?? null,
      offerExpiresAt: input.offerExpiresAt ?? far,
      handoffMode: 'ship',
      handoffDetails: '',
      deliveryMode: 'ship',
      deliveryDetails: '',
      deliveryReady: input.deliveryReady ?? false,
      partialDelta: 0,
      escrow: null,
      payoff: {
        priceSats: listingItem.priceSats,
        bondRatio: 1,
        sellerBond: listingItem.priceSats,
        buyerBond: listingItem.priceSats,
        buyerLock: listingItem.priceSats * 2,
        totalLocked: listingItem.priceSats * 3,
        happy: { seller: listingItem.priceSats * 2, buyer: listingItem.priceSats },
        cancel: { seller: listingItem.priceSats, buyer: listingItem.priceSats * 2 },
        forfeit: { donation: listingItem.priceSats * 3, seller: 0, buyer: 0 },
      },
      handshake: [{ type: 'trade.offer', createdAt: at } as StoredTrade['trade']['handshake'][number]],
      log: [],
      invoices: {},
      payouts: {},
      clock: now,
      clockAt: now,
      shipped: input.shipped ?? false,
      detailsReady: false,
      cancelRequest: input.cancelRequest,
      splitRequest: input.splitRequest,
    },
    actors: {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey: '77'.repeat(32),
      sellerPubkey: listingItem.pubkey,
      buyerArkSecret: '',
      sellerArkSecret: '',
      buyerArkPk: '',
      sellerArkPk: '',
    },
  }
}

const sellerSession = { pubkey: '33'.repeat(32) } as Session
const buyerSession = { pubkey: '77'.repeat(32) } as Session

afterEach(() => {
  localStorage.clear()
  setV03TradeSnapshot([])
  vi.unstubAllGlobals()
})

describe('trades that need the user', () => {
  const seen = { [TRADE]: now, 'v02-1': now }

  it('counts an incoming v0.3 offer for the seller', () => {
    const trade = summary({ role: 'seller', state: 'offered' })
    expect(v03TradeNeedsAction(trade, now)).toBe(true)
    expect(v03TradeNeedsYou(trade, seen, now)).toBe(true)
  })

  it('counts a late seller answer that the buyer must confirm', () => {
    const trade = summary({ role: 'buyer', state: 'accepted', lockApproved: false })
    expect(v03TradeNeedsAction(trade, now)).toBe(true)
  })

  it('counts a proposal waiting on this user', () => {
    const incoming = proposal({ from: 'seller', action: { kind: 'settle', allocation: split } })
    const trade = summary({ role: 'buyer', state: 'locked', proposals: [incoming] })
    expect(v03TradeNeedsAction(trade, now)).toBe(true)
  })

  it('does not count a full refund the app auto-signs', () => {
    const incoming = proposal({ from: 'seller', action: { kind: 'settle', allocation: refund } })
    const trade = summary({
      role: 'buyer',
      state: 'locked',
      proposals: [incoming],
      received: [
        message({
          id: 'aa'.repeat(32),
          type: 'delivery/1/details',
          trade: TRADE,
          re: TRADE,
          author: BUYER,
          recipient: SELLER,
          createdAt: now - 60,
          body: { method: 'ship', details: 'Leave at the desk' },
        }),
      ],
    })
    trade.trade.agreement!.ext = { 'delivery/1': { method: 'ship' } }
    expect(v03TradeNeedsAction(trade, now)).toBe(false)
    expect(v03TradeNeedsYou(trade, seen, now)).toBe(false)
  })

  it('counts a re-offer ask for the buyer and an agree that still needs the seller', () => {
    const place = message({
      id: 'aa'.repeat(32),
      type: 'delivery/1/details',
      trade: TRADE,
      re: TRADE,
      author: BUYER,
      recipient: SELLER,
      createdAt: now - 60,
      body: { method: 'ship', details: 'Leave at the desk' },
    })
    const ask = message({
      id: 'a1'.repeat(32),
      type: 'reoffer/1/ask',
      trade: TRADE,
      re: TRADE,
      author: SELLER,
      recipient: BUYER,
      createdAt: now - 30,
      body: { price: 4000 },
    })
    const waiting = summary({ role: 'buyer', state: 'locked', received: [place, ask] })
    waiting.trade.agreement!.ext = { 'delivery/1': { method: 'ship' } }
    expect(v03TradeNeedsAction(waiting, now)).toBe(true)

    const agreed = summary({
      role: 'buyer',
      state: 'locked',
      received: [
        place,
        ask,
        message({
          id: 'a2'.repeat(32),
          type: 'reoffer/1/agree',
          trade: TRADE,
          re: ask.id,
          author: BUYER,
          recipient: SELLER,
          createdAt: now - 10,
          body: { price: 4000 },
        }),
      ],
    })
    agreed.trade.agreement!.ext = { 'delivery/1': { method: 'ship' } }
    expect(v03TradeNeedsAction(agreed, now)).toBe(false)

    const sellerAgreed = summary({
      role: 'seller',
      state: 'locked',
      received: [
        { ...place, author: BUYER, recipient: SELLER },
        { ...ask, author: SELLER, recipient: BUYER },
        message({
          id: 'a2'.repeat(32),
          type: 'reoffer/1/agree',
          trade: TRADE,
          re: ask.id,
          author: BUYER,
          recipient: SELLER,
          createdAt: now - 10,
          body: { price: 4000 },
        }),
      ],
    })
    sellerAgreed.record.peer = BUYER
    sellerAgreed.trade.agreement!.ext = { 'delivery/1': { method: 'ship' } }
    expect(v03TradeNeedsAction(sellerAgreed, now)).toBe(true)
  })

  it('counts a top-up waiting on the buyer tap', () => {
    const incoming = proposal({
      id: 'b1'.repeat(32),
      from: 'seller',
      action: { kind: 'amend', next: summary({ state: 'locked' }).trade.agreement!, nextHash: 'ee'.repeat(32), topUp: 1500 },
      approved: true,
    })
    const trade = summary({
      role: 'buyer',
      state: 'locked',
      proposals: [incoming],
      received: [
        message({
          id: 'aa'.repeat(32),
          type: 'delivery/1/details',
          trade: TRADE,
          re: TRADE,
          author: BUYER,
          recipient: SELLER,
          createdAt: now - 60,
          body: { method: 'ship', details: 'Leave at the desk' },
        }),
        message({
          id: 'b2'.repeat(32),
          type: 'approve',
          trade: TRADE,
          re: incoming.id,
          author: SELLER,
          recipient: BUYER,
          createdAt: now - 20,
          body: { contract: { tx: 'cc'.repeat(32) } },
        }),
      ],
    })
    trade.trade.agreement!.ext = { 'delivery/1': { method: 'ship' } }
    expect(v03TradeNeedsAction(trade, now)).toBe(true)
  })

  it('counts a v0.3 lock step and a delivery step awaiting this user', () => {
    expect(v03TradeNeedsAction(summary({ role: 'buyer', state: 'accepted' }), now)).toBe(true)
    const locked = summary({
      role: 'seller',
      state: 'locked',
      received: [message({
        id: 'aa'.repeat(32),
        type: 'delivery/1/details',
        trade: TRADE,
        re: TRADE,
        author: BUYER,
        recipient: SELLER,
        createdAt: now - 40,
        body: { method: 'ship', details: 'Leave at the desk' },
      })],
    })
    locked.trade.agreement!.ext = { 'delivery/1': { method: 'ship' } }
    expect(v03TradeNeedsAction(locked, now)).toBe(true)
  })

  it('counts a v0.3 deadline that is soon', () => {
    const trade = summary({ role: 'buyer', state: 'offered', expires: now + 3600 })
    expect(v03TradeNeedsAction(trade, now)).toBe(true)
  })

  it('counts v0.2 offer, proposal, lock, delivery, and deadline cases', () => {
    expect(v02TradeNeedsAction(v02({ stage: 'offered', role: 'seller' }), 'seller', now)).toBe(true)
    expect(v02TradeNeedsAction(v02({
      stage: 'locked',
      role: 'buyer',
      buyerBoarded: true,
      sellerBoarded: true,
      cancelRequest: { from: 'seller', note: '', createdAt: now - 10 },
    }), 'buyer', now)).toBe(true)
    expect(v02TradeNeedsAction(v02({ stage: 'boarding', role: 'buyer', buyerBoarded: false }), 'buyer', now)).toBe(true)
    const shipping = v02({
      stage: 'locked',
      role: 'seller',
      buyerBoarded: true,
      sellerBoarded: true,
      deliveryReady: true,
    })
    shipping.trade.listing.fulfillment = 'shipping'
    expect(v02TradeNeedsAction(shipping, 'seller', now)).toBe(true)
    expect(v02TradeNeedsAction(v02({
      stage: 'offered',
      role: 'buyer',
      offerExpiresAt: now + 600,
    }), 'buyer', now)).toBe(true)
  })

  it('does not count completed trades', () => {
    expect(v03TradeNeedsYou(summary({ state: 'settled' }), {}, now)).toBe(false)
    expect(v03TradeNeedsYou(summary({ state: 'expired' }), {}, now)).toBe(false)
    expect(v03TradeNeedsYou(summary({ state: 'ended' }), {}, now)).toBe(false)
    expect(v02TradeNeedsYou(v02({ stage: 'closed' }), 'seller', {}, now)).toBe(false)
    expect(countTradesNeedYou({
      v02: [v02({ stage: 'closed' })],
      v03: [summary({ state: 'settled' })],
      session: sellerSession,
      lastSeen: {},
      now,
    })).toBe(0)
  })

  it('counts an unseen update until the user opens that trade, then keeps action items', () => {
    const waiting = summary({ role: 'buyer', state: 'offered', at: now - 20 })
    expect(v03TradeNeedsAction(waiting, now)).toBe(false)
    expect(v03TradeNeedsYou(waiting, {}, now)).toBe(true)

    markTradeSeen(waiting.record.id, now - 20, now)
    expect(readTradeLastSeen()[waiting.record.id]).toBe(now)
    expect(v03TradeNeedsYou(waiting, readTradeLastSeen(), now)).toBe(false)

    const offer = summary({ id: TRADE, role: 'seller', state: 'offered' })
    markTradeSeen(offer.record.id, now - 60, now)
    expect(v03TradeNeedsYou(offer, readTradeLastSeen(), now)).toBe(true)
  })

  it('builds the Trades aria-label from the count', () => {
    expect(tradesNeedYouLabel(0)).toBeUndefined()
    expect(tradesNeedYouLabel(2)).toBe('Trades, 2 need you')
  })

  it('sets and clears the PWA app badge when the browser supports it', () => {
    const setAppBadge = vi.fn(async () => {})
    const clearAppBadge = vi.fn(async () => {})
    vi.stubGlobal('navigator', { setAppBadge, clearAppBadge })
    syncAppBadge(2)
    expect(setAppBadge).toHaveBeenCalledWith(2)
    syncAppBadge(0)
    expect(clearAppBadge).toHaveBeenCalled()
    vi.stubGlobal('navigator', {})
    expect(() => syncAppBadge(3)).not.toThrow()
  })

  it('counts mixed live trades and ignores a seen waiting trade', () => {
    const offer = summary({ id: OFFER, role: 'seller', state: 'offered' })
    const waiting = summary({ id: WAIT, role: 'buyer', state: 'offered' })
    expect(countTradesNeedYou({
      v03: [offer, waiting],
      lastSeen: { [WAIT]: now },
      now,
    })).toBe(1)
    expect(countTradesNeedYou({
      v02: [v02({ stage: 'offered', role: 'seller' })],
      session: sellerSession,
      lastSeen: { 'v02-1': now },
      now,
    })).toBe(1)
    expect(countTradesNeedYou({
      v02: [v02({ stage: 'offered', role: 'buyer' })],
      session: buyerSession,
      lastSeen: { 'v02-1': now },
      now,
    })).toBe(0)
  })
})
