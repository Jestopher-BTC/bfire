/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import { PROTOCOL_VERSION } from '../src/protocol/constants'
import { sampleListings } from '../src/sandbox/samples'
import { wrapTradePayload } from '../src/nostr/messages'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { loadJson, STORAGE_KEYS } from '../src/lib/storage'
import { useAppState } from '../src/state/AppState'
import type { Session, StoredTrade } from '../src/types'

const publishLiveTrade = vi.fn(async () => ({ wraps: [], results: [], live: true, message: '' }))
const fetchTradeWraps = vi.fn(async () => [] as NostrEvent[])
const subscribeTradeWraps = vi.fn(() => ({ close: vi.fn() }))
const fetchListings = vi.fn(async () => [] as NostrEvent[])
const ensureArkWallet = vi.fn(async () => ({
  refresh: async () => ({ address: 'tark1test', boardingAddress: 'tb1test', balanceSats: 0 }),
}))

vi.mock('../src/nostr/tradeSync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/tradeSync')>()
  return {
    ...actual,
    publishLiveTrade: (...args: unknown[]) => publishLiveTrade(...args),
    fetchTradeWraps: (...args: unknown[]) => fetchTradeWraps(...args),
    subscribeTradeWraps: (...args: unknown[]) => subscribeTradeWraps(...args),
  }
})

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
  }
})

vi.mock('../src/ark/wallet', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/ark/wallet')>()
  return {
    ...actual,
    ensureArkWallet: (...args: unknown[]) => ensureArkWallet(...args),
    disposeArkWallet: vi.fn(async () => undefined),
    getActiveArkWallet: () => null,
  }
})

const listing = sampleListings()[0]!

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function sessionFor(mainPubkey: string, trade: { secret: string; pubkey: string }, lud16: string): Session {
  return {
    method: 'local',
    pubkey: mainPubkey,
    npub: 'npub1test',
    lud16,
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
    tradeSecretHex: trade.secret,
    tradePubkey: trade.pubkey,
    vaultUnlocked: true,
  }
}

function Probe() {
  const { trades } = useAppState()
  return <div data-testid="trades">{trades.map((item) => item.id).join(',')}</div>
}

async function renderLiveApp() {
  const { AppStateProvider } = await import('../src/state/AppState')
  render(
    <AppStateProvider>
      <Probe />
    </AppStateProvider>,
  )
  await waitFor(() => expect(subscribeTradeWraps).toHaveBeenCalled())
}

beforeEach(() => {
  localStorage.clear()
  publishLiveTrade.mockClear()
  fetchTradeWraps.mockClear()
  subscribeTradeWraps.mockClear()
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
  ensureArkWallet.mockClear()
})

afterEach(() => {
  cleanup()
})

