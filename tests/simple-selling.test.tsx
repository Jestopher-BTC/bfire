/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Event as NostrEvent } from 'nostr-tools'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Shell } from '../src/components/Shell'
import { markOnboardingComplete } from '../src/lib/onboarding'
import { createLocalSession } from '../src/nostr/auth'
import { ArrivalPage } from '../src/pages/Arrival'
import { BtcOfferPage } from '../src/pages/BtcOffer'
import { SellPage } from '../src/pages/Sell'
import { WelcomePage } from '../src/pages/Welcome'
import { listingFromEvent } from '../src/protocol/listing'
import { decodeGeohash } from '../src/lib/geohash'
import { resetBtcPriceCacheForTests } from '../src/lib/btcPrice'
import { AppStateProvider } from '../src/state/AppState'
import { BtcPriceProvider } from '../src/state/BtcPrice'

const relay = vi.hoisted(() => ({ up: true, events: [] as NostrEvent[] }))
vi.mock('../src/nostr/relays', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nostr/relays')>()),
  fetchListings: async () => [],
  fetchListingByShareId: async () => null,
  queryEvents: async () => [],
  onRelayReconnect: () => () => {},
  publishEvent: async (event: NostrEvent) => {
    if (relay.up) relay.events.push(event)
    return relay.up ? { ok: ['wss://a'], failed: [], reasons: {} } : { ok: [], failed: ['wss://a'], reasons: {} }
  },
}))
vi.mock('../src/nostr/identity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nostr/identity')>()),
  fetchBfireIdentity: async () => null,
  publishBfireIdentity: async () => ({ ok: ['wss://a'], failed: [], reasons: {} }),
}))
vi.mock('../src/lib/placeSearch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/placeSearch')>()
  const offline = (query: string, options?: object) => actual.searchPlacesDetailed(query, { ...options, allowNetwork: false })
  return { ...actual, searchPlacesDetailed: offline, searchPlaces: async (query: string) => (await offline(query)).hits }
})

const store = (key: string, value: unknown) => localStorage.setItem(`bfire:${key}`, JSON.stringify(value))
const listings = () => relay.events.filter((event) => event.kind === 30402).map((event) => listingFromEvent(event)!)

async function signIn() {
  const session = { ...(await createLocalSession('')), tradeSecretHex: '11'.repeat(32), tradePubkey: '22'.repeat(32), vaultUnlocked: true, vaultLock: 'none' }
  store('session', session)
  markOnboardingComplete(session.pubkey)
}

function openApp(path: string) {
  return render(
    <AppStateProvider>
      <BtcPriceProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<Shell />}>
              <Route path="/" element={<ArrivalPage />} />
              <Route path="/listings" element={<p>Market page</p>} />
              <Route path="/welcome" element={<WelcomePage />} />
              <Route path="/sell" element={<SellPage />} />
              <Route path="/btc/new" element={<BtcOfferPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </BtcPriceProvider>
    </AppStateProvider>,
  )
}

const sellButton = () => screen.getByRole('button', { name: 'Put it up for sale' })
async function fillLamp(user: ReturnType<typeof userEvent.setup>, town: string) {
  await user.type(await screen.findByLabelText('What is it?'), 'Old floor lamp')
  await user.type(screen.getByLabelText('Price in dollars'), '45')
  if (town) await user.type(screen.getByRole('combobox', { name: 'Your town or ZIP code' }), town)
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  resetBtcPriceCacheForTests()
  relay.up = true
  relay.events = []
  store('schemaVersion', '0.2')
  store('btcUsd', { usdPerBtc: 100_000, fetchedAt: Date.now(), source: 'test' })
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('offline')
    }),
  )
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  resetBtcPriceCacheForTests()
  vi.unstubAllGlobals()
})

