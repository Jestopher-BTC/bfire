/** Review fixes for package 5 listings, using the desks in tests/v03/desks.ts. */
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { beforeAll, describe, expect, it } from 'vitest'
import { OFFER_SLACK_SEC, offerDeadlineError, v03WindowSec } from '../../src/ark/bondEscrow1/coinLifetime'
import { EXPIRY_MARGIN_SEC } from '../../src/ark/bondEscrow1/terms'
import { deskListingKey, unsignedListingForPublish } from '../../src/lib/v03ListingPublish'
import type { ListingDraft } from '../../src/protocol/listing'
import { CHAT_EXT, DELIVERY_EXT } from '../../src/protocol/v03/ext'
import { DELIVERY_DETAILS_TYPE } from '../../src/protocol/v03/delivery'
import { readV03Listing } from '../../src/protocol/v03/listing'
import { Table } from './desks'
import { COIN_EXPIRY, makeWorld, type World } from './world'

const SEVEN_DAY_LIFE = 7 * 24 * 60 * 60
const SELLER_SEED = 'a2'.repeat(32)
/** `Table` delivers wraps for the listing ids `bitaxe` and `other`. */
const D = 'bitaxe'

let w: World
beforeAll(async () => { w = await makeWorld() })

/** The same writer the Sell page calls, with the fields Sell puts on a goods listing. */
function sellPageListing(tradePubkey: string, coinLifetimeSec = SEVEN_DAY_LIFE) {
  const draft = {
    d: D,
    title: 'Camera',
    summary: 'A camera',
    description: 'A camera',
    priceSats: 100_000,
    geohash: '9q8yy',
    location: 'SF',
    bondRatio: 0.5,
    timeoutSec: 14 * 24 * 60 * 60,
    forfeit: 'opensats@npub.cash',
    expirationHours: 24 * 14,
    image: '/x.svg',
    category: 'goods',
    fulfillment: 'ship',
    tradePubkey,
  } as ListingDraft
  const secret = generateSecretKey()
  const unsigned = unsignedListingForPublish(draft, getPublicKey(secret), {
    v03: true,
    relays: ['wss://a.example'],
    network: 'mutinynet',
    arkSecretHex: SELLER_SEED,
    coinLifetimeSec,
  })
  return finalizeEvent(unsigned, secret)
}

function withExtensions(t: Table) {
  const extensions = new Set([CHAT_EXT, DELIVERY_EXT])
  t.buyer.extra = { extensions }
  t.seller.extra = { extensions }
  t.buyer.restart()
  t.seller.restart()
}