describe('trade.offer listing race', () => {
  it('retries an offer that arrived before its listing loaded instead of marking the wrap seen', async () => {
    const sellerTrade = keys()
    const buyerMain = keys()
    const buyerTrade = keys()
    const sellerSession = sessionFor(listing.pubkey, sellerTrade, 'seller@strike.me')
    const buyerSession = sessionFor(buyerMain.pubkey, buyerTrade, 'buyer@strike.me')
    const listingWithTrade = { ...listing, sample: false, tradePubkey: sellerTrade.pubkey }

    localStorage.setItem('bfire:schemaVersion', JSON.stringify(PROTOCOL_VERSION))
    localStorage.setItem('bfire:sandbox', JSON.stringify(false))
    localStorage.setItem('bfire:session', JSON.stringify(sellerSession))
    localStorage.setItem('bfire:trades', JSON.stringify([]))

    let releaseListings: ((events: NostrEvent[]) => void) | undefined
    fetchListings.mockImplementation(
      () =>
        new Promise<NostrEvent[]>((resolve) => {
          releaseListings = resolve
        }),
    )

    let buyerStored: StoredTrade = createOfferTrade({
      listing: listingWithTrade,
      tradeId: 'trade_listing_race',
      session: buyerSession,
      demo: false,
      userRole: 'buyer',
      actors: {
        buyerSecret: '',
        sellerSecret: '',
        buyerPubkey: buyerMain.pubkey,
        sellerPubkey: listing.pubkey,
        buyerArkSecret: buyerSession.arkSecretHex,
        sellerArkSecret: '',
        buyerArkPk: buyerSession.arkPubkey,
        sellerArkPk: '',
        buyerTradePubkey: buyerTrade.pubkey,
        sellerTradePubkey: sellerTrade.pubkey,
      },
      buyerLud16: 'buyer@strike.me',
      sellerLud16: 'seller@strike.me',
    })
    const offered = applyLocalAction(buyerStored, buyerSession, 'buyer', 'trade.offer', offerBodyFor(buyerStored, buyerSession))
    buyerStored = offered.stored
    const envelope = {
      ...offered.event.envelope,
      body: { ...offered.event.envelope.body },
    }
    delete envelope.body.listing
    const wrap = await wrapTradePayload(buyerSession, sellerTrade.pubkey, envelope)

    await renderLiveApp()
    const onWrap = subscribeTradeWraps.mock.calls.at(-1)?.[2] as (event: NostrEvent) => void
    onWrap(wrap)

    await waitFor(() => expect(document.querySelector('[data-testid="trades"]')?.textContent).toBe(''))
    expect(loadJson<string[]>(STORAGE_KEYS.seenTradeWraps, [])).not.toContain(wrap.id)

    releaseListings?.([listing.event])
    await waitFor(() => expect(document.querySelector('[data-testid="trades"]')?.textContent).toContain('trade_listing_race'))
    window.dispatchEvent(new Event('pagehide'))
    await waitFor(() => expect(loadJson<string[]>(STORAGE_KEYS.seenTradeWraps, [])).toContain(wrap.id))
  })

  it('shows the message a buyer sent with an offer, even when the message arrives first', async () => {
    const sellerTrade = keys()
    const buyerMain = keys()
    const buyerTrade = keys()
    const sellerSession = sessionFor(listing.pubkey, sellerTrade, 'seller@strike.me')
    const buyerSession = sessionFor(buyerMain.pubkey, buyerTrade, 'buyer@strike.me')
    const listingWithTrade = { ...listing, sample: false, tradePubkey: sellerTrade.pubkey }

    localStorage.setItem('bfire:schemaVersion', JSON.stringify(PROTOCOL_VERSION))
    localStorage.setItem('bfire:sandbox', JSON.stringify(false))
    localStorage.setItem('bfire:session', JSON.stringify(sellerSession))
    localStorage.setItem('bfire:trades', JSON.stringify([]))

    let buyerStored: StoredTrade = createOfferTrade({
      listing: listingWithTrade,
      tradeId: 'trade_chat_first',
      session: buyerSession,
      demo: false,
      userRole: 'buyer',
      actors: {
        buyerSecret: '',
        sellerSecret: '',
        buyerPubkey: buyerMain.pubkey,
        sellerPubkey: listing.pubkey,
        buyerArkSecret: buyerSession.arkSecretHex,
        sellerArkSecret: '',
        buyerArkPk: buyerSession.arkPubkey,
        sellerArkPk: '',
        buyerTradePubkey: buyerTrade.pubkey,
        sellerTradePubkey: sellerTrade.pubkey,
      },
      buyerLud16: 'buyer@strike.me',
      sellerLud16: 'seller@strike.me',
    })
    const offered = applyLocalAction(buyerStored, buyerSession, 'buyer', 'trade.offer', offerBodyFor(buyerStored, buyerSession))
    buyerStored = offered.stored
    const said = applyLocalAction(buyerStored, buyerSession, 'buyer', 'trade.chat', { text: 'Can I see it today?', msgId: 'hello' })
    const offerWrap = await wrapTradePayload(buyerSession, sellerTrade.pubkey, offered.event.envelope)
    const chatWrap = await wrapTradePayload(buyerSession, sellerTrade.pubkey, said.event.envelope)

    await renderLiveApp()
    const onWrap = subscribeTradeWraps.mock.calls.at(-1)?.[2] as (event: NostrEvent) => void
    onWrap(chatWrap)
    await new Promise((resolve) => setTimeout(resolve, 50))
    onWrap(offerWrap)
    await waitFor(() => {
      const saved = loadJson<StoredTrade[]>(STORAGE_KEYS.trades, []).find((item) => item.id === 'trade_chat_first')
      expect(saved?.trade.chat?.map((item) => item.text)).toEqual(['Can I see it today?'])
    })
  })
})
