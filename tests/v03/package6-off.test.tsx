/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../../src/lib/bytes'
import { npubFromPubkey } from '../../src/nostr/keys'
import { buildListingEvent, listingFromEvent } from '../../src/protocol/listing'
import { AppStateProvider } from '../../src/state/AppState'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { ActionFeedbackProvider } from '../../src/state/ActionFeedback'
import { Shell } from '../../src/components/Shell'
import { ItemPage } from '../../src/pages/Item'
import { TradesPage } from '../../src/pages/Trades'
import { markOnboardingComplete } from '../../src/lib/onboarding'
import { setV03OpenTradeCount } from '../../src/lib/v03OpenTrades'
import { setV03TradesEnabled, v03TradesEnabled } from '../../src/lib/v03Trades'
import type { Listing, Session } from '../../src/types'

const fetchListings = vi.fn(async () => [] as NostrEvent[])
const subscribeEvents = vi.fn(() => ({ close: () => {} }))
const browserDesk = vi.fn()
const runDesk = vi.fn(() => () => {})
const ensureArkWallet = vi.fn(async () => ({
  wallet: {},
  refresh: async () => ({ address: 'tark1test', boardingAddress: 'tb1test', balanceSats: 50_000 }),
  dispose: async () => {},
}))

vi.mock('../../src/state/v03/browser', () => ({
  browserDesk: (...args: unknown[]) => browserDesk(...args),
  runDesk: (...args: unknown[]) => runDesk(...args),
}))

vi.mock('../../src/ark/wallet', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ark/wallet')>()
  return {
    ...actual,
    ensureArkWallet: (...args: unknown[]) => ensureArkWallet(...args),
    disposeArkWallet: vi.fn(async () => undefined),
    getActiveArkWallet: () => null,
  }
})

vi.mock('../../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
    fetchListingByShareId: async () => null,
    queryEvents: async () => [],
    onRelayReconnect: () => () => {},
    subscribeEvents: (...args: unknown[]) => subscribeEvents(...args),
  }
})

const sellerSecret = generateSecretKey()
const buyerSecret = generateSecretKey()
const buyerPubkey = getPublicKey(buyerSecret)

function liveListing(): Listing {
  const event = buildListingEvent(
    {
      d: 'off-camera',
      title: 'Off camera',
      summary: 'Off camera',
      description: 'A camera',
      priceSats: 42000,
      geohash: '9q8yy',
      location: 'San Francisco',
      bondRatio: 1,
      timeoutSec: 3600,
      forfeit: 'opensats@npub.cash',
      expirationHours: 24,
      image: '/listings/camera.svg',
      category: 'goods',
    },
    bytesToHex(sellerSecret),
  )
  const listing = listingFromEvent(event, false)
  if (!listing) throw new Error('listing failed')
  return listing
}

function session(): Session {
  return {
    method: 'local',
    pubkey: buyerPubkey,
    npub: npubFromPubkey(buyerPubkey),
    lud16: 'buyer@strike.me',
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
    tradeSecretHex: bytesToHex(buyerSecret),
    tradePubkey: buyerPubkey,
    vaultUnlocked: true,
    vaultLock: 'none',
  }
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
  const current = session()
  localStorage.setItem('bfire:session', JSON.stringify(current))
  markOnboardingComplete(current.pubkey)
  setV03TradesEnabled(false)
  subscribeEvents.mockClear()
  browserDesk.mockClear()
  runDesk.mockClear()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('package 6 switch off', () => {
  it('keeps the live item and trades screens the same', async () => {
    const listing = liveListing()
    localStorage.setItem('bfire:listings', JSON.stringify([listing]))
    render(
      <AppStateProvider>
        <ActionFeedbackProvider>
          <BtcPriceProvider>
            <MemoryRouter initialEntries={[`/item/${listing.id}`]}>
              <Routes>
                <Route element={<Shell />}>
                  <Route path="/item/:id" element={<ItemPage />} />
                  <Route path="/trades" element={<TradesPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </BtcPriceProvider>
        </ActionFeedbackProvider>
      </AppStateProvider>,
    )
    expect(await screen.findByRole('heading', { name: 'Off camera' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Make an offer' })).toBeTruthy()
    expect(screen.queryByText('Review the terms')).toBeNull()
    expect(document.querySelector('[data-v03-offer]')).toBeNull()
    expect(document.querySelector('[data-v03-one-device]')).toBeNull()
    expect(v03TradesEnabled()).toBe(false)
  })

  it('does not open the v0.3 database or subscribe the desk while the switch is off', async () => {
    const opened: string[] = []
    const original = globalThis.indexedDB?.open?.bind(globalThis.indexedDB)
    if (globalThis.indexedDB) {
      vi.spyOn(globalThis.indexedDB, 'open').mockImplementation((name: string, version?: number) => {
        opened.push(name)
        return original!(name, version)
      })
    }
    render(
      <AppStateProvider>
        <ActionFeedbackProvider>
          <BtcPriceProvider>
            <MemoryRouter initialEntries={['/trades']}>
              <Routes>
                <Route element={<Shell />}>
                  <Route path="/trades" element={<TradesPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </BtcPriceProvider>
        </ActionFeedbackProvider>
      </AppStateProvider>,
    )
    expect(await screen.findByRole('heading', { name: 'Trades' })).toBeTruthy()
    // The desk starts in an effect after the trades page is on screen.
    await act(async () => {})
    expect(screen.queryByText('v0.3 trades')).toBeNull()
    expect(opened.filter((name) => name.startsWith('bfire-v03-'))).toEqual([])
    expect(browserDesk).not.toHaveBeenCalled()
    expect(runDesk).not.toHaveBeenCalled()
    expect(document.querySelector('[data-v03-one-device]')).toBeNull()
  })

  it('starts the desk for an open trade even when the switch is off', async () => {
    const current = JSON.parse(localStorage.getItem('bfire:session') ?? '{}') as { pubkey: string }
    setV03OpenTradeCount(current.pubkey, 1)
    browserDesk.mockReturnValue({
      onChange: () => () => {},
      list: async () => [],
      reserved: async () => new Set(),
      restoring: async () => false,
      listingKey: () => '',
      addListing: async () => {},
      feeWallet: async () => null,
    })
    render(
      <AppStateProvider>
        <ActionFeedbackProvider>
          <BtcPriceProvider>
            <MemoryRouter initialEntries={['/trades']}>
              <Routes>
                <Route element={<Shell />}>
                  <Route path="/trades" element={<TradesPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </BtcPriceProvider>
        </ActionFeedbackProvider>
      </AppStateProvider>,
    )
    expect(await screen.findByRole('heading', { name: 'Trades' })).toBeTruthy()
    await vi.waitFor(() => expect(browserDesk).toHaveBeenCalled())
    await vi.waitFor(() => expect(runDesk).toHaveBeenCalled())
    expect(v03TradesEnabled()).toBe(false)
  })
})
