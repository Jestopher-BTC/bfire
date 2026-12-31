/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { V03ItemOffer } from '../../src/components/v03/ItemOffer'
import { setV03TradesEnabled } from '../../src/lib/v03Trades'
import { OFFER_COINS_EXPIRE_TOO_SOON } from '../../src/ark/bondEscrow1/coinLifetime'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { BOND_ESCROW_1 } from '../../src/ark/bondEscrow1/terms'
import type { Listing } from '../../src/types'
import type { Event as NostrEvent } from 'nostr-tools/pure'

const pin = OPERATOR_PINS.mutinynet[0]!
const now = Math.floor(Date.now() / 1000)
const walletCoins = vi.hoisted(() => ({ createdAt: undefined as Date | undefined, expiresAt: new Date((Math.floor(Date.now() / 1000) + 2 * 86_400) * 1000) }))

vi.mock('../../src/components/v03/runtime', () => ({
  useV03: () => ({
    desk: { offer: vi.fn() },
    trades: [],
    fault: '',
    restoring: false,
    backupNeeded: false,
    user: '11'.repeat(32),
    seedHex: '22'.repeat(32),
    relays: ['wss://relay.example'],
    refresh: async () => {},
    markBackupNeeded: () => {},
    clearBackupNeeded: () => {},
    saveBackup: async () => '{}',
    restoreBackup: async () => {},
    restoreFromSeed: async () => {},
    finishRestore: async () => {},
  }),
}))

vi.mock('../../src/state/AppState', () => ({
  useAppState: () => ({
    session: { pubkey: '11'.repeat(32), arkSecretHex: '22'.repeat(32), vaultUnlocked: true },
    customRelays: [],
    arkWallet: {
      network: 'mutinynet',
      wallet: { getVtxos: async () => [{ createdAt: walletCoins.createdAt, expiresAt: walletCoins.expiresAt }] },
    },
  }),
}))

vi.mock('../../src/ark/bondEscrow1/service', () => ({
  BondService: {
    connect: () => ({
      live: async () => ({
        operator: { unilateralExitDelay: 2048, signerPubkey: pin.operatorKey, network: 'mutinynet', dust: 330 },
        now: Math.floor(Date.now() / 1000),
      }),
    }),
  },
}))

vi.mock('../../src/nostr/relayList', () => ({
  activeRelays: () => ['wss://relay.example'],
}))

function listing(window = 7 * 86_400): Listing {
  const event: NostrEvent = {
    id: 'ab'.repeat(32),
    pubkey: '33'.repeat(32),
    created_at: now,
    kind: 30402,
    tags: [
      ['d', 'v03-camera'],
      ['title', 'v0.3 camera'],
      ['price', '5000', 'sats'],
      ['expiration', String(now + 86_400)],
      ['bf', '0.3', '44'.repeat(32)],
      ['relays', 'wss://relay.example'],
      ['contract', BOND_ESCROW_1, JSON.stringify({
        network: 'mutinynet',
        operator: pin.operator,
        buyerDeposit: 1000,
        sellerDeposit: 1000,
        window,
        fallback: pin.fallback,
      })],
    ],
    content: '',
    sig: '55'.repeat(64),
  }
  return {
    id: `${event.pubkey}:v03-camera`,
    d: 'v03-camera',
    pubkey: event.pubkey,
    title: 'v0.3 camera',
    summary: 'camera',
    description: 'camera',
    priceSats: 5000,
    bondRatio: 1,
    timeoutSec: 3600,
    geohash: '',
    location: '',
    image: '',
    images: [],
    category: 'goods',
    status: 'active',
    createdAt: now,
    event,
  }
}

beforeEach(() => {
  localStorage.clear()
  setV03TradesEnabled(true)
  walletCoins.createdAt = undefined
  walletCoins.expiresAt = new Date((now + 2 * 86_400) * 1000)
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('buyer offer deadline', () => {
  it('shows a plain message when the deadline is longer than the coins will live', async () => {
    const user = userEvent.setup()
    render(
      <BtcPriceProvider>
        <MemoryRouter>
          <V03ItemOffer listing={listing()} fallback={<p>v0.2 offer</p>} />
        </MemoryRouter>
      </BtcPriceProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'Review the terms' }))
    expect(await screen.findByText(OFFER_COINS_EXPIRE_TOO_SOON)).toBeTruthy()
    expect(screen.queryByText('Check these terms before you offer')).toBeNull()
  })

  it('lets the buyer review when the desk can renew old coins', async () => {
    // Coins of a 7-day batch, three days old. The deadline is four days from now.
    walletCoins.createdAt = new Date((now - 3 * 86_400) * 1000)
    walletCoins.expiresAt = new Date((now + 4 * 86_400) * 1000)
    const user = userEvent.setup()
    render(
      <BtcPriceProvider>
        <MemoryRouter>
          <V03ItemOffer listing={listing(4 * 86_400)} fallback={<p>v0.2 offer</p>} />
        </MemoryRouter>
      </BtcPriceProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'Review the terms' }))
    expect(await screen.findByText('Check these terms before you offer')).toBeTruthy()
    expect(screen.queryByText(OFFER_COINS_EXPIRE_TOO_SOON)).toBeNull()
  })
})
