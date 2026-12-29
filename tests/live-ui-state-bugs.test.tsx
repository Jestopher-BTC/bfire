/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { useState } from 'react'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { TradeStepper } from '../src/components/TradeStepper'
import { TradeTimeline } from '../src/components/TradeTimeline'
import { TradeChat } from '../src/components/TradeChat'
import { TradeHeader } from '../src/components/TradeHeader'
import { OfferBuilder } from '../src/components/OfferBuilder'
import { SettledBalanceBanner } from '../src/components/SettledBalanceBanner'
import { ForfeitBeneficiary } from '../src/components/ForfeitBeneficiary'
import { chatLedgerEvents, partyHandle, tradeMilestones } from '../src/lib/tradeLedger'
import { isTradeFinished } from '../src/lib/tradeGuide'
import type { OfferMethod, StoredTrade, TradeState } from '../src/types'

vi.mock('../src/state/AppState', () => ({
  useAppState: () => mockAppState,
}))

let mockAppState: Record<string, unknown> = {}

const listing = { ...sampleListings()[0]!, priceSats: 2506, location: 'San Francisco' }

afterEach(() => {
  cleanup()
  mockAppState = {}
})

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function practice(overrides: Partial<StoredTrade['trade']> = {}): StoredTrade {
  const buyer = keys()
  const seller = keys()
  const stored = createOfferTrade({
    listing: { ...listing, pubkey: seller.pubkey, tradePubkey: seller.pubkey },
    tradeId: 'trade_live_ui_bugs',
    session: null,
    demo: true,
    userRole: 'buyer',
    actors: {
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
    },
    buyerLud16: 'treasury@ambosspay.com',
    sellerLud16: 'treasury@ambosspay.com',
    buyerDisplayName: 'Greg Test Buyer',
    sellerDisplayName: 'Greg Test Seller',
  })
  return { ...stored, trade: { ...stored.trade, ...overrides } }
}

