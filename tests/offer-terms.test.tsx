/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OfferBuilder, type OfferDraft } from '../src/components/OfferBuilder'
import { OfferReview } from '../src/components/OfferReview'
import { agreedHandoffMode, waitingOnRole, whoseTurnLabel } from '../src/lib/tradeGuide'
import { readTradeSchedule } from '../src/lib/tradeSchedule'
import { offerTermsFromBody } from '../src/protocol/offerTerms'
import { ARRIVED_KIND } from '../src/protocol/tradeReducer'
import { agreedTradeTimeoutAt, applyLocalAction, applyVerifiedEvent, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { sampleListings } from '../src/sandbox/samples'
import type { Listing, OfferMethod, OfferTerms, Role, StoredTrade } from '../src/types'

const DAY = 24 * 60 * 60
const BUYER = 'b'.repeat(64)
const SELLER = 'c'.repeat(64)
const listing: Listing = { ...sampleListings()[0]!, priceSats: 78_000, bondRatio: 1, fulfillment: 'both', tradePubkey: SELLER }

/** The same trade on two devices, each with its own copy of the listing. */
function twoDevices(item: Listing = listing) {
  const make = (userRole: Role) =>
    createOfferTrade({
      listing: { ...item },
      tradeId: 'trade_terms',
      session: null,
      demo: true,
      userRole,
      actors: {
        buyerSecret: '',
        sellerSecret: '',
        buyerPubkey: 'd'.repeat(64),
        sellerPubkey: item.pubkey,
        buyerArkSecret: '',
        sellerArkSecret: '',
        buyerArkPk: 'e'.repeat(64),
        sellerArkPk: 'f'.repeat(64),
        buyerTradePubkey: BUYER,
        sellerTradePubkey: SELLER,
      },
      buyerLud16: 'maya@strike.me',
      sellerLud16: 'dan@strike.me',
    })
  const devices: Record<Role, StoredTrade> = { buyer: make('buyer'), seller: make('seller') }
  const act = (role: Role, type: Parameters<typeof applyLocalAction>[3], body: Record<string, unknown> = {}) => {
    const other = role === 'buyer' ? 'seller' : 'buyer'
    const done = applyLocalAction(devices[role], null, role, type, body)
    devices[role] = done.stored
    const received = applyVerifiedEvent(devices[other], done.event)
    devices[other] = received.stored
    return received.applied
  }
  const offer = (terms: OfferTerms | null, method: OfferMethod | null = null) =>
    act('buyer', 'trade.offer', offerBodyFor(devices.buyer, null, { terms, method }))
  const lock = () => {
    act('seller', 'trade.accept', {})
    act('buyer', 'trade.fund_psbt', { role: 'buyer' })
    act('seller', 'trade.fund_psbt', { role: 'seller' })
    act('seller', 'trade.fund_finalize', { timeoutAt: agreedTradeTimeoutAt(devices.seller) })
  }
  return { devices, act, offer, lock }
}

afterEach(cleanup)

describe('custom offers between two devices', () => {
  it('gives both devices the same price, deposit, terms, and payouts', () => {
    const { devices, offer, lock } = twoDevices()
    expect(offer({ itemSats: 70_000, extraSats: 12_000, bondRatio: 0.5 }, 'delivery')).toBe(true)
    lock()
    for (const role of ['buyer', 'seller'] as const) {
      const { trade } = devices[role]
      expect(trade.stage).toBe('locked')
      expect(trade.listing).toMatchObject({ priceSats: 82_000, bondRatio: 0.5 })
      expect(trade.payoff).toMatchObject({ buyerLock: 123_000, sellerBond: 41_000, happy: { seller: 123_000, buyer: 41_000 } })
      expect(trade.offerMethod).toBe('delivery')
    }
    expect(devices.buyer.trade.termsHash).toBe(devices.seller.trade.termsHash)
  })

  it('keeps the agreed price after the trade is rebuilt from its events', () => {
    const { devices, act, offer, lock } = twoDevices()
    offer({ itemSats: 70_000, extraSats: 5_000, bondRatio: 1 }, 'delivery')
    lock()
    act('buyer', 'trade.chat', { text: 'Hi', msgId: 'm1' })
    act('seller', 'trade.chat', { text: 'Hello', msgId: 'm2' })
    expect(devices.seller.trade.listing.priceSats).toBe(75_000)
    expect(devices.buyer.trade.chat).toHaveLength(2)
  })

  it('sends no terms for a standard offer, so an older app still agrees', () => {
    const { devices } = twoDevices()
    const body = offerBodyFor(devices.buyer, null, { terms: { itemSats: 78_000, extraSats: 0, bondRatio: 1 }, method: 'meetup' })
    expect(body).not.toHaveProperty('terms')
    expect(body.method).toBe('meetup')
  })

  it('never treats an older app\'s accept as agreement to a custom offer', () => {
    const { devices } = twoDevices()
    const body = offerBodyFor(devices.buyer, null, { terms: { itemSats: 70_000, extraSats: 0, bondRatio: 0.5 }, method: 'meetup' })
    devices.buyer = applyLocalAction(devices.buyer, null, 'buyer', 'trade.offer', body).stored
    // An older app does not know about terms, so it sees a full price offer and accepts that.
    const { terms: _terms, ...asOlderAppReadsIt } = body
    const older = applyLocalAction(devices.seller, null, 'buyer', 'trade.offer', asOlderAppReadsIt).stored
    const accept = applyLocalAction(older, null, 'seller', 'trade.accept', {})
    expect(accept.stored.trade.listing.priceSats).toBe(78_000)
    const received = applyVerifiedEvent(devices.buyer, accept.event)
    expect(received.applied).toBe(false)
    expect(received.stored.trade.stage).toBe('offered')
  })

  it.each([
    [{ itemSats: 999, extraSats: 0, bondRatio: 1 }],
    [{ itemSats: 70_000.5, extraSats: 0, bondRatio: 1 }],
    [{ itemSats: 70_000, extraSats: -5_000, bondRatio: 1 }],
    [{ itemSats: 70_000, extraSats: 0, bondRatio: 0.01 }],
    [{ itemSats: 70_000, extraSats: 0, bondRatio: 5 }],
    [{ itemSats: '70000', extraSats: 0, bondRatio: 1 }],
    [null],
  ])('refuses unsafe terms from the other device: %j', (terms) => {
    expect(offerTermsFromBody({ terms }).error).toBeTruthy()
    const { devices, act } = twoDevices()
    expect(act('buyer', 'trade.offer', { ...offerBodyFor(devices.buyer, null), terms })).toBe(false)
    expect(devices.seller.trade.stage).toBe('idle')
    expect(devices.seller.trade.listing.priceSats).toBe(78_000)
  })
})

describe('messages that arrive out of order', () => {
  it.each(['in order', 'accept first'])('keeps a chat the seller sent before accepting, %s', (order) => {
    const { devices, offer } = twoDevices()
    offer(null)
    const emit = (type: Parameters<typeof applyLocalAction>[3], body: Record<string, unknown> = {}) => {
      const done = applyLocalAction(devices.seller, null, 'seller', type, body)
      devices.seller = done.stored
      return done.event
    }
    const sent = [emit('trade.chat', { text: 'Saturday only, is that ok?', msgId: 'm1' }), emit('trade.accept')]
    for (const event of order === 'in order' ? sent : [...sent].reverse()) devices.buyer = applyVerifiedEvent(devices.buyer, event).stored
    // A relay may send the same message twice.
    const again = applyVerifiedEvent(devices.buyer, sent[0]!)
    expect(again.applied).toBe(false)
    expect(devices.buyer.trade.stage).toBe('accepted')
    expect(devices.buyer.trade.chat!.map((item) => item.text)).toEqual(['Saturday only, is that ok?'])
  })
})

describe('delivery steps', () => {
  it('follows the agreed way to hand over, not the placeholder a new trade starts with', () => {
    const shipped = twoDevices({ ...listing, fulfillment: 'shipping' })
    shipped.offer(null)
    shipped.lock()
    const { trade } = shipped.devices.buyer
    expect(trade.handoffMode).toBe('meetup')
    expect(agreedHandoffMode(trade)).toBe('ship')
    expect(readTradeSchedule(trade)?.title).toBe('Seller ships the item')

    const met = twoDevices()
    met.offer(null, 'pickup')
    met.lock()
    expect(agreedHandoffMode(met.devices.seller.trade)).toBe('meetup')
  })

  it('names the person who must act at each point', () => {
    const { devices, act, offer, lock } = twoDevices()
    offer(null, 'delivery')
    lock()
    expect(waitingOnRole(devices.buyer.trade, 'buyer')).toBeNull()
    expect(whoseTurnLabel(devices.buyer.trade, 'buyer')).toBe('Tell the seller where to send it')
    act('buyer', 'trade.delivery_info', { mode: 'ship', details: '88 Valencia Street' })
    expect(waitingOnRole(devices.buyer.trade, 'buyer')).toBe('seller')
    expect(whoseTurnLabel(devices.seller.trade, 'seller')).toBe('Ship the item')
    act('seller', 'trade.fulfill', { mode: 'ship', details: 'TRACK-1' })
    expect(waitingOnRole(devices.seller.trade, 'seller')).toBe('buyer')
    expect(whoseTurnLabel(devices.buyer.trade, 'buyer')).toBe('Your item is on its way')
  })

  it('starts the check time when the buyer says it arrived, on both devices', () => {
    const { devices, act, offer, lock } = twoDevices()
    offer(null, 'delivery')
    lock()
    const arrived = { text: 'It arrived.', msgId: 'a1', kind: ARRIVED_KIND }
    act('buyer', 'trade.chat', { ...arrived, msgId: 'early' })
    expect(devices.buyer.trade.receivedAt).toBeNull()
    act('seller', 'trade.fulfill', { mode: 'ship', details: 'TRACK-1' })
    act('seller', 'trade.chat', { ...arrived, msgId: 'forged' })
    expect(devices.seller.trade.receivedAt).toBeNull()
    act('buyer', 'trade.chat', arrived)
    for (const role of ['buyer', 'seller'] as const) {
      const { trade } = devices[role]
      expect(trade.receivedAt).toBeTruthy()
      expect(readTradeSchedule(trade)).toMatchObject({ step: 'check', dueAt: trade.receivedAt! + 2 * DAY })
      expect(trade.chat!.at(-1)!.text).toBe('It arrived.')
    }
  })
})

describe('offer form', () => {
  const setup = (item = listing) => {
    const onSend = vi.fn<(draft: OfferDraft) => void>()
    render(<OfferBuilder listing={item} busy={false} onSend={onSend} />)
    return onSend
  }

  it('sends the listing price untouched when the buyer changes nothing', () => {
    const onSend = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Send offer' }))
    expect(onSend.mock.calls[0]![0].terms).toEqual({ itemSats: 78_000, extraSats: 0, bondRatio: 1 })
  })

  it('adds delivery pay and a lower deposit to the total', () => {
    const onSend = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Delivery' }))
    fireEvent.click(screen.getByRole('button', { name: 'Raise: Extra for delivery' }))
    fireEvent.click(screen.getByRole('button', { name: '50%' }))
    expect(screen.getByText(/seller has less to lose/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Send offer' }))
    const { terms, method } = onSend.mock.calls[0]![0]
    expect(method).toBe('delivery')
    expect(terms.extraSats).toBeGreaterThan(0)
    expect(terms.bondRatio).toBe(0.5)
  })

  it('asks for an optional coarse destination only when Delivery is selected', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: 'Delivery' }))
    expect(screen.getByLabelText('ZIP / city / state / country (optional)')).toBeTruthy()
    expect(screen.getByPlaceholderText('90210, CA, US')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Meetup' }))
    expect(screen.queryByLabelText('ZIP / city / state / country (optional)')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Pickup' }))
    expect(screen.queryByLabelText('ZIP / city / state / country (optional)')).toBeNull()
  })

  it('drops the delivery pay when the buyer changes to a meetup', () => {
    const onSend = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Delivery' }))
    fireEvent.click(screen.getByRole('button', { name: 'Raise: Extra for delivery' }))
    fireEvent.click(screen.getByRole('button', { name: 'Meetup' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send offer' }))
    expect(onSend.mock.calls[0]![0].terms.extraSats).toBe(0)
  })

  it('tells the seller when an offer is below their price or deposit', () => {
    const { devices, offer } = twoDevices()
    offer({ itemSats: 70_000, extraSats: 0, bondRatio: 0.25 }, 'meetup')
    render(<OfferReview trade={devices.seller.trade} asking={listing} />)
    expect(screen.getByRole('note').textContent).toMatch(/8,000 sats below your asking price.*25% deposit. You asked for 100%/)
  })

  it('shows the buyer shipping zone on a delivery offer', () => {
    const { devices } = twoDevices()
    devices.buyer = applyLocalAction(
      devices.buyer,
      null,
      'buyer',
      'trade.offer',
      offerBodyFor(devices.buyer, null, { method: 'delivery', shippingZone: '90210, CA, US' }),
    ).stored
    devices.seller = applyVerifiedEvent(devices.seller, devices.buyer.events![0]!).stored
    render(<OfferReview trade={devices.seller.trade} asking={listing} />)
    expect(screen.getByText('90210, CA, US')).toBeTruthy()
    expect(screen.getByText('Ships toward')).toBeTruthy()
  })
})
