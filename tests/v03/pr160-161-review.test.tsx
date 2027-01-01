/**
 * @vitest-environment jsdom
 */
/** Proof tests for the review of #160 and #161, with both merged. */
import { act, cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { unsignedListingForPublish } from '../../src/lib/v03ListingPublish'
import { offerExt } from '../../src/components/v03/offerTerms'
import { V03Runtime, useV03, bindV03RuntimeForTests, type V03RuntimeValue } from '../../src/components/v03/runtime'
import { V03TradeScreen } from '../../src/components/v03/TradeScreen'
import { setV03TradesEnabled } from '../../src/lib/v03Trades'
import { CHAT_EXT, DELIVERY_EXT } from '../../src/protocol/v03/ext'
import { DELIVERY_DETAILS_TYPE } from '../../src/protocol/v03/delivery'
import { readV03Listing } from '../../src/protocol/v03/listing'
import { BOND_ESCROW_1 } from '../../src/ark/bondEscrow1/terms'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import type { TradeSummary } from '../../src/state/v03/desk'
import type { ListingDraft } from '../../src/protocol/listing'
import { Table } from './desks'
import { makeWorld, type World } from './world'

const SELLER_SEED = 'a2'.repeat(32)
const SEVEN_DAY_LIFE = 7 * 24 * 60 * 60
const app = vi.hoisted(() => ({ value: {} as Record<string, unknown>, desk: null as unknown }))
vi.mock('../../src/state/AppState', () => ({ useAppState: () => app.value }))
vi.mock('../../src/state/v03/browser', () => ({ browserDesk: () => app.desk, runDesk: () => () => {} }))
vi.mock('../../src/state/v03/backup', () => ({ exportBackup: async () => '{}', openBackup: async () => ({ trades: [], listings: [] }) }))
vi.mock('../../src/state/v03/store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/state/v03/store')>()
  return {
    ...actual,
    BrowserStore: class {
      constructor() {}
    },
  }
})
let w: World
beforeAll(async () => { w = await makeWorld() })

beforeEach(() => {
  localStorage.clear()
  if (!navigator.locks) {
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: { request: async (_name: string, task: () => Promise<unknown>) => task() },
    })
  }
})

afterEach(() => {
  cleanup()
  setV03TradesEnabled(false)
  localStorage.clear()
})

const draft = (tradePubkey: string) => ({
  d: 'bitaxe', title: 'Camera', summary: '', description: 'A camera', priceSats: 42_000, geohash: '9q8yy', location: 'SF', bondRatio: 1,
  timeoutSec: 86_400, forfeit: 'opensats@npub.cash', expirationHours: 24 * 14, image: '/x.svg', category: 'goods', fulfillment: 'ship', tradePubkey,
}) as unknown as ListingDraft

function sellPageListing(tradePubkey: string) {
  const secret = generateSecretKey()
  return finalizeEvent(unsignedListingForPublish(draft(tradePubkey), getPublicKey(secret), {
    v03: true,
    relays: ['wss://a.example'],
    network: 'mutinynet',
    arkSecretHex: SELLER_SEED,
    coinLifetimeSec: SEVEN_DAY_LIFE,
  }), secret)
}

function withExtensions(t: Table) {
  const extensions = new Set([CHAT_EXT, DELIVERY_EXT])
  t.buyer.extra = { extensions }
  t.seller.extra = { extensions }
  t.buyer.restart()
  t.seller.restart()
}