function lockTrade(stored: StoredTrade): StoredTrade {
  let next = applyLocalAction(stored, null, 'buyer', 'trade.offer', {
    ...offerBodyFor(stored, null),
    buyerDisplayName: stored.trade.buyerDisplayName,
    sellerDisplayName: stored.trade.sellerDisplayName,
  }).stored
  next = applyLocalAction(next, null, 'seller', 'trade.accept', {
    sellerArkPk: next.actors.sellerArkPk,
    sellerDisplayName: stored.trade.sellerDisplayName,
  }).stored
  next = applyLocalAction(next, null, 'buyer', 'trade.fund_psbt', { role: 'buyer', sats: next.trade.payoff.buyerLock }).stored
  next = applyLocalAction(next, null, 'seller', 'trade.fund_psbt', { role: 'seller', sats: next.trade.payoff.sellerBond }).stored
  const timeoutAt = (next.trade.acceptedAt ?? 1) + next.trade.listing.timeoutSec
  return applyLocalAction(next, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
}

function cancelAfterLock(stored: StoredTrade): StoredTrade {
  let next = applyLocalAction(stored, null, 'seller', 'trade.cancel_request', { note: 'Cannot ship' }).stored
  next = applyLocalAction(next, null, 'buyer', 'trade.cancel_approve', {}).stored
  return {
    ...next,
    trade: {
      ...next.trade,
      settleArkTxid: '25a9e8b0deadbeef',
      settlementAction: 'cancel',
      settledAt: (next.trade.acceptedAt ?? 1) + 50,
    },
  }
}

describe('post-lock mutual cancel end screen', () => {
  it('keeps the pre-lock ending when nothing was locked', () => {
    let stored = practice()
    stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.accept', { sellerArkPk: stored.actors.sellerArkPk }).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.withdraw', {}).stored
    render(
      <MemoryRouter>
        <TradeStepper trade={stored.trade} role="buyer" demo actions={{}} />
      </MemoryRouter>,
    )
    expect(screen.getByText('This trade ended. No sats moved.')).toBeTruthy()
    expect(screen.getByText('Nothing was locked, or any unlocked amount stayed with its owner.')).toBeTruthy()
  })

  it('shows refunded copy after a post-lock mutual cancel', () => {
    const stored = cancelAfterLock(lockTrade(practice()))
    expect(stored.trade.stage).toBe('canceled')
    render(
      <MemoryRouter>
        <TradeStepper trade={stored.trade} role="buyer" demo actions={{}} />
      </MemoryRouter>,
    )
    expect(screen.getByText('Trade canceled by mutual agreement')).toBeTruthy()
    expect(screen.getByText(/All locked deposits were returned to each side's wallet/)).toBeTruthy()
    expect(screen.getByText(/25a9e8b0deadbeef/)).toBeTruthy()
    expect(screen.queryByText('This trade ended. No sats moved.')).toBeNull()
    expect(screen.queryByText(/Nothing was locked/)).toBeNull()
  })
})

describe('post-cancel timeline and forfeit warning', () => {
  it('marks unfinished steps skipped and hides the active timeout warning after refund', () => {
    const stored = cancelAfterLock(lockTrade(practice()))
    const milestones = tradeMilestones(stored.trade)
    expect(milestones.find((item) => item.id === 'handoff')).toMatchObject({ status: 'skipped', detail: 'Canceled' })
    expect(milestones.find((item) => item.id === 'release')).toMatchObject({ status: 'skipped', detail: 'Canceled' })
    expect(milestones.some((item) => item.detail === 'In progress' || item.detail === 'pending')).toBe(false)

    render(
      <MemoryRouter>
        <TradeTimeline trade={stored.trade} />
        {isTradeFinished(stored.trade) ? null : <ForfeitBeneficiary listing={stored.trade.listing} compact />}
      </MemoryRouter>,
    )
    expect(screen.queryByText('In progress')).toBeNull()
    expect(screen.queryByText('pending')).toBeNull()
    expect(screen.getByText('Canceled · deposits returned')).toBeTruthy()
    expect(screen.queryByText(/If this trade times out/)).toBeNull()
    expect(screen.queryByText(/Locked sats go to/)).toBeNull()
  })
})

describe('settled balance banner', () => {
  it('shows the live free balance and refreshes after escrow lock', () => {
    const refreshArkWallet = vi.fn()
    const locked = lockTrade(practice())
    locked.demo = false
    locked.trade.sandbox = false
    mockAppState = {
      sandbox: false,
      arkStatus: { balanceSats: 982 },
      trades: [locked],
      refreshArkWallet,
    }
    const { rerender } = render(
      <MemoryRouter initialEntries={[`/trades/${locked.id}`]}>
        <SettledBalanceBanner />
      </MemoryRouter>,
    )
    expect(refreshArkWallet).toHaveBeenCalled()
    expect(screen.getByText(/982 sats settled/)).toBeTruthy()
    expect(screen.queryByText(/5,994 sats settled/)).toBeNull()

    mockAppState = { ...mockAppState, arkStatus: { balanceSats: 5994 } }
    rerender(
      <MemoryRouter initialEntries={[`/trades/${locked.id}`]}>
        <SettledBalanceBanner />
      </MemoryRouter>,
    )
    mockAppState = { ...mockAppState, arkStatus: { balanceSats: 982 } }
    rerender(
      <MemoryRouter initialEntries={[`/trades/${locked.id}`]}>
        <SettledBalanceBanner />
      </MemoryRouter>,
    )
    expect(screen.getByText(/982 sats settled/)).toBeTruthy()
    expect(screen.queryByText(/5,994 sats settled/)).toBeNull()
  })
})

describe('chat display names', () => {
  it('prefers profile display names over a shared Lightning handle', () => {
    let stored = practice()
    stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', {
      ...offerBodyFor(stored, null),
      buyerDisplayName: 'Greg Test Buyer',
    }).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.accept', {
      sellerArkPk: stored.actors.sellerArkPk,
      sellerDisplayName: 'Greg Test Seller',
    }).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.chat', { text: 'On my way', msgId: 'msg_buyer' }).stored

    expect(partyHandle(stored.trade, 'buyer')).toBe('Greg Test Buyer (Buyer)')
    expect(partyHandle(stored.trade, 'seller')).toBe('Greg Test Seller (Seller)')

    render(<TradeChat trade={stored.trade} role="seller" />)
    expect(screen.getByText('Encrypted trade chat · Greg Test Buyer (Buyer) & Greg Test Seller (Seller)')).toBeTruthy()
    expect(screen.getByText('Greg Test Buyer (Buyer)')).toBeTruthy()
    expect(screen.queryByText('treasury')).toBeNull()

    stored = {
      ...stored,
      trade: { ...stored.trade, buyerDisplayName: '', sellerDisplayName: '' },
    }
    cleanup()
    render(<TradeChat trade={stored.trade} role="seller" />)
    expect(screen.getByText('Encrypted trade chat · treasury (Buyer) & treasury (Seller)')).toBeTruthy()

    const unnamed = practice({ buyerDisplayName: '', sellerDisplayName: '', sellerLud16: '' })
    unnamed.trade.stage = 'offered'
    cleanup()
    render(<TradeChat trade={unnamed.trade} role="buyer" localDisplayName="Greg Test Buyer" />)
    expect(screen.getByText('Encrypted trade chat · Greg Test Buyer (Buyer) & Seller')).toBeTruthy()
  })
})

