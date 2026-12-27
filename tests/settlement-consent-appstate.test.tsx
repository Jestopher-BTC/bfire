/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import type { Event as NostrEvent } from 'nostr-tools'
import { PROTOCOL_VERSION } from '../src/protocol/constants'
import { wrapSettlementPayload } from '../src/nostr/messages'
import { beginLiveSettlement, type SettlementAction } from '../src/protocol/liveSettlement'
import { applyLocalAction } from '../src/protocol/tradeRuntime'
import type { Role, Session, StoredTrade } from '../src/types'
import { lockedLiveTrade } from './helpers/lockedLiveTrade'

const subscribeTradeWraps = vi.fn((..._args: unknown[]) => ({ close: vi.fn() }))
const publishSettlementWrap = vi.fn(async () => ({ wraps: [], results: [], live: true, message: '' }))

vi.mock('../src/nostr/tradeSync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nostr/tradeSync')>()),
  publishLiveTrade: vi.fn(async () => ({ wraps: [], results: [], live: true, message: '' })),
  publishSettlementWrap: (...args: unknown[]) => publishSettlementWrap(...(args as [])),
  fetchTradeWraps: vi.fn(async () => []),
  subscribeTradeWraps: (...args: unknown[]) => subscribeTradeWraps(...args),
}))
vi.mock('../src/nostr/relays', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nostr/relays')>()),
  fetchListings: vi.fn(async () => []),
}))
vi.mock('../src/ark/wallet', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ark/wallet')>()),
  ensureArkWallet: vi.fn(async () => ({ refresh: async () => ({ balanceSats: 0 }) })),
  disposeArkWallet: vi.fn(async () => undefined),
  getActiveArkWallet: () => null,
}))

const submitted: unknown[] = []
let submitFails = false
const baseFetch = globalThis.fetch