describe('first visit to an item for sale', () => {
  it('goes from the home page to the sell form with one tap to make the account', async () => {
    const user = userEvent.setup()
    openApp('/')
    await user.click(await screen.findByRole('link', { name: 'Sell something' }))
    await user.click(await screen.findByRole('button', { name: 'Create account' }))
    expect(await screen.findByRole('heading', { name: 'Sell something' })).toBeTruthy()
    expect(localStorage.getItem('bfire:sandbox')).toBe('false')
  })

  it('needs no payout address, and shows the deposit and the deadline before the item goes up', async () => {
    await signIn()
    const user = userEvent.setup()
    openApp('/sell')
    await fillLamp(user, '')
    const next = document.querySelector('[data-sell-next]')!
    expect(next.textContent).toMatch(/deposit in Bitcoin.*Yours is \$45/)
    expect(next.textContent).toMatch(/14 days.*both people lose their deposits/)
    expect(screen.queryByText(/Lightning Address/)).toBeNull()
  })

  it('puts the map pin on the town the seller typed', async () => {
    await signIn()
    const user = userEvent.setup()
    openApp('/sell')
    await fillLamp(user, 'chicago')
    await user.click(screen.getByLabelText('What is it?'))
    await user.click(sellButton())
    expect(await screen.findByText(/We found Chicago/)).toBeTruthy()
    expect(listings()).toHaveLength(0)
    await user.click(sellButton())
    expect(await screen.findByRole('heading', { name: 'Your item is for sale' })).toBeTruthy()
    const [listing] = listings()
    expect(listing).toMatchObject({ title: 'Old floor lamp', priceSats: 45_000, bondRatio: 1 })
    const pin = decodeGeohash(listing!.geohash)!
    expect(Math.abs(pin.lat - 41.88)).toBeLessThan(0.3)
    expect(Math.abs(pin.lon + 87.63)).toBeLessThan(0.3)
  })

  it.each([
    ['', 'Enter your town or ZIP code.'],
    ['zzqqxx', /could not find that town/],
  ])('does not guess a town when the seller types %j', async (town, message) => {
    await signIn()
    const user = userEvent.setup()
    openApp('/sell')
    await fillLamp(user, town)
    await user.click(sellButton())
    expect((await screen.findByText(message)).className).toContain('inline-confirm-error')
    expect(listings()).toHaveLength(0)
  })

  it('takes a seller out of Practice when a real item goes up, so offers can reach them', async () => {
    await signIn()
    store('sandbox', true)
    const user = userEvent.setup()
    openApp('/sell')
    await fillLamp(user, 'chicago')
    await user.click(sellButton())
    await screen.findByText(/We found Chicago/)
    await user.click(sellButton())
    await screen.findByRole('heading', { name: 'Your item is for sale' })
    expect(localStorage.getItem('bfire:sandbox')).toBe('false')
  })

  it('says so when the item did not go up, and tries again with the same item', async () => {
    await signIn()
    relay.up = false
    const user = userEvent.setup()
    openApp('/sell')
    await fillLamp(user, 'chicago')
    await user.click(sellButton())
    await screen.findByText(/We found Chicago/)
    await user.click(sellButton())
    expect(await screen.findByRole('heading', { name: 'Not listed yet' })).toBeTruthy()
    relay.up = true
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Your item is for sale' })).toBeTruthy()
    expect(listings()).toHaveLength(1)
  })

  it('asks for the recovery key once, and stops after the seller saves it', async () => {
    await signIn()
    const user = userEvent.setup()
    openApp('/sell')
    await fillLamp(user, 'chicago')
    await user.click(sellButton())
    await screen.findByText(/We found Chicago/)
    await user.click(sellButton())
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-save-account]')
      if (!found) throw new Error('no card')
      return found
    })
    expect(within(card).queryByRole('button', { name: 'I saved it' })).toBeNull()
    await user.click(within(card).getByRole('button', { name: 'Save to my passwords' }))
    expect(await navigator.clipboard.readText()).toMatch(/^nsec1/)
    await user.click(await within(card).findByRole('button', { name: 'I saved it' }))
    expect(document.querySelector('[data-save-account]')).toBeNull()
  })
})

it('keeps a practice Bitcoin offer off the public market while live Bitcoin offers are paused', async () => {
  await signIn()
  store('sandbox', true)
  const user = userEvent.setup()
  openApp('/btc/new')
  await user.type(await screen.findByLabelText(/Lightning Address/), 'dan@strike.me')
  await user.click(screen.getByRole('button', { name: 'Publish offer' }))
  expect(await screen.findByText(/Only you can see it/)).toBeTruthy()
  expect(listings()).toHaveLength(0)
})
