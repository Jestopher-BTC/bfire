/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { markTradeDeliveryResult, markTradeDeliverySending } from '../src/protocol/tradeOutbox'
import { TradeHeader } from '../src/components/TradeHeader'
import { TradeRelayIndicator } from '../src/components/TradeRelayIndicator'
import { ProtocolSyncLog } from '../src/components/ProtocolSyncLog'
import type { StoredTrade } from '../src/types'

const mockRelays = vi.hoisted(() => ({
  current: [
    { url: 'wss://relay.primal.net', connected: true, lastError: '' },
    { url: 'wss://nos.lol', connected: true, lastError: '' },
    { url: 'wss://relay.ditto.pub', connected: true, lastError: '' },
    { url: 'wss://nostr.bitcoiner.social', connected: true, lastError: '' },
    { url: 'wss://offchain.pub', connected: true, lastError: '' },
  ],
}))

vi.mock('../src/lib/protocolSyncLog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/protocolSyncLog')>()
  return {
    ...actual,
    relayConnectionSnapshot: () => mockRelays.current,
  }
})

vi.mock('../src/state/AppState', () => ({
  useAppState: () => mockAppState,
}))

let mockAppState: Record<string, unknown> = {}

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function storedTrade(): StoredTrade {
  const buyer = keys()
  const seller = keys()
  return createOfferTrade({
    listing: { ...sampleListings()[0]!, pubkey: seller.pubkey, tradePubkey: seller.pubkey },
    tradeId: 'trade_relay_ui',
    session: null,
    demo: false,
    userRole: 'buyer',
    actors: {
      buyerSecret: buyer.secret,
      sellerSecret: seller.secret,
      buyerPubkey: buyer.pubkey,
      sellerPubkey: seller.pubkey,
      buyerArkSecret: bytesToHex(generateSecretKey()),
      sellerArkSecret: bytesToHex(generateSecretKey()),
      buyerArkPk: getPublicKey(generateSecretKey()),
      sellerArkPk: getPublicKey(generateSecretKey()),
      buyerTradePubkey: buyer.pubkey,
      sellerTradePubkey: seller.pubkey,
      buyerTradeSecret: buyer.secret,
      sellerTradeSecret: seller.secret,
    },
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
}

beforeEach(() => {
  localStorage.clear()
  mockRelays.current = [
    { url: 'wss://relay.primal.net', connected: true, lastError: '' },
    { url: 'wss://nos.lol', connected: true, lastError: '' },
    { url: 'wss://relay.ditto.pub', connected: true, lastError: '' },
    { url: 'wss://nostr.bitcoiner.social', connected: true, lastError: '' },
    { url: 'wss://offchain.pub', connected: true, lastError: '' },
  ]
  mockAppState = {
    customRelays: [],
    session: null,
    reconnectRelays: vi.fn(),
    retryTradeDelivery: vi.fn(async () => undefined),
    outboxEpoch: 0,
  }
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('trade relay indicator', () => {
  it('shows only a tiny connected count on the trade header', () => {
    const stored = storedTrade()
    render(
      <TradeHeader
        trade={stored.trade}
        status={
          <TradeRelayIndicator
            tradeId={stored.id}
            stored={stored}
            role="buyer"
            customRelays={[]}
            epoch={0}
            onRetry={() => undefined}
          />
        }
      />,
    )

    expect(screen.getByLabelText('5 of 5 relays connected')).toBeTruthy()
    expect(screen.getByText('5/5')).toBeTruthy()
    expect(screen.queryByText(/Relays:/)).toBeNull()
    expect(screen.queryByText(/relay\.primal\.net/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull()
    expect(screen.queryByText('Not delivered, retry')).toBeNull()
    expect(screen.queryByText(/Not received by/)).toBeNull()
    expect(document.querySelector('.relay-dot.on')).toBeTruthy()
  })

  it('shows a peer-receipt hint only after the latest message stays unacked', () => {
    const created = storedTrade()
    const stored = applyLocalAction(created, null, 'buyer', 'trade.offer', offerBodyFor(created, null)).stored
    const buyer = stored.buyerTradePubkey || stored.actors.buyerTradePubkey || ''
    const latest = stored.events?.at(-1)
    expect(latest).toBeTruthy()
    const aged: StoredTrade = {
      ...stored,
      events: stored.events?.map((event) =>
        event.rumorId === latest?.rumorId ? { ...event, createdAt: Math.floor(Date.now() / 1000) - 180 } : event,
      ),
    }
    render(
      <TradeRelayIndicator
        tradeId={aged.id}
        stored={aged}
        role="buyer"
        localTradePubkey={buyer}
        customRelays={[]}
        epoch={0}
        onRetry={() => undefined}
      />,
    )
    expect(screen.getByText('Not received by seller yet')).toBeTruthy()
  })

  it('marks the indicator amber when no relay is connected', () => {
    mockRelays.current = mockRelays.current.map((relay) => ({
      ...relay,
      connected: false,
      lastError: 'timed out',
    }))
    const stored = storedTrade()
    render(
      <TradeRelayIndicator
        tradeId={stored.id}
        stored={stored}
        role="buyer"
        customRelays={[]}
        epoch={0}
        onRetry={() => undefined}
      />,
    )

    expect(screen.getByLabelText('0 of 5 relays connected')).toBeTruthy()
    expect(screen.getByText('0/5')).toBeTruthy()
    expect(document.querySelector('.relay-dot.off')).toBeTruthy()
    expect(document.querySelector('.relay-dot.on')).toBeNull()
  })

  it('shows a stuck-delivery hint only after a publish fails', async () => {
    const stored = storedTrade()
    const onRetry = vi.fn()
    markTradeDeliverySending({
      rumorId: 'rumor-ok',
      tradeId: stored.id,
      type: 'trade.split_propose',
      seq: 9,
    })
    markTradeDeliveryResult('rumor-ok', { okCount: 4, relayCount: 5 })
    const { rerender } = render(
      <TradeRelayIndicator
        tradeId={stored.id}
        stored={stored}
        role="buyer"
        customRelays={[]}
        epoch={1}
        onRetry={onRetry}
      />,
    )
    expect(screen.queryByText('Not delivered, retry')).toBeNull()
    expect(screen.queryByText(/Delivered to/)).toBeNull()
    expect(screen.queryByText('Sending…')).toBeNull()

    markTradeDeliverySending({
      rumorId: 'rumor-miss',
      tradeId: stored.id,
      type: 'trade.split_propose',
      seq: 10,
    })
    rerender(
      <TradeRelayIndicator
        tradeId={stored.id}
        stored={stored}
        role="buyer"
        customRelays={[]}
        epoch={2}
        onRetry={onRetry}
      />,
    )
    expect(screen.queryByText('Not delivered, retry')).toBeNull()

    markTradeDeliveryResult('rumor-miss', { okCount: 0, relayCount: 5 })
    rerender(
      <TradeRelayIndicator
        tradeId={stored.id}
        stored={stored}
        role="buyer"
        customRelays={[]}
        epoch={3}
        onRetry={onRetry}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Not delivered, retry' }))
    expect(onRetry).toHaveBeenCalledOnce()
  })
})

describe('protocol sync log relay detail', () => {
  it('keeps per-relay state, last error, reconnect, and delivery detail in the log', async () => {
    mockRelays.current = [
      { url: 'wss://relay.primal.net', connected: true, lastError: '' },
      { url: 'wss://nos.lol', connected: false, lastError: 'timed out' },
    ]
    const stored = storedTrade()
    markTradeDeliverySending({
      rumorId: 'rumor-miss',
      tradeId: stored.id,
      type: 'trade.split_propose',
      seq: 10,
    })
    markTradeDeliveryResult('rumor-miss', { okCount: 0, relayCount: 5 })

    const relays = await import('../src/nostr/relays')
    vi.spyOn(relays.currentRelayPool(), 'listConnectionStatus').mockReturnValue(
      new Map([['wss://relay.primal.net/', true]]),
    )

    render(<ProtocolSyncLog stored={stored} />)
    await userEvent.click(screen.getByText('Protocol & Sync Log ▾'))

    expect(screen.getByText((_, node) => node?.textContent === 'relay.primal.net: connected')).toBeTruthy()
    expect(screen.getByText((_, node) => node?.textContent === 'nos.lol: disconnected')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy()
    expect(
      screen.getByText((_, node) => node?.textContent === 'seq 10 · trade.split_propose: Not delivered, retry · 0 of 5 relays'),
    ).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Reconnect' }))
    expect(mockAppState.reconnectRelays).toHaveBeenCalledOnce()
    await userEvent.click(screen.getByRole('button', { name: 'Retry delivery' }))
    expect(mockAppState.retryTradeDelivery).toHaveBeenCalledWith(stored.id)
  })
})