describe('package 5 review fixes', () => {
  it('U1: the seller desk accepts a listing that the Sell page made', async () => {
    const t = new Table(w)
    const v02Key = getPublicKey(generateSecretKey())
    const event = sellPageListing(v02Key)
    expect(readV03Listing(event, t.now)).not.toBeNull()
    expect(event.tags.find((tag) => tag[0] === 'bf')?.[2]).toBe(t.seller.desk.listingKey(D))
    expect(event.tags.find((tag) => tag[0] === 'bf')?.[2]).toBe(deskListingKey(SELLER_SEED, D))
    expect(event.tags.find((tag) => tag[0] === 'tp')?.[1]).toBe(v02Key)
    expect(event.tags.find((tag) => tag[0] === 'bf')?.[2]).not.toBe(v02Key)
    await expect(t.seller.desk.addListing(event)).resolves.toBeUndefined()
  })

  it('U1: the desk refuses a listing whose bf key is the v0.2 trade key', async () => {
    const t = new Table(w)
    const v02Key = getPublicKey(generateSecretKey())
    const good = sellPageListing(v02Key)
    const wrong = finalizeEvent({
      kind: good.kind,
      created_at: good.created_at,
      content: good.content,
      tags: good.tags.map((tag) => (tag[0] === 'bf' ? ['bf', '0.3', v02Key] : [...tag])),
    }, generateSecretKey())
    await expect(t.seller.desk.addListing(wrong)).rejects.toThrow(/v0.3 key/)
  })

  it('U2: a goods listing asks for chat and delivery, and an offer can carry both', async () => {
    const t = new Table(w)
    withExtensions(t)
    const event = sellPageListing(getPublicKey(generateSecretKey()))
    const listing = readV03Listing(event, t.now)!
    expect(listing.requiredExt.slice().sort()).toEqual([CHAT_EXT, DELIVERY_EXT].sort())
    await t.seller.desk.addListing(event)
    const window = Number(listing.contracts[0]!.params.window)
    const deadline = t.now + window
    expect(offerDeadlineError(deadline, COIN_EXPIRY)).toBeNull()
    const id = await t.buyer.desk.offer(event, {
      price: 100_000,
      contract: 'bond-escrow-arkade/1',
      params: { ...w.params, buyerDeposit: 50_000, sellerDeposit: 50_000, deadline },
      ext: { [CHAT_EXT]: {}, [DELIVERY_EXT]: { method: 'ship' } },
      expires: t.now + 86_400,
      relays: ['wss://buyer.example.com'],
    })
    expect(id).toBeTruthy()
  })

  it('tells the buyer when a 14-day deadline is longer than 7-day coins', () => {
    const tNow = 1_799_000_000
    const deadline = tNow + 14 * 24 * 60 * 60
    const coinsLiveUntil = tNow + SEVEN_DAY_LIFE
    expect(v03WindowSec(SEVEN_DAY_LIFE)).toBe(SEVEN_DAY_LIFE - EXPIRY_MARGIN_SEC - OFFER_SLACK_SEC)
    expect(offerDeadlineError(deadline, coinsLiveUntil)).toMatch(/Latest possible deadline:/)
    expect(offerDeadlineError(deadline, coinsLiveUntil)).toMatch(/we keep 2 days to get your money out safely/)
  })

  it('runs the Sell listing through offer, accept, lock, a delivery address and release', async () => {
    const t = new Table(w)
    withExtensions(t)
    const event = sellPageListing(getPublicKey(generateSecretKey()))
    const listing = readV03Listing(event, t.now)!
    expect(listing.tradeKey).toBe(t.seller.desk.listingKey(D))
    await t.seller.desk.addListing(event)
    const window = Number(listing.contracts[0]!.params.window)
    const deadline = t.now + window
    expect(offerDeadlineError(deadline, COIN_EXPIRY)).toBeNull()
    const id = await t.buyer.desk.offer(event, {
      price: 100_000,
      contract: 'bond-escrow-arkade/1',
      params: { ...w.params, buyerDeposit: 50_000, sellerDeposit: 50_000, deadline },
      ext: { [CHAT_EXT]: {}, [DELIVERY_EXT]: { method: 'ship' } },
      expires: Math.min(t.now + 86_400, listing.expiration),
      relays: ['wss://buyer.example.com'],
    })
    await t.run(async () => (await t.seller.state()) === 'offered')
    await t.seller.desk.accept(id)
    await t.run(t.both('locked'))
    await t.buyer.desk.send(id, DELIVERY_DETAILS_TYPE, {
      method: 'ship',
      details: '12 Market Street, San Francisco',
    })
    await t.run(async () => (await t.seller.view()).record.received.some((message) => message.type === DELIVERY_DETAILS_TYPE))
    const delivered = (await t.seller.view()).record.received.find((message) => message.type === DELIVERY_DETAILS_TYPE)
    expect(delivered?.body.details).toBe('12 Market Street, San Francisco')
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
    expect(t.balances()).toEqual([60_000, 200_000])
  }, 60_000)

  it('renews a nearly expired coin before lock, and refuses when it cannot renew', async () => {
    const open = async (renewWorks: boolean) => {
      const t = new Table(w)
      withExtensions(t)
      const event = sellPageListing(getPublicKey(generateSecretKey()))
      const listing = readV03Listing(event, t.now)!
      await t.seller.desk.addListing(event)
      const deadline = t.now + Number(listing.contracts[0]!.params.window)
      const id = await t.buyer.desk.offer(event, {
        price: 100_000,
        contract: 'bond-escrow-arkade/1',
        params: { ...w.params, buyerDeposit: 50_000, sellerDeposit: 50_000, deadline },
        ext: { [CHAT_EXT]: {}, [DELIVERY_EXT]: { method: 'ship' } },
        expires: Math.min(t.now + 86_400, listing.expiration),
        relays: ['wss://buyer.example.com'],
      })
      await t.run(async () => (await t.seller.state()) === 'offered')
      t.expireCoinsAt(t.now + 3_600)
      t.operator.renewWorks = renewWorks
      return { t, id, deadline }
    }

    const renewed = await open(true)
    expect(offerDeadlineError(renewed.deadline, renewed.t.now + 3_600)).toMatch(/Latest possible deadline/)
    await renewed.t.seller.desk.accept(renewed.id)
    await renewed.t.run(renewed.t.both('locked'))
    expect(await renewed.t.buyer.state()).toBe('locked')

    const refused = await open(false)
    await expect(refused.t.seller.desk.accept(refused.id)).rejects.toThrow(/Latest possible deadline/)
    expect(await refused.t.seller.state()).toBe('offered')
    expect([...refused.t.operator.ledger.spends.keys()]).toEqual([])
  }, 60_000)
})
