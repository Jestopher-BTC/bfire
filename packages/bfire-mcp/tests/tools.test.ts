import { describe, expect, it } from 'vitest'
import { listingFromEvent } from '../../../src/protocol/listing'
import { computePayoff } from '../../../src/protocol/payoff'
import { MIN_OFFER_SATS } from '../../../src/protocol/offerTerms'
import {
  handleCreateListing,
  handleGetPolicy,
  handlePlanEscrow,
  handlePlanSettlement,
  handleSearchListings,
  handleStartTrade,
} from '../src/handlers'
import { createListingSchema } from '../src/schemas'
import { z } from 'zod'
import { sampleListingEvent, testRuntime } from './helpers'

describe('tool schemas and handlers', () => {
  it('rejects create_listing input that fails the zod schema', () => {
    const schema = z.object(createListingSchema)
    expect(schema.safeParse({ title: 'Skillet' }).success).toBe(false)
    expect(schema.safeParse({ title: 'Skillet', priceSats: 20_000 }).success).toBe(true)
  })

  it('exposes policy defaults including the maintainer forfeit address', async () => {
    const runtime = testRuntime()
    const result = await handleGetPolicy(runtime)
    expect(result.ok).toBe(true)
    expect(result.policy).toMatchObject({
      max_trade_sats: 100_000,
      default_forfeit_address: 'bfire@ambosspay.com',
      payout_lightning_address: 'agent@example.com',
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

  it('creates a listing in dry-run with a signed kind 30402 preview', async () => {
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
    expect((result.signed as { kind: number; sig: string }).kind).toBe(30402)
    expect((result.signed as { sig: string }).sig).toHaveLength(128)
    expect(runtime.relays.published).toHaveLength(0)
  })

  it('plans start_trade without publishing when dry_run stays default', async () => {
    const event = sampleListingEvent()
    const listing = listingFromEvent(event)!
    const runtime = testRuntime([event])
    const result = await handleStartTrade(runtime, { naddr: listing.naddr })
    expect(result.ok).toBe(true)
    expect(result.dry_run).toBe(true)
    expect((result.envelope as { type: string }).type).toBe('trade.offer')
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
