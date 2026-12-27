/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { TradeStepper } from '../src/components/TradeStepper'
import { sellerDestinationLabel, sellerDestinationVisible } from '../src/lib/sellerDestination'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { sampleBtcOffers, sampleListings } from '../src/sandbox/samples'
import type { Listing, Role, StoredTrade } from '../src/types'

afterEach(() => {
  cleanup()
})

function practice(listing: Listing, tradeId: string): StoredTrade {
  const buyer = generateSecretKey()
  const seller = generateSecretKey()
  return createOfferTrade({
    listing,
    tradeId,
    session: null,
    demo: true,
    userRole: 'buyer',
    actors: {
      buyerSecret: bytesToHex(buyer),
      sellerSecret: bytesToHex(seller),
      buyerPubkey: getPublicKey(buyer),
      sellerPubkey: listing.pubkey,
      buyerArkSecret: bytesToHex(generateSecretKey()),
      sellerArkSecret: bytesToHex(generateSecretKey()),
      buyerArkPk: getPublicKey(generateSecretKey()),
      sellerArkPk: getPublicKey(generateSecretKey()),
      buyerTradePubkey: getPublicKey(buyer),
      sellerTradePubkey: getPublicKey(seller),
    },
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
}

function lockTrade(stored: StoredTrade, method?: 'meetup' | 'pickup' | 'delivery'): StoredTrade {
  let next = applyLocalAction(stored, null, 'buyer', 'trade.offer', {
    ...offerBodyFor(stored, null),
    ...(method ? { method } : {}),
  }).stored
  next = applyLocalAction(next, null, 'seller', 'trade.accept', { sellerArkPk: next.actors.sellerArkPk }).stored
  next = applyLocalAction(next, null, 'buyer', 'trade.fund_psbt', { role: 'buyer', sats: next.trade.payoff.buyerLock }).stored
  next = applyLocalAction(next, null, 'seller', 'trade.fund_psbt', { role: 'seller', sats: next.trade.payoff.sellerBond }).stored
  const timeoutAt = (next.trade.acceptedAt ?? 1) + next.trade.listing.timeoutSec
  return applyLocalAction(next, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
}

function renderStep(trade: StoredTrade['trade'], role: Role) {
  return render(
    <MemoryRouter>
      <TradeStepper trade={trade} role={role} actions={{}} />
    </MemoryRouter>,
  )
}

function destinationCallout(container: HTMLElement) {
  return container.querySelector('[data-next-step="true"] [data-seller-destination="true"]')
}

describe('seller destination callout', () => {
  it('shows Ship to / Deliver to with Maps and Copy on the seller delivery step', async () => {
    const listing = { ...sampleListings()[3]!, fulfillment: 'shipping' as const }
    let stored = practice(listing, 'trade_seller_ship')
    stored = lockTrade(stored, 'delivery')
    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', {
      mode: 'ship',
      details: '88 Valencia Street, Apt 4\nLeave with the doorman after 6pm',
      lat: 37.769,
      lng: -122.422,
    }).stored

    expect(sellerDestinationLabel(stored.trade)).toBe('Deliver to')
    const view = renderStep(stored.trade, 'seller')
    const callout = destinationCallout(view.container)
    expect(callout).toBeTruthy()
    expect(screen.getByText('Deliver to')).toBeTruthy()
    expect(screen.getByText(/88 Valencia Street, Apt 4/)).toBeTruthy()
    expect(screen.getByText(/Leave with the doorman after 6pm/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open in Maps' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy address' })).toBeTruthy()

    const shipButton = screen.getByRole('button', { name: 'I shipped it' })
    expect(callout!.compareDocumentPosition(shipButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    const user = userEvent.setup()
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      writable: true,
      value: { writeText, readText: async () => '' },
    })
    await user.click(screen.getByRole('button', { name: 'Copy address' }))
    expect(writeText).toHaveBeenCalledWith('88 Valencia Street, Apt 4\nLeave with the doorman after 6pm')
    expect(await screen.findByRole('button', { name: 'Copied ✓' })).toBeTruthy()
  })

  it('shows Meet at for a meetup trade on the seller handoff step', () => {
    const listing = sampleListings()[1]!
    let stored = practice(listing, 'trade_seller_meetup')
    stored = lockTrade(stored, 'meetup')
    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', {
      mode: 'meetup',
      details: 'Saturday noon at Mission cafe, window table',
    }).stored

    expect(sellerDestinationLabel(stored.trade)).toBe('Meet at')
    const view = renderStep(stored.trade, 'seller')
    expect(destinationCallout(view.container)).toBeTruthy()
    expect(screen.getByText('Meet at')).toBeTruthy()
    expect(screen.getByText('Saturday noon at Mission cafe, window table')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open in Maps' }).getAttribute('href')).toMatch(/maps|geo:/)
    expect(screen.getByRole('button', { name: 'Copy address' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'I handed it over' })).toBeTruthy()
  })

  it('shows Ship to when the agreed handoff is shipping without a delivery offer method', () => {
    const listing = { ...sampleListings()[0]!, fulfillment: 'both' as const }
    let stored = practice(listing, 'trade_seller_ship_to')
    stored = lockTrade(stored)
    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', {
      mode: 'ship',
      details: '100 Market Street, San Francisco',
    }).stored
    stored = {
      ...stored,
      trade: { ...stored.trade, offerMethod: null },
    }

    expect(sellerDestinationLabel(stored.trade)).toBe('Ship to')
    renderStep(stored.trade, 'seller')
    expect(screen.getByText('Ship to')).toBeTruthy()
    expect(screen.getByText('100 Market Street, San Francisco')).toBeTruthy()
  })

  it('keeps the buyer view and does not add the seller destination callout', () => {
    const listing = sampleListings()[1]!
    let stored = practice(listing, 'trade_buyer_meetup')
    stored = lockTrade(stored, 'meetup')
    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', {
      mode: 'meetup',
      details: 'Saturday noon at Mission cafe, window table',
    }).stored

    const view = renderStep(stored.trade, 'buyer')
    expect(destinationCallout(view.container)).toBeNull()
    expect(screen.queryByText('Meet at')).toBeNull()
    expect(screen.getByText('Saturday noon at Mission cafe, window table')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'I have it, pay the seller' })).toBeTruthy()
  })

  it('does not show a destination callout on digital or BTC trades', () => {
    const digital = { ...sampleListings()[0]!, fulfillment: 'digital' as const, location: 'Remote' }
    let stored = practice(digital, 'trade_digital')
    stored = lockTrade(stored)
    stored = {
      ...stored,
      trade: {
        ...stored.trade,
        deliveryReady: true,
        deliveryDetails: 'should-not-leak@example.com',
        deliveryMode: 'ship',
      },
    }
    expect(sellerDestinationVisible(stored.trade, 'seller')).toBe(false)
    const digitalView = renderStep(stored.trade, 'seller')
    expect(destinationCallout(digitalView.container)).toBeNull()
    expect(screen.queryByText('should-not-leak@example.com')).toBeNull()
    cleanup()

    const btc = sampleBtcOffers()[0]!
    let btcTrade = practice(btc, 'trade_btc')
    btcTrade = lockTrade(btcTrade)
    btcTrade = {
      ...btcTrade,
      trade: {
        ...btcTrade.trade,
        deliveryReady: true,
        deliveryDetails: 'Cash App $jess',
        deliveryMode: 'meetup',
      },
    }
    expect(sellerDestinationVisible(btcTrade.trade, 'seller')).toBe(false)
    const btcView = renderStep(btcTrade.trade, 'seller')
    expect(destinationCallout(btcView.container)).toBeNull()
  })

  it('shows the destination while the seller reviews an offer if the location is already provided', () => {
    const listing = { ...sampleListings()[3]!, fulfillment: 'shipping' as const }
    let stored = practice(listing, 'trade_offer_address')
    stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', {
      ...offerBodyFor(stored, null),
      method: 'delivery',
    }).stored
    stored = {
      ...stored,
      trade: {
        ...stored.trade,
        deliveryReady: true,
        deliveryMode: 'ship',
        deliveryDetails: '14 King Street, Lisbon',
      },
    }

    const view = renderStep(stored.trade, 'seller')
    expect(destinationCallout(view.container)).toBeTruthy()
    expect(screen.getByText('Deliver to')).toBeTruthy()
    expect(screen.getByText('14 King Street, Lisbon')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Accept' })).toBeTruthy()
    const accept = screen.getByRole('button', { name: 'Accept' })
    expect(
      destinationCallout(view.container)!.compareDocumentPosition(accept) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })
})
