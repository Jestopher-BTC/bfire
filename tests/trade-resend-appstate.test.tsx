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
import type { Session, StoredTrade } from '../src/types'

const publishLiveTrade = vi.fn(async () => ({ wraps: [], results: [], live: true, message: '' }))
const fetchTradeWraps = vi.fn(async () => [] as NostrEvent[])
const subscribeTradeWraps = vi.fn(() => ({ close: vi.fn() }))
const fetchListings = vi.fn(async () => [])
const ensureArkWallet = vi.fn(async () => ({
  refresh: async () => ({ address: 'tark1test', boardingAddress: 'tb1test', balanceSats: 0 }),
}))
const disposeArkWallet = vi.fn(async () => undefined)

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
    disposeArkWallet: (...args: unknown[]) => disposeArkWallet(...args),
    getActiveArkWallet: () => null,
  }
})

const listing = sampleListings()[0]

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function sessionFor(main: { pubkey: string }, trade: { secret: string; pubkey: string }): Session {
  return {
    method: 'local',
    pubkey: main.pubkey,
    npub: 'npub1test',
    lud16: 'seller@strike.me',
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
    tradeSecretHex: trade.secret,
    tradePubkey: trade.pubkey,
    vaultUnlocked: true,
  }
}

function seedLiveTrade(session: Session, stored: StoredTrade) {
  localStorage.setItem('bfire:schemaVersion', JSON.stringify(PROTOCOL_VERSION))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
  localStorage.setItem('bfire:session', JSON.stringify(session))
  localStorage.setItem('bfire:trades', JSON.stringify([stored]))
}

function publishedTypes() {
  return publishLiveTrade.mock.calls.map((call) => {
    const options = call[3] as { envelope?: { type?: string } } | undefined
    return options?.envelope?.type
  })
}

beforeEach(() => {
  localStorage.clear()
  publishLiveTrade.mockClear()
  fetchTradeWraps.mockClear()
  subscribeTradeWraps.mockClear()
  fetchListings.mockClear()
  ensureArkWallet.mockClear()
})

afterEach(() => {
  cleanup()
})

async function seedAcceptedSellerTrade(tradeId: string) {
  const sellerMain = keys()
  const sellerTrade = keys()
  const buyerMain = keys()
  const buyerTrade = keys()
  const session = sessionFor(sellerMain, sellerTrade)
  const listingWithTrade = { ...listing, tradePubkey: sellerTrade.pubkey }
  let stored = createOfferTrade({
    listing: listingWithTrade,
    tradeId,
    session,
    demo: false,
    userRole: 'seller',
    actors: {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey: buyerMain.pubkey,
      sellerPubkey: listing.pubkey,
      buyerArkSecret: '',
      sellerArkSecret: session.arkSecretHex,
      buyerArkPk: '',
      sellerArkPk: session.arkPubkey,
      buyerTradePubkey: buyerTrade.pubkey,
      sellerTradePubkey: sellerTrade.pubkey,
    },
    buyerLud16: 'buyer@strike.me',
    sellerLud16: 'seller@strike.me',
  })
  const buyerSession: Session = {
    ...session,
    pubkey: buyerMain.pubkey,
    tradeSecretHex: buyerTrade.secret,
    tradePubkey: buyerTrade.pubkey,
    lud16: 'buyer@strike.me',
  }
  stored = applyLocalAction(stored, buyerSession, 'buyer', 'trade.offer', offerBodyFor(stored, buyerSession)).stored
  stored = applyLocalAction(stored, session, 'seller', 'trade.accept', {
    sellerArkPk: session.arkPubkey,
    sellerLud16: 'seller@strike.me',
  }).stored
  seedLiveTrade(session, stored)
  return { session, buyerSession, stored }
}

describe('AppState trade wrap ingest', () => {
  it('does not republish, ack, or resync when a self-echo or duplicate wrap arrives', async () => {
    const { session, stored } = await seedAcceptedSellerTrade('trade_appstate_echo')
    const { AppStateProvider } = await import('../src/state/AppState')
    render(
      <AppStateProvider>
        <div>live</div>
      </AppStateProvider>,
    )

    await waitFor(() => expect(subscribeTradeWraps).toHaveBeenCalled())
    await waitFor(() => expect(publishLiveTrade).toHaveBeenCalled())
    publishLiveTrade.mockClear()

    const accept = stored.events!.at(-1)!
    const onWrap = subscribeTradeWraps.mock.calls.at(-1)?.[2] as (wrap: NostrEvent) => void
    onWrap(await wrapTradePayload(session, session.tradePubkey!, accept.envelope))
    onWrap(await wrapTradePayload(session, session.tradePubkey!, accept.envelope))

    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(publishLiveTrade).not.toHaveBeenCalled()
  })

  it('acks a burst of incoming wraps once instead of once per wrap', async () => {
    const { session, buyerSession, stored } = await seedAcceptedSellerTrade('trade_appstate_burst')
    const { AppStateProvider } = await import('../src/state/AppState')
    render(
      <AppStateProvider>
        <div>live</div>
      </AppStateProvider>,
    )
    await waitFor(() => expect(subscribeTradeWraps).toHaveBeenCalled())
    await waitFor(() => expect(publishLiveTrade).toHaveBeenCalled())
    publishLiveTrade.mockClear()

    const onWrap = subscribeTradeWraps.mock.calls.at(-1)?.[2] as (wrap: NostrEvent) => void
    let buyerStored = stored
    for (let i = 0; i < 10; i += 1) {
      const chat = applyLocalAction(buyerStored, buyerSession, 'buyer', 'trade.chat', {
        text: `Hello ${i + 1}`,
        msgId: `burst_${i + 1}`,
      })
      buyerStored = chat.stored
      onWrap(await wrapTradePayload(buyerSession, session.tradePubkey!, chat.event.envelope))
    }

    await waitFor(() => {
      expect(publishedTypes().filter((type) => type === 'trade.ack')).toHaveLength(1)
    })
    expect(publishedTypes().filter((type) => type === 'trade.resync')).toHaveLength(0)
    expect(publishedTypes().filter((type) => type && type !== 'trade.ack')).toHaveLength(0)
  })
})
