import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { describe, expect, it } from 'vitest'
import { ArkAddress } from '@arkade-os/sdk'
import { OPERATOR_PINS } from '../../../src/ark/bondEscrow1/pins'
import { hexToBytes } from '../../../src/lib/bytes'
import { parseOfferBody } from '../../../src/protocol/v03/agreement'
import type { JsonObject } from '../../../src/protocol/v03/canonical'
import { v03ListingTags } from '../../../src/protocol/v03/listing'
import { TRADE_MESSAGE_KIND } from '../../../src/protocol/v03/types'
import { LIVE_TRADING_DISABLED } from '../src/live'
import { handleStartTrade } from '../src/handlers'
import { handleV03StartTrade, handleV03ValidateOffer, V03_PROFILES } from '../src/v03Offers'
import { sampleListingEvent, testRuntime } from './helpers'

const NOW = 1_799_000_000
const PIN = OPERATOR_PINS.mutinynet[0]!
const here = dirname(fileURLToPath(import.meta.url))

function payoutFor(): { payout: string; contractKey: string } {
  const contractKey = getPublicKey(generateSecretKey())
  const operator = ArkAddress.decode(PIN.fallback).serverPubKey
  return {
    contractKey,
    payout: new ArkAddress(operator, hexToBytes(contractKey), 'tark').encode(),
  }
}

function v03Listing(overrides: {
  expiration?: number
  status?: string
  price?: string[]
  contracts?: { id: string; params: JsonObject }[]
  requiredExt?: string[]
  tradeKey?: string
  drop?: string[]
} = {}) {
  const sellerSecret = generateSecretKey()
  const tradeKey = overrides.tradeKey ?? getPublicKey(generateSecretKey())
  const expiration = overrides.expiration ?? NOW + 10 * 86_400
  const tags = [
    ['d', 'bitaxe-601'],
    ['title', 'Bitaxe Gamma 601'],
    overrides.price ?? ['price', '20000', 'sat'],
    ['status', overrides.status ?? 'active'],
    ['expiration', String(expiration)],
    ['t', 'bfire'],
    ...v03ListingTags({
      tradeKey,
      relays: ['wss://relay.example.com'],
      contracts: overrides.contracts ?? [
        {
          id: 'bond-escrow-arkade/1',
          params: {
            network: 'mutinynet',
            operator: PIN.operator,
            buyerDeposit: 10_000,
            sellerDeposit: 20_000,
            window: 14 * 86_400,
            fallback: PIN.fallback,
          },
        },
      ],
      requiredExt: overrides.requiredExt ?? [],
      expiration,
    }),
  ].filter((tag) => !overrides.drop?.includes(tag[0]!))
  const event = finalizeEvent(
    { kind: 30402, created_at: NOW - 10, tags, content: 'Lightly used.' },
    sellerSecret,
  )
  return { event, tradeKey, sellerPubkey: event.pubkey }
}

function runtimeFor(event = v03Listing().event) {
  const runtime = testRuntime([event])
  runtime.clock = () => NOW
  runtime.readOperator = async () => ({
    signerPubkey: `02${PIN.operatorKey}`,
    unilateralExitDelay: 2048n,
    dust: 330n,
    network: 'mutinynet',
  })
  return runtime
}