beforeEach(() => {
  localStorage.clear()
  submitted.length = 0
  submitFails = false
  subscribeTradeWraps.mockClear()
  publishSettlementWrap.mockClear()
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.endsWith('/v1/tx/submit')) {
      if (submitFails) return new Response('temporarily unavailable', { status: 503 })
      submitted.push(JSON.parse(String(init?.body)))
      return Response.json({ arkTxid: 'ab'.repeat(32), finalArkTx: 'accepted', signedCheckpointTxs: [] })
    }
    if (url.includes('/v1/indexer/')) return Response.json({ vtxos: [], txs: [] })
    return baseFetch(input, init)
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function openDevice(session: Session, stored: StoredTrade) {
  localStorage.setItem('bfire:schemaVersion', JSON.stringify(PROTOCOL_VERSION))
  localStorage.setItem('bfire:sandbox', 'false')
  localStorage.setItem('bfire:session', JSON.stringify(session))
  localStorage.setItem('bfire:trades', JSON.stringify([stored]))
  const { AppStateProvider } = await import('../src/state/AppState')
  render(
    <AppStateProvider>
      <div>live</div>
    </AppStateProvider>,
  )
  await waitFor(() => expect(subscribeTradeWraps).toHaveBeenCalled())
  return subscribeTradeWraps.mock.calls.at(-1)?.[2] as (wrap: NostrEvent) => void
}

const savedTrade = () => (JSON.parse(localStorage.getItem('bfire:trades')!) as StoredTrade[])[0]!
const settle = () => new Promise((resolve) => setTimeout(resolve, 900))

async function proposalFrom(from: Session, role: Role, stored: StoredTrade, action: SettlementAction, partialDelta?: number) {
  const { proposal } = await beginLiveSettlement({ stored, session: from, role, action, network: 'bitcoin', partialDelta })
  return proposal
}

describe('a counterparty cannot make this device co-sign a payout the user never agreed to', () => {
  it('refuses a full refund the buyer proposes after the seller shipped', async () => {
    const trade = await lockedLiveTrade({ shipped: true })
    const onWrap = await openDevice(trade.seller, trade.stored('seller'))
    const proposal = await proposalFrom(trade.buyer, 'buyer', trade.stored('buyer'), 'cancel')
    onWrap(await wrapSettlementPayload(trade.buyer, trade.seller.tradePubkey!, proposal))
    await settle()
    expect(submitted).toHaveLength(0)
    expect(savedTrade().trade.stage).toBe('handoff')
  })

  it('refuses a 99.99% partial refund the seller never proposed', async () => {
    const trade = await lockedLiveTrade({ shipped: true })
    const onWrap = await openDevice(trade.seller, trade.stored('seller'))
    const proposal = await proposalFrom(trade.buyer, 'buyer', trade.stored('buyer'), 'partial', 9_999)
    onWrap(await wrapSettlementPayload(trade.buyer, trade.seller.tradePubkey!, proposal))
    await settle()
    expect(submitted).toHaveLength(0)
  })

  it('refuses a payment release the seller proposes before shipping', async () => {
    const trade = await lockedLiveTrade()
    const onWrap = await openDevice(trade.buyer, trade.stored('buyer'))
    const proposal = await proposalFrom(trade.seller, 'seller', trade.stored('seller'), 'close')
    onWrap(await wrapSettlementPayload(trade.seller, trade.buyer.tradePubkey!, proposal))
    await settle()
    expect(submitted).toHaveLength(0)
    expect(savedTrade().trade.stage).toBe('locked')
  })

  it('ignores a forged completion with a made-up txid', async () => {
    const trade = await lockedLiveTrade({ shipped: true })
    const onWrap = await openDevice(trade.seller, trade.stored('seller'))
    const proposal = await proposalFrom(trade.buyer, 'buyer', trade.stored('buyer'), 'close')
    onWrap(
      await wrapSettlementPayload(trade.buyer, trade.seller.tradePubkey!, {
        ...proposal,
        type: 'complete',
        arkTxid: 'ff'.repeat(32),
      }),
    )
    await settle()
    expect(savedTrade().trade.stage).toBe('handoff')
    expect(savedTrade().trade.settleArkTxid).toBeUndefined()
  })
})

describe('settlements both people agreed to still complete', () => {
  it('co-signs when the buyer releases payment', async () => {
    const trade = await lockedLiveTrade({ shipped: true })
    const onWrap = await openDevice(trade.seller, trade.stored('seller'))
    const proposal = await proposalFrom(trade.buyer, 'buyer', trade.stored('buyer'), 'close')
    onWrap(await wrapSettlementPayload(trade.buyer, trade.seller.tradePubkey!, proposal))
    await waitFor(() => expect(savedTrade().trade.stage).toBe('closed'))
    expect(submitted).toHaveLength(1)
  })

  it('co-signs when the buyer releases payment from locked without a seller handoff', async () => {
    const trade = await lockedLiveTrade()
    expect(trade.stored('seller').trade.stage).toBe('locked')
    expect(trade.stored('seller').trade.shipped).toBe(false)
    const onWrap = await openDevice(trade.seller, trade.stored('seller'))
    const proposal = await proposalFrom(trade.buyer, 'buyer', trade.stored('buyer'), 'close')
    onWrap(await wrapSettlementPayload(trade.buyer, trade.seller.tradePubkey!, proposal))
    await waitFor(() => expect(savedTrade().trade.stage).toBe('closed'))
    expect(submitted).toHaveLength(1)
  })

  it('co-signs a cancel that this user requested', async () => {
    const trade = await lockedLiveTrade()
    const asked = applyLocalAction(trade.stored('buyer'), trade.buyer, 'buyer', 'trade.cancel_request', { note: '' }).stored
    const onWrap = await openDevice(trade.buyer, asked)
    const proposal = await proposalFrom(trade.seller, 'seller', { ...asked, userRole: 'seller' }, 'cancel')
    onWrap(await wrapSettlementPayload(trade.seller, trade.buyer.tradePubkey!, proposal))
    await waitFor(() => expect(savedTrade().trade.stage).toBe('canceled'))
  })

  it('co-signs a split only at the amounts this user proposed', async () => {
    const trade = await lockedLiveTrade({ shipped: true })
    const asked = applyLocalAction(trade.stored('buyer'), trade.buyer, 'buyer', 'trade.split_propose', {
      buyerSats: 11_000,
      sellerSats: 19_000,
    }).stored
    const onWrap = await openDevice(trade.buyer, asked)
    const sellerView = { ...asked, userRole: 'seller' as const }
    const greedy = await proposalFrom(trade.seller, 'seller', { ...sellerView, trade: { ...sellerView.trade, splitRequest: null } }, 'partial', 500)
    onWrap(await wrapSettlementPayload(trade.seller, trade.buyer.tradePubkey!, greedy))
    await settle()
    expect(submitted).toHaveLength(0)
    const agreed = await proposalFrom(trade.seller, 'seller', sellerView, 'partial')
    onWrap(await wrapSettlementPayload(trade.seller, trade.buyer.tradePubkey!, agreed))
    await waitFor(() => expect(savedTrade().trade.stage).toBe('partial'))
    expect(submitted).toHaveLength(1)
  })

  it('retries a release after a temporary operator failure instead of losing it', async () => {
    const trade = await lockedLiveTrade({ shipped: true })
    const onWrap = await openDevice(trade.seller, trade.stored('seller'))
    const proposal = await proposalFrom(trade.buyer, 'buyer', trade.stored('buyer'), 'close')
    const wrap = await wrapSettlementPayload(trade.buyer, trade.seller.tradePubkey!, proposal)
    submitFails = true
    onWrap(wrap)
    await settle()
    expect(savedTrade().trade.stage).toBe('handoff')
    submitFails = false
    onWrap(wrap)
    await waitFor(() => expect(savedTrade().trade.stage).toBe('closed'))
  })
})
