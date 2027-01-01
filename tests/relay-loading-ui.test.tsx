/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import { createOfferTrade, offerBodyFor, applyLocalAction } from '../src/protocol/tradeRuntime'
import { RelayStatusPill } from '../src/components/RelayStatusPill'
import { TradeActionProgress } from '../src/components/TradeActionProgress'
import { TradeStepper } from '../src/components/TradeStepper'
import type { StoredTrade } from '../src/types'

vi.mock('../src/state/AppState', () => ({
  useAppState: () => ({ customRelays: [], sandbox: false }),
}))

vi.mock('../src/lib/protocolSyncLog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/protocolSyncLog')>()
  return {
    ...actual,
    relayConnectionSnapshot: () => [
      { url: 'wss://relay.primal.net', connected: true, lastError: '' },
      { url: 'wss://nos.lol', connected: true, lastError: '' },
      { url: 'wss://relay.ditto.pub', connected: false, lastError: 'disconnected' },
      { url: 'wss://nostr.bitcoiner.social', connected: true, lastError: '' },
      { url: 'wss://offchain.pub', connected: true, lastError: '' },
    ],
  }
})

afterEach(() => {
  cleanup()
})

function practiceOffer(): StoredTrade {
  const buyer = generateSecretKey()
  const seller = generateSecretKey()
  const listing = sampleListings()[0]!
  const stored = createOfferTrade({
    listing,
    tradeId: 'trade_waiting_phone',
    session: null,
    demo: true,
    userRole: 'buyer',
    actors: {
      buyerSecret: bytesToHex(buyer),
      sellerSecret: bytesToHex(seller),
      buyerPubkey: getPublicKey(buyer),
      sellerPubkey: listing.pubkey,
      buyerArkSecret: bytesToHex(generateSecretKey()),
      sellerArkSecret: bytesToHex(generateSecretKey()),
      buyerArkPk: getPublicKey(generateSecretKey()),
      sellerArkPk: getPublicKey(generateSecretKey()),
      buyerTradePubkey: getPublicKey(buyer),
      sellerTradePubkey: getPublicKey(seller),
    },
  })
  return applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
}

describe('relay loading UI', () => {
  it('shows the header relay pill and opens the status sheet', async () => {
    const user = userEvent.setup()
    render(<RelayStatusPill />)
    expect(screen.getByRole('button', { name: /4 of 5 relays/ })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /4 of 5 relays/ }))
    expect(screen.getByRole('dialog', { name: 'Relay status' })).toBeTruthy()
    expect(screen.getByText('relay.ditto.pub')).toBeTruthy()
  })

  it('shows per-action relay progress and a retry when nothing confirmed', async () => {
    const onRetry = vi.fn()
    const { rerender } = render(
      <TradeActionProgress
        action={{ tradeId: 't1', type: 'trade.offer', rumorId: 'r1', ok: 3, total: 5, phase: 'sending' }}
        onRetry={onRetry}
      />,
    )
    expect(screen.getByText('Sending offer… 3 of 5 relays confirmed')).toBeTruthy()
    rerender(
      <TradeActionProgress
        action={{ tradeId: 't1', type: 'trade.offer', rumorId: 'r1', ok: 0, total: 5, phase: 'failed' }}
        onRetry={onRetry}
      />,
    )
    expect(screen.getByText('No relay confirmed this offer.')).toBeTruthy()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('shows still waiting for the other person after the buyer sends an offer', () => {
    const stored = practiceOffer()
    render(
      <MemoryRouter>
        <TradeStepper trade={stored.trade} role="buyer" demo actions={{}} />
      </MemoryRouter>,
    )
    expect(screen.getByText('Still waiting for the other person')).toBeTruthy()
  })
})