function OfferHeaderHarness() {
  const [trade] = useState<TradeState>(() => practice().trade)
  const [method, setMethod] = useState<OfferMethod | null>(null)
  return (
    <MemoryRouter>
      <TradeHeader trade={trade} previewOfferMethod={method} />
      <OfferBuilder listing={trade.listing} busy={false} onSend={() => undefined} onDraftChange={(draft) => setMethod(draft.method)} />
    </MemoryRouter>
  )
}

describe('offer header and chat milestone order', () => {
  it('updates the offer header as soon as Meetup switches to Delivery', async () => {
    const user = userEvent.setup()
    render(<OfferHeaderHarness />)
    expect(screen.getByText(/Meetup \(San Francisco\)/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Delivery' }))
    expect(screen.getByText(/Delivery \(San Francisco\)/)).toBeTruthy()
    expect(screen.queryByText(/Meetup \(San Francisco\)/)).toBeNull()
  })

  it('places Payment released after earlier chat messages', () => {
    let stored = lockTrade(practice())
    stored = applyLocalAction(stored, null, 'buyer', 'trade.chat', { text: 'Leaving now', msgId: 'msg_leave' }).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.fulfill', { mode: 'meetup', details: 'Cafe' }).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.chat', { text: 'Got it, thanks', msgId: 'msg_got' }).stored
    stored = applyLocalApplyRelease(stored)

    const events = chatLedgerEvents(stored.trade)
    const released = events.find((item) => item.id === 'evt-closed')
    const lastChat = stored.trade.chat?.at(-1)
    expect(released).toBeTruthy()
    expect(lastChat).toBeTruthy()
    expect(released!.at).toBeGreaterThanOrEqual(lastChat!.createdAt)

    render(<TradeChat trade={stored.trade} role="buyer" />)
    const items = [...document.querySelectorAll('.chat li')].map((node) => node.textContent ?? '')
    const releasedAt = items.findIndex((text) => text.includes('Payment released'))
    const olderAt = items.findIndex((text) => text.includes('Leaving now'))
    const laterAt = items.findIndex((text) => text.includes('Got it, thanks'))
    expect(olderAt).toBeGreaterThanOrEqual(0)
    expect(laterAt).toBeGreaterThan(olderAt)
    expect(releasedAt).toBeGreaterThan(laterAt)
  })
})

function applyLocalApplyRelease(stored: StoredTrade): StoredTrade {
  const released = applyLocalAction(stored, null, 'buyer', 'trade.release').stored
  return {
    ...released,
    trade: {
      ...released.trade,
      handshake: released.trade.handshake.filter((item) => item.type !== 'trade.release'),
      clock: stored.trade.clock,
      settledAt: (stored.trade.chat?.at(-1)?.createdAt ?? stored.trade.clock) + 5,
    },
  }
}