describe('review of #160 and #161', () => {
  it('U1: the seller desk accepts a listing that the Sell page made', async () => {
    const t = new Table(w)
    // Sell.tsx gives the v0.2 trade key of the session. The v0.3 key comes from the wallet seed.
    const v02Key = getPublicKey(generateSecretKey())
    const event = sellPageListing(v02Key)
    expect(readV03Listing(event, Math.floor(Date.now() / 1000))).not.toBeNull()
    expect(event.tags.find((tag) => tag[0] === 'bf')?.[2]).toBe(t.seller.desk.listingKey('bitaxe'))
    expect(event.tags.find((tag) => tag[0] === 'bf')?.[2]).not.toBe(v02Key)
    await expect(t.seller.desk.addListing(event)).resolves.toBeUndefined()
  })

  it('U2: an offer on such a listing can carry an address and chat', () => {
    const key = getPublicKey(generateSecretKey())
    const event = sellPageListing(key)
    const listing = readV03Listing(event, Math.floor(Date.now() / 1000))!
    const ext = offerExt({ event, required: listing.requiredExt, buyerIdentity: key, sellerIdentity: event.pubkey })
    expect(Object.keys(ext).sort()).toEqual([CHAT_EXT, DELIVERY_EXT].sort())
  })

  it('U3: the screen of a locked trade is stable, and a backup ends the backup prompt', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const summary = await t.buyer.view() as TradeSummary
    let published = 0
    app.desk = {
      list: async () => [summary], get: async () => summary, reserved: async () => new Set(), restoring: async () => false,
      onChange: () => () => {}, listingKey: () => '', addListing: async () => {}, open: async () => {},
    }
    app.value = {
      session: { pubkey: '11'.repeat(32), arkSecretHex: '22'.repeat(32), vaultUnlocked: true }, arkWallet: { network: 'mutinynet' }, sandbox: false, customRelays: ['wss://a.example'], listings: [], trades: [],
    }
    setV03TradesEnabled(true)
    let runtime!: V03RuntimeValue
    const Probe = () => { runtime = useV03(); published++; return null }
    const errors: unknown[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args[0]) })
    let crashed: unknown = null
    try {
      await act(async () => {
        render(<BtcPriceProvider><MemoryRouter initialEntries={[`/v03/${id}`]}><V03Runtime /><Probe /><Routes><Route path="/v03/:id" element={<V03TradeScreen />} /></Routes></MemoryRouter></BtcPriceProvider>)
        await new Promise((resolve) => setTimeout(resolve, 300))
      })
    } catch (error) { crashed = error }
    spy.mockRestore()
    expect(crashed).toBeNull()
    expect(published).toBeLessThan(20)
    expect(errors.some((item) => String(item).includes('Maximum update depth'))).toBe(false)
    expect(screen.getByText(/Save a copy of this trade/)).toBeTruthy()
    await act(async () => { await runtime.saveBackup(); await new Promise((resolve) => setTimeout(resolve, 100)) })
    expect(screen.queryByText(/Save a copy of this trade/)).toBeNull()
  }, 60_000)

  it('runs the Sell listing through offer, accept, lock, a delivery address, the locked screen and release', async () => {
    const t = new Table(w)
    withExtensions(t)
    const event = sellPageListing(getPublicKey(generateSecretKey()))
    const listing = readV03Listing(event, t.now)!
    expect(listing.tradeKey).toBe(t.seller.desk.listingKey('bitaxe'))
    await t.seller.desk.addListing(event)
    const window = Number(listing.contracts[0]!.params.window)
    const deadline = t.now + window
    const id = await t.buyer.desk.offer(event, {
      price: 42_000,
      contract: BOND_ESCROW_1,
      params: { ...w.params, buyerDeposit: 42_000, sellerDeposit: 42_000, deadline },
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
    const summary = (await t.buyer.desk.get(id))!
    expect(summary.trade.state).toBe('locked')
    bindV03RuntimeForTests({
      desk: t.buyer.desk,
      trades: [summary],
      fault: '',
      restoring: false,
      backupNeeded: false,
      user: '11'.repeat(32),
      seedHex: '22'.repeat(32),
      relays: ['wss://buyer.example.com'],
      refresh: async () => {},
      markBackupNeeded: () => {},
      clearBackupNeeded: () => {},
      saveBackup: async () => '{}',
      restoreBackup: async () => {},
      restoreFromSeed: async () => {},
      finishRestore: async () => {},
    })
    render(
      <BtcPriceProvider>
        <MemoryRouter initialEntries={[`/v03/${id}`]}>
          <Routes>
            <Route path="/v03/:id" element={<V03TradeScreen />} />
          </Routes>
        </MemoryRouter>
      </BtcPriceProvider>,
    )
    expect(await screen.findByText('The money is locked. Waiting for the seller to send it')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /pay the seller/ })).toBeNull()
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
    expect(await t.buyer.state()).toBe('settled')
  }, 60_000)
})