describe('v0.3 dry-run offers', () => {
  it('builds a valid v0.3 offer rumor and does not publish it', async () => {
    const listing = v03Listing()
    const runtime = runtimeFor(listing.event)
    const { payout } = payoutFor()
    const result = await handleV03StartTrade(runtime, { naddr: listing.event.tags.find((tag) => tag[0] === 'd')![1]!, payout })
    expect(result.ok).toBe(true)
    expect(result.dry_run).toBe(true)
    expect(result.published).toBe(false)
    expect(result.kind).toBe(TRADE_MESSAGE_KIND)
    expect(result.tradeState).toBe('offered')
    expect(runtime.relays.published).toHaveLength(0)
    const offer = result.offer as { price: number; params: { advance: number; fallback: string }; buyer: { contract: { payout: string } } }
    expect(offer.price).toBe(20_000)
    expect(offer.params.advance).toBe(0)
    expect(offer.params.fallback).toBe(PIN.fallback)
    expect(offer.buyer.contract.payout).toBe(payout)
    expect(parseOfferBody(result.offer, V03_PROFILES).ok).toBe(true)
    expect((result.rumor as { kind: number }).kind).toBe(3402)
    expect((result.wrap as { kind: number }).kind).toBe(1059)
    expect(result.consent).toMatchObject({
      buyerLockSats: 30_000,
      sellerLockSats: 20_000,
      lockedTotal: 50_000,
      fallback: PIN.fallback,
    })
    expect(JSON.stringify(result)).not.toMatch(/secret/i)
  })

  it('refuses a live v0.3 offer and never publishes', async () => {
    const listing = v03Listing()
    const runtime = runtimeFor(listing.event)
    const { payout } = payoutFor()
    const result = await handleV03StartTrade(runtime, { naddr: 'bitaxe-601', payout, dry_run: false })
    expect(result.ok).toBe(false)
    expect(result.error).toBe(LIVE_TRADING_DISABLED)
    expect(runtime.relays.published).toHaveLength(0)
  })

  it('refuses a v0.2 listing', async () => {
    const event = sampleListingEvent()
    const runtime = testRuntime([event])
    runtime.clock = () => NOW
    runtime.readOperator = async () => ({
      signerPubkey: `02${PIN.operatorKey}`,
      unilateralExitDelay: 2048n,
      dust: 330n,
      network: 'mutinynet',
    })
    const { payout } = payoutFor()
    const d = event.tags.find((tag) => tag[0] === 'd')![1]!
    const result = await handleV03StartTrade(runtime, { naddr: d, payout })
    expect(result.ok).toBe(false)
    expect(String(result.error)).toMatch(/not an available BFire v0.3 listing/)
    expect(runtime.relays.published).toHaveLength(0)
  })

  it('refuses an expired listing', async () => {
    const listing = v03Listing({ expiration: NOW })
    const runtime = runtimeFor(listing.event)
    const { payout } = payoutFor()
    const result = await handleV03StartTrade(runtime, { naddr: 'bitaxe-601', payout })
    expect(result.ok).toBe(false)
    expect(String(result.error)).toMatch(/not an available BFire v0.3 listing/)
  })

  it('refuses an offer that expires after the listing', async () => {
    const listing = v03Listing({ expiration: NOW + 100 })
    const runtime = runtimeFor(listing.event)
    const { payout } = payoutFor()
    const result = await handleV03StartTrade(runtime, { naddr: 'bitaxe-601', payout, expires: NOW + 200 })
    expect(result.ok).toBe(false)
    expect(result.error).toBe('The offer cannot expire after the listing')
  })

  it('refuses an offer whose expiry is in the past', async () => {
    const listing = v03Listing()
    const runtime = runtimeFor(listing.event)
    const { payout } = payoutFor()
    const result = await handleV03StartTrade(runtime, { naddr: 'bitaxe-601', payout, expires: NOW })
    expect(result.ok).toBe(false)
    expect(result.error).toBe('The offer expiry is in the past')
  })

  it('refuses a deposit below dust', async () => {
    const listing = v03Listing()
    const runtime = runtimeFor(listing.event)
    const { payout } = payoutFor()
    const result = await handleV03StartTrade(runtime, { naddr: 'bitaxe-601', payout, buyerDeposit: 329 })
    expect(result.ok).toBe(false)
    expect(String(result.error)).toMatch(/at least 330 sats/)
  })

  it('refuses an unpinned fallback on the listing', async () => {
    const listing = v03Listing({
      contracts: [
        {
          id: 'bond-escrow-arkade/1',
          params: {
            network: 'mutinynet',
            operator: PIN.operator,
            buyerDeposit: 10_000,
            sellerDeposit: 20_000,
            window: 14 * 86_400,
            fallback: payoutFor().payout,
          },
        },
      ],
    })
    const runtime = runtimeFor(listing.event)
    const { payout } = payoutFor()
    const result = await handleV03StartTrade(runtime, { naddr: 'bitaxe-601', payout })
    expect(result.ok).toBe(false)
    expect(String(result.error)).toMatch(/not one that this contract accepts/)
  })

  it('refuses a payout that is not an Arkade address for this operator', async () => {
    const listing = v03Listing()
    const runtime = runtimeFor(listing.event)
    const result = await handleV03StartTrade(runtime, { naddr: 'bitaxe-601', payout: 'bfire@ambosspay.com' })
    expect(result.ok).toBe(false)
    expect(String(result.error)).toMatch(/payout is not an Arkade address/)
  })

  it('refuses a price above max_trade_sats', async () => {
    const listing = v03Listing({ price: ['price', '200000', 'sat'] })
    const runtime = runtimeFor(listing.event)
    const { payout } = payoutFor()
    const result = await handleV03StartTrade(runtime, { naddr: 'bitaxe-601', payout })
    expect(result.ok).toBe(false)
    expect(String(result.error)).toMatch(/Item price 200000 sats exceeds max_trade_sats/)
  })

  it('refuses a buyer lock above max_trade_sats when the price is under the cap', async () => {
    const listing = v03Listing({ price: ['price', '95000', 'sat'] })
    const runtime = runtimeFor(listing.event)
    const { payout } = payoutFor()
    const result = await handleV03StartTrade(runtime, { naddr: 'bitaxe-601', payout, buyerDeposit: 10_000 })
    expect(result.ok).toBe(false)
    expect(String(result.error)).toMatch(/Lock amount 105000 sats exceeds max_trade_sats/)
  })

  it('refuses a listing that requires delivery terms the caller omitted', async () => {
    const listing = v03Listing({ requiredExt: ['delivery/1'] })
    const runtime = runtimeFor(listing.event)
    const { payout } = payoutFor()
    const result = await handleV03StartTrade(runtime, { naddr: 'bitaxe-601', payout })
    expect(result.ok).toBe(false)
    expect(result.error).toBe('This listing requires terms for delivery/1')
  })

  it('refuses a non-sat listing price unless the caller passes sats', async () => {
    const listing = v03Listing({ price: ['price', '50', 'USD'] })
    const runtime = runtimeFor(listing.event)
    const { payout } = payoutFor()
    const missing = await handleV03StartTrade(runtime, { naddr: 'bitaxe-601', payout })
    expect(missing.ok).toBe(false)
    expect(String(missing.error)).toMatch(/listing price is not a sat amount/)
    const priced = await handleV03StartTrade(runtime, { naddr: 'bitaxe-601', payout, price: 20_000 })
    expect(priced.ok).toBe(true)
  })

  it('refuses when the operator key does not match the pin', async () => {
    const listing = v03Listing()
    const runtime = runtimeFor(listing.event)
    runtime.readOperator = async () => ({
      signerPubkey: `02${'aa'.repeat(32)}`,
      unilateralExitDelay: 2048n,
      dust: 330n,
      network: 'mutinynet',
    })
    const { payout } = payoutFor()
    const result = await handleV03StartTrade(runtime, { naddr: 'bitaxe-601', payout })
    expect(result.ok).toBe(false)
    expect(result.error).toBe('The operator changed its key')
  })

  it('refuses a deadline that leaves less than 24 hours to lock', async () => {
    const listing = v03Listing()
    const runtime = runtimeFor(listing.event)
    const { payout } = payoutFor()
    const result = await handleV03StartTrade(runtime, { naddr: 'bitaxe-601', payout, deadline: NOW + 3600 })
    expect(result.ok).toBe(false)
    expect(result.error).toBe('It is too late to lock this trade safely.')
  })

  it('validates a built offer and refuses a rumor with an unknown field', async () => {
    const listing = v03Listing()
    const runtime = runtimeFor(listing.event)
    const { payout } = payoutFor()
    const built = await handleV03StartTrade(runtime, { naddr: 'bitaxe-601', payout })
    expect(built.ok).toBe(true)
    const valid = await handleV03ValidateOffer(runtime, {
      rumor: built.rumor as never,
      naddr: 'bitaxe-601',
    })
    expect(valid.ok).toBe(true)
    const bad = await handleV03ValidateOffer(runtime, {
      body: { ...(built.offer as object), tip: 1 },
    })
    expect(bad.ok).toBe(false)
    expect(String(bad.error)).toMatch(/Unknown field/)
    const live = await handleV03ValidateOffer(runtime, { body: built.offer as never, dry_run: false })
    expect(live.ok).toBe(false)
    expect(live.error).toBe(LIVE_TRADING_DISABLED)
    expect(runtime.relays.published).toHaveLength(0)
  })

  it('does not import lock builders, signing helpers, or relay publish', () => {
    const source = readFileSync(join(here, '../src/v03Offers.ts'), 'utf8')
    expect(source).not.toMatch(/buildLock|signSellerLock|completeBuyerLock|signFallback|BondService\.connect\([^)]+\)\.live\(\)[\s\S]*submit/)
    expect(source).not.toMatch(/relays\.publish/)
    expect(source).toMatch(/parseOfferBody/)
    expect(source).toMatch(/readV03Listing/)
    expect(source).toMatch(/createTradeRumor/)
    expect(source).toMatch(/readTrade/)
    expect(source).toMatch(/lockedTotal/)
    expect(source).toMatch(/bondParams/)
    expect(source).toMatch(/KeyRing/)
  })
})

describe('v0.2 MCP tools stay the same', () => {
  it('still plans a v0.2 trade.offer and does not switch start_trade to v0.3', async () => {
    const event = sampleListingEvent()
    const runtime = testRuntime([event])
    const d = event.tags.find((tag) => tag[0] === 'd')![1]!
    const result = await handleStartTrade(runtime, { naddr: d })
    expect(result.ok).toBe(true)
    expect(result.dry_run).toBe(true)
    expect((result.envelope as { type: string; bf?: string }).type).toBe('trade.offer')
    expect((result.envelope as { type: string }).type).not.toBe('offer')
    expect(runtime.relays.published).toHaveLength(0)
  })
})
