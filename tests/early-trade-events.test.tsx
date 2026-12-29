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
import { SEEN_TRADE_WRAP_FLUSH_MS, sortCatchUpWraps } from '../src/nostr/tradeSync'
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
  const chat = trades[0]?.trade.chat?.map((item) => item.text).join('|') ?? ''
  return (
    <div>
      <div data-testid="trades">{trades.map((item) => item.id).join(',')}</div>
      <div data-testid="chat">{chat}</div>
    </div>
  )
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
  fetchListings.mockImplementation(async () => [listing.event])
  ensureArkWallet.mockClear()
})

afterEach(() => {
  cleanup()
})

describe('early trade events', () => {
  it('holds a chat that arrives before trade.offer and applies it once the offer lands', async () => {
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
    localStorage.setItem('bfire:listings', JSON.stringify([listingWithTrade]))

    let buyerStored: StoredTrade = createOfferTrade({
      listing: listingWithTrade,
      tradeId: 'trade_early_chat',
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
    const chat = applyLocalAction(buyerStored, buyerSession, 'buyer', 'trade.chat', {
      text: 'Hello before the offer wrap',
      msgId: 'msg_early',
    })
    const chatWrap = await wrapTradePayload(buyerSession, sellerTrade.pubkey, chat.event.envelope)
    const offerWrap = await wrapTradePayload(buyerSession, sellerTrade.pubkey, offered.event.envelope)

    await renderLiveApp()
    const onWrap = subscribeTradeWraps.mock.calls.at(-1)?.[2] as (event: NostrEvent) => void
    onWrap(chatWrap)
    await waitFor(() => expect(document.querySelector('[data-testid="trades"]')?.textContent).toBe(''))
    window.dispatchEvent(new Event('pagehide'))
    expect(loadJson<string[]>(STORAGE_KEYS.seenTradeWraps, [])).not.toContain(chatWrap.id)

    onWrap(offerWrap)
    await waitFor(() => expect(document.querySelector('[data-testid="trades"]')?.textContent).toContain('trade_early_chat'))
    await waitFor(() => expect(document.querySelector('[data-testid="chat"]')?.textContent).toContain('Hello before the offer wrap'))
  })

  it('batches seenTradeWraps writes instead of rewriting localStorage on every wrap', async () => {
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
    localStorage.setItem('bfire:listings', JSON.stringify([listingWithTrade]))

    let buyerStored: StoredTrade = createOfferTrade({
      listing: listingWithTrade,
      tradeId: 'trade_seen_batch',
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
    const chat = applyLocalAction(buyerStored, buyerSession, 'buyer', 'trade.chat', { text: 'batch', msgId: 'msg_batch' })
    const offerWrap = await wrapTradePayload(buyerSession, sellerTrade.pubkey, offered.event.envelope)
    const chatWrap = await wrapTradePayload(buyerSession, sellerTrade.pubkey, chat.event.envelope)

    const writes: string[] = []
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function setItem(key: string, value: string) {
      if (String(key).includes('seenTradeWraps')) writes.push(String(key))
      return original.call(this, key, value)
    }

    try {
      await renderLiveApp()
      const onWrap = subscribeTradeWraps.mock.calls.at(-1)?.[2] as (event: NostrEvent) => void
      writes.length = 0
      onWrap(offerWrap)
      onWrap(chatWrap)
      await waitFor(() => expect(document.querySelector('[data-testid="chat"]')?.textContent).toContain('batch'))
      expect(writes.length).toBeLessThan(2)
      window.dispatchEvent(new Event('pagehide'))
      expect(loadJson<string[]>(STORAGE_KEYS.seenTradeWraps, [])).toEqual(expect.arrayContaining([offerWrap.id, chatWrap.id]))
      await new Promise((resolve) => setTimeout(resolve, SEEN_TRADE_WRAP_FLUSH_MS + 50))
    } finally {
      Storage.prototype.setItem = original
    }
  })

  it('sorts a catch-up batch by tradeId and seq before applying', () => {
    const later = { id: 'wrap-b', created_at: 20 } as NostrEvent
    const earlier = { id: 'wrap-a', created_at: 10 } as NostrEvent
    const otherTrade = { id: 'wrap-c', created_at: 5 } as NostrEvent
    const ordered = sortCatchUpWraps([
      { wrap: later, tradeId: 'trade_b', seq: 2 },
      { wrap: otherTrade, tradeId: 'trade_a', seq: 2 },
      { wrap: earlier, tradeId: 'trade_b', seq: 1 },
    ])
    expect(ordered.map((item) => item.wrap.id)).toEqual(['wrap-c', 'wrap-a', 'wrap-b'])
  })

  it('applies a reversed catch-up batch so chat that follows the offer is kept', async () => {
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
    localStorage.setItem('bfire:listings', JSON.stringify([listingWithTrade]))

    let buyerStored: StoredTrade = createOfferTrade({
      listing: listingWithTrade,
      tradeId: 'trade_catchup_sort',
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
    const chat = applyLocalAction(buyerStored, buyerSession, 'buyer', 'trade.chat', {
      text: 'Sorted catch-up chat',
      msgId: 'msg_catchup',
    })
    const chatWrap = await wrapTradePayload(buyerSession, sellerTrade.pubkey, chat.event.envelope)
    const offerWrap = await wrapTradePayload(buyerSession, sellerTrade.pubkey, offered.event.envelope)
    fetchTradeWraps.mockResolvedValueOnce([chatWrap, offerWrap])

    await renderLiveApp()
    await waitFor(() => expect(document.querySelector('[data-testid="trades"]')?.textContent).toContain('trade_catchup_sort'))
    await waitFor(() => expect(document.querySelector('[data-testid="chat"]')?.textContent).toContain('Sorted catch-up chat'))
  })
})
