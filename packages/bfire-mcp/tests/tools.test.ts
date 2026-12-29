import { describe, expect, it } from 'vitest'
import { listingFromEvent } from '../../../src/protocol/listing'
import { computePayoff } from '../../../src/protocol/payoff'
import { MIN_OFFER_SATS } from '../../../src/protocol/offerTerms'
import { LIVE_TRADING_DISABLED } from '../src/live'
import {
  handleCreateListing,
  handleGetPolicy,
  handlePlanEscrow,
  handlePlanSettlement,
  handleSearchListings,
  handleSendMessage,
  handleStartTrade,
} from '../src/handlers'
import { createListingSchema, planEscrowSchema, planSettlementSchema, startTradeSchema } from '../src/schemas'
import { z } from 'zod'
import { upsertTrade, type LocalTrade } from '../src/store'
import { sampleListingEvent, testRuntime } from './helpers'

describe('tool schemas and handlers', () => {
  it('rejects create_listing input that fails the zod schema', () => {
    const schema = z.object(createListingSchema)
    expect(schema.safeParse({ title: 'Skillet' }).success).toBe(false)
    expect(schema.safeParse({ title: 'Skillet', priceSats: 20_000 }).success).toBe(true)
  })

  it('does not accept a model-supplied human_approved flag', () => {
    expect('human_approved' in createListingSchema).toBe(false)
    expect('human_approved' in startTradeSchema).toBe(false)
    expect('human_approved' in planEscrowSchema).toBe(false)
    expect('human_approved' in planSettlementSchema).toBe(false)
    expect(z.object(startTradeSchema).safeParse({ naddr: 'abc', human_approved: true }).success).toBe(true)
  })

  it('exposes policy defaults including the maintainer forfeit address', async () => {
    const runtime = testRuntime()
    const result = await handleGetPolicy(runtime)
    expect(result.ok).toBe(true)
    expect(result.policy).toMatchObject({
      max_trade_sats: 100_000,
      default_forfeit_address: 'bfire@ambosspay.com',
      payout_lightning_address: 'agent@example.com',
      live_trading_enabled: false,
    })
  })

  it('filters live listings by query, price, fulfillment, and radius', async () => {
    const skillet = sampleListingEvent({ title: 'Cast iron skillet', priceSats: 20_000, fulfillment: 'meetup' })
    const ship = sampleListingEvent({
      title: 'Wool blanket',
      priceSats: 8_000,
      fulfillment: 'shipping',
      geohash: '',
    })
    const runtime = testRuntime([skillet, ship])
    const result = await handleSearchListings(runtime, {
      query: 'skillet',
      max_sats: 25_000,
      fulfillment: 'meetup',
      lat: 30.27,
      lng: -97.74,
      radius_km: 50,
      limit: 10,
    })
    expect(result.ok).toBe(true)
    expect(result.count).toBe(1)
    expect((result.listings as Array<{ title: string }>)[0]?.title).toMatch(/skillet/i)
  })

  it('creates a listing in dry-run with an unsigned kind 30402 preview and tp tag', async () => {
    const runtime = testRuntime()
    const tooCheap = await handleCreateListing(runtime, { title: 'Dust', priceSats: MIN_OFFER_SATS - 1 })
    expect(tooCheap.ok).toBe(false)
    const result = await handleCreateListing(runtime, {
      title: 'Cast iron skillet',
      summary: 'Seasoned pan',
      priceSats: 20_000,
      fulfillment: 'meetup',
      images: ['https://blossom.primal.net/example.jpg'],
      lat: 30.27,
      lng: -97.74,
    })
    expect(result.ok).toBe(true)
    expect(result.dry_run).toBe(true)
    expect(result.kind).toBe(30402)
    expect(result.signed).toBeUndefined()
    const unsigned = result.unsigned as { kind: number; tags: string[][]; content: string; sig?: string; id?: string }
    expect(unsigned.kind).toBe(30402)
    expect(unsigned.sig).toBeUndefined()
    expect(unsigned.id).toBeUndefined()
    expect(unsigned.tags).toContainEqual(['tp', runtime.identity.tradePubkey, 'v1'])
    const listing = result.listing as { naddr: string; pubkey: string; d: string }
    const itemUrl = `https://bfire.org/l/${listing.pubkey}/${listing.d}`
    expect(unsigned.tags).toContainEqual(['r', itemUrl])
    expect(unsigned.content).toContain(itemUrl)
    expect((result.listing as { tradePubkey: string }).tradePubkey).toBe(runtime.identity.tradePubkey)
    expect(runtime.relays.published).toHaveLength(0)
  })

  it('publishes a live listing that includes the BFire tp trade-key tag', async () => {
    const runtime = testRuntime()
    const result = await handleCreateListing(runtime, {
      title: 'Cast iron skillet',
      priceSats: 20_000,
      dry_run: false,
    })
    expect(result.ok).toBe(true)
    const signed = result.signed as { tags: string[][]; sig: string }
    expect(signed.sig).toHaveLength(128)
    expect(signed.tags).toContainEqual(['tp', runtime.identity.tradePubkey, 'v1'])
    const published = listingFromEvent(runtime.relays.published[0]!)
    expect(published?.tradePubkey).toBe(runtime.identity.tradePubkey)
    expect(signed.tags).toContainEqual(['r', `https://bfire.org/l/${published?.pubkey}/${published?.d}`])
    expect(runtime.relays.published).toHaveLength(1)
  })

  it('plans start_trade without publishing when dry_run stays default', async () => {
    const event = sampleListingEvent()
    const listing = listingFromEvent(event)!
    const runtime = testRuntime([event])
    const result = await handleStartTrade(runtime, { naddr: listing.naddr })
    expect(result.ok).toBe(true)
    expect(result.dry_run).toBe(true)
    expect((result.envelope as { type: string }).type).toBe('trade.offer')
    expect(result.sellerTradePubkey).toBe(listing.tradePubkey)
    expect(runtime.relays.published).toHaveLength(0)
  })

  it('creates a restock listing and allows a second dry-run offer while a trade is open', async () => {
    const runtime = testRuntime()
    const created = await handleCreateListing(runtime, {
      title: 'Restock mugs',
      priceSats: 20_000,
      restock: true,
    })
    expect(created.ok).toBe(true)
    const unsigned = created.unsigned as { tags: string[][] }
    expect(unsigned.tags).toContainEqual(['restock', '1'])
    expect((created.listing as { restock: boolean }).restock).toBe(true)

    const event = sampleListingEvent({ restock: true })
    const listing = listingFromEvent(event)!
    const offerRuntime = testRuntime([event])
    const open: LocalTrade = {
      tradeId: 'trade_open_restock',
      listing,
      role: 'buyer',
      stage: 'locked',
      buyerTradePubkey: '11'.repeat(32),
      sellerTradePubkey: listing.tradePubkey || listing.pubkey,
      buyerArkPk: '22'.repeat(32),
      sellerArkPk: '',
      buyerLud16: 'agent@example.com',
      sellerLud16: '',
      timeoutAt: null,
      offerExpiresAt: 1,
      lockDeadline: null,
      acceptedAt: null,
      partialDelta: 0,
      messages: [],
      lastEnvelopeSeq: 1,
      lastLamport: 1,
      termsHash: 'aa'.repeat(32),
      createdAt: 1,
      updatedAt: 1,
    }
    upsertTrade(open, offerRuntime.env)
    const second = await handleStartTrade(offerRuntime, { naddr: listing.naddr })
    expect(second.ok).toBe(true)
    expect((second.envelope as { tradeId: string }).tradeId).not.toBe(open.tradeId)

    const plainEvent = sampleListingEvent()
    const plain = listingFromEvent(plainEvent)!
    const plainRuntime = testRuntime([plainEvent])
    upsertTrade({ ...open, listing: plain, tradeId: 'trade_open_plain' }, plainRuntime.env)
    const blocked = await handleStartTrade(plainRuntime, { naddr: plain.naddr })
    expect(blocked.ok).toBe(false)
    expect(String(blocked.error)).toMatch(/open trade already exists/)
  })

  it('forwards shippingZone only on delivery offers', async () => {
    const event = sampleListingEvent({ fulfillment: 'shipping' })
    const listing = listingFromEvent(event)!
    const runtime = testRuntime([event])
    const delivery = await handleStartTrade(runtime, {
      naddr: listing.naddr,
      method: 'delivery',
      shippingZone: '  90210, CA, US  ',
    })
    expect(delivery.ok).toBe(true)
    expect((delivery.envelope as { body: { shippingZone?: string } }).body.shippingZone).toBe('90210, CA, US')
    const meetup = await handleStartTrade(runtime, {
      naddr: listing.naddr,
      method: 'meetup',
      shippingZone: '90210, CA, US',
    })
    expect((meetup.envelope as { body: { shippingZone?: string } }).body.shippingZone).toBeUndefined()
  })

  it('refuses live offers, messages, escrow funding, and settlement', async () => {
    const event = sampleListingEvent()
    const listing = listingFromEvent(event)!
    const runtime = testRuntime([event])
    const offer = await handleStartTrade(runtime, { naddr: listing.naddr, dry_run: false })
    expect(offer.ok).toBe(false)
    expect(offer.error).toBe(LIVE_TRADING_DISABLED)
    const message = await handleSendMessage(runtime, { tradeId: 'trade_missing', text: 'hello', dry_run: false })
    expect(message.ok).toBe(false)
    expect(message.error).toBe(LIVE_TRADING_DISABLED)
    const escrow = await handlePlanEscrow(runtime, { naddr: listing.naddr, dry_run: false, confirmSpend: true })
    expect(escrow.ok).toBe(false)
    expect(escrow.error).toBe(LIVE_TRADING_DISABLED)
    const settlement = await handlePlanSettlement(runtime, {
      naddr: listing.naddr,
      action: 'release',
      dry_run: false,
      confirmSpend: true,
    })
    expect(settlement.ok).toBe(false)
    expect(settlement.error).toBe(LIVE_TRADING_DISABLED)
    expect(runtime.relays.published).toHaveLength(0)
  })

  it('computes escrow deposit math from payoff.ts and solver limits', async () => {
    const event = sampleListingEvent({ priceSats: 20_000 })
    const listing = listingFromEvent(event)!
    const runtime = testRuntime([event])
    const payoff = computePayoff(20_000, 1)
    const result = await handlePlanEscrow(runtime, { naddr: listing.naddr, role: 'buyer' })
    expect(result.ok).toBe(true)
    expect(result.itemSats).toBe(20_000)
    expect(result.buyerBondSats).toBe(payoff.buyerBond)
    expect(result.sellerBondSats).toBe(payoff.sellerBond)
    expect(result.totalToLock).toBe(payoff.totalLocked)
    expect(result.buyerLockSats).toBe(40_000)
    expect(result.forfeitBeneficiary).toBe('bfire@ambosspay.com')
    expect(result.solverLimits).toMatchObject({ minSats: 335, maxSats: 400_000, feeBps: 35 })
  })

  it('computes partial refund splits and enforces max_auto_discount_pct', async () => {
    const event = sampleListingEvent({ priceSats: 20_000 })
    const listing = listingFromEvent(event)!
    const runtime = testRuntime([event])
    const allowed = await handlePlanSettlement(runtime, {
      naddr: listing.naddr,
      action: 'discount',
      discount_pct: 10,
    })
    expect(allowed.ok).toBe(true)
    expect(allowed.delta).toBe(2_000)
    const payoff = computePayoff(20_000, 1, 2_000)
    expect(allowed.split).toEqual({ buyerSats: payoff.partial!.buyer, sellerSats: payoff.partial!.seller })
    const blocked = await handlePlanSettlement(runtime, {
      naddr: listing.naddr,
      action: 'discount',
      discount_pct: 25,
    })
    expect(blocked.ok).toBe(true)
    expect(blocked.settleable).toBe(false)
    const cancel = await handlePlanSettlement(runtime, { naddr: listing.naddr, action: 'cancel' })
    expect(cancel.split).toEqual({ buyerSats: payoff.buyerLock, sellerSats: payoff.sellerBond })
  })
})
