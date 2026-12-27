/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { savePendingSwaps, upsertPendingSwap } from '../src/ark/recoveryStore'
import { setTimerAlertsEnabled } from '../src/lib/notifications'
import {
  claimUnnotifiedRefundReadySwaps,
  isSwapRefundReady,
  secondsUntilNextRefundUnlock,
} from '../src/lib/swapRefundNotify'
import { SwapRefundWatcher } from '../src/components/SwapRefundWatcher'
import { ArkadeWalletPanel } from '../src/components/ArkadeWalletPanel'

vi.mock('../src/state/AppState', () => ({
  useAppState: () => mockAppState,
}))

vi.mock('../src/ark/swap', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ark/swap')>()),
  createSwapAdapter: vi.fn(async () => ({
    mode: 'live',
    network: 'bitcoin',
    receiveLightning: async () => {
      throw new Error('unused')
    },
    payLightning: async () => ({ txid: 'swap-out', mode: 'live' }),
    listSwaps: async () => [],
    recoverSwap: async (id: string) => ({ id, status: 'pending' }),
    dispose: async () => {},
  })),
}))

let mockAppState: Record<string, unknown> = {}

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
    clear: () => map.clear(),
    key: (index: number) => [...map.keys()][index] ?? null,
    get length() {
      return map.size
    },
  }
}

const shownNotifications: { title: string; body?: string; tag?: string; url?: string }[] = []

class FakeNotification {
  static permission: NotificationPermission = 'granted'
  onclick: ((this: Notification, ev: Event) => unknown) | null = null
  constructor(title: string, options?: NotificationOptions) {
    shownNotifications.push({
      title,
      body: options?.body,
      tag: options?.tag,
      url: (options?.data as { url?: string } | undefined)?.url,
    })
  }
  close() {}
}

const NOW_MS = Date.UTC(2026, 11, 27, 8, 0, 0)
const nowSec = () => Math.floor(Date.now() / 1000)

function addSwap(id: string, status: string, refundLocktime?: number, amountSats = 15_092) {
  upsertPendingSwap({ id, direction: 'out', amountSats, status, refundLocktime, createdAt: 1, updatedAt: 1 })
}

function renderWatcher() {
  return render(
    <MemoryRouter>
      <SwapRefundWatcher />
    </MemoryRouter>,
  )
}

function notifiedIds(): string[] {
  return JSON.parse(localStorage.getItem('bfire:swapRefundNotified') ?? '[]') as string[]
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true })
  savePendingSwaps([])
  shownNotifications.length = 0
  FakeNotification.permission = 'granted'
  vi.stubGlobal('Notification', FakeNotification)
  vi.useFakeTimers()
  vi.setSystemTime(NOW_MS)
  setTimerAlertsEnabled(true)
  mockAppState = {
    sandbox: false,
    session: { arkPubkey: 'aa'.repeat(32) },
    arkWallet: null,
    arkStatus: {
      connected: true,
      network: 'bitcoin',
      operator: 'https://arkade.sh',
      address: 'ark1qqexample',
      boardingAddress: 'bc1qexample',
      balanceSats: 0,
      boardingSats: 0,
    },
    arkError: '',
    arkOpening: false,
    refreshArkWallet: vi.fn(),
    trades: [],
  }
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('swap refund unlock detection', () => {
  it('treats only open swaps with a passed refund locktime as refund ready', () => {
    const now = nowSec()
    for (const status of ['funded', 'pending', 'recovering', 'refundable']) {
      expect(isSwapRefundReady({ id: 'a', status, amountSats: 1, refundLocktime: now - 1 }, now)).toBe(true)
      expect(isSwapRefundReady({ id: 'a', status, amountSats: 1, refundLocktime: now + 60 }, now)).toBe(false)
    }
    for (const status of ['claimed', 'paid', 'settled', 'refunded', 'failed', 'lapsed', 'expired', 'canceled', 'completed']) {
      expect(isSwapRefundReady({ id: 'a', status, amountSats: 1, refundLocktime: now - 1 }, now)).toBe(false)
    }
    expect(isSwapRefundReady({ id: 'a', status: 'funded', amountSats: 1 }, now)).toBe(false)
    expect(isSwapRefundReady({ id: 'a', status: 'funded', amountSats: 1, refundLocktime: 0 }, now)).toBe(false)
  })

  it('reports the seconds until the next open swap unlocks', () => {
    const now = nowSec()
    addSwap('later', 'funded', now + 600)
    addSwap('sooner', 'pending', now + 120)
    addSwap('done', 'claimed', now + 30)
    expect(secondsUntilNextRefundUnlock(undefined, now)).toBe(120)
  })
})

describe('swap refund unlock notifications', () => {
  it('notifies once for an open swap past its refund locktime and persists the dedupe key', async () => {
    addSwap('swap-cashapp', 'funded', nowSec() - 5)
    renderWatcher()
    await flush()
    expect(screen.getByText('Swap refund ready')).toBeTruthy()
    expect(screen.getByText('15,092 sats can now be refunded in Wallet.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open Wallet' }).getAttribute('href')).toBe('/wallet')
    expect(shownNotifications).toHaveLength(1)
    expect(shownNotifications[0]).toMatchObject({ title: 'Swap refund ready', tag: 'swap-refund:swap-cashapp' })
    expect(shownNotifications[0].url).toBe(window.location.origin + '/wallet')
    expect(notifiedIds()).toEqual(['swap-cashapp'])
  })

  it('does not notify again for the same swap after a reload', async () => {
    addSwap('swap-cashapp', 'funded', nowSec() - 5)
    const first = renderWatcher()
    await flush()
    expect(shownNotifications).toHaveLength(1)
    first.unmount()

    renderWatcher()
    await flush()
    await act(async () => {
      vi.advanceTimersByTime(120_000)
    })
    expect(screen.queryByText('Swap refund ready')).toBeNull()
    expect(shownNotifications).toHaveLength(1)
    expect(claimUnnotifiedRefundReadySwaps()).toEqual([])
  })

  it('does not notify early, then notifies once the clock passes the refund locktime', async () => {
    addSwap('swap-cashapp', 'funded', nowSec() + 300)
    renderWatcher()
    await flush()
    expect(screen.queryByText('Swap refund ready')).toBeNull()
    expect(shownNotifications).toHaveLength(0)
    expect(notifiedIds()).toEqual([])

    await act(async () => {
      vi.advanceTimersByTime(200_000)
    })
    expect(screen.queryByText('Swap refund ready')).toBeNull()

    await act(async () => {
      vi.advanceTimersByTime(101_000)
    })
    await flush()
    expect(screen.getByText('Swap refund ready')).toBeTruthy()
    expect(shownNotifications).toHaveLength(1)
    expect(notifiedIds()).toEqual(['swap-cashapp'])

    await act(async () => {
      vi.advanceTimersByTime(120_000)
    })
    expect(shownNotifications).toHaveLength(1)
  })

  it('notifies when a swap is saved after mount already past its locktime', async () => {
    renderWatcher()
    await flush()
    act(() => {
      addSwap('swap-late', 'refundable', nowSec() - 1)
    })
    await flush()
    expect(screen.getByText('Swap refund ready')).toBeTruthy()
    expect(notifiedIds()).toEqual(['swap-late'])
  })

  it('never notifies for terminal swaps whose refund locktime is in the past', async () => {
    for (const status of ['claimed', 'paid', 'settled', 'refunded', 'failed', 'lapsed', 'expired', 'canceled', 'completed']) {
      addSwap('swap-' + status, status, nowSec() - 100)
    }
    renderWatcher()
    await flush()
    await act(async () => {
      vi.advanceTimersByTime(60_000)
    })
    expect(screen.queryByText(/Swap refunds? ready/)).toBeNull()
    expect(shownNotifications).toHaveLength(0)
    expect(notifiedIds()).toEqual([])
  })

  it('shows the in-app notice but no phone notification when alerts are turned off', async () => {
    setTimerAlertsEnabled(false)
    addSwap('swap-cashapp', 'funded', nowSec() - 5)
    renderWatcher()
    await flush()
    expect(screen.getByText('Swap refund ready')).toBeTruthy()
    expect(shownNotifications).toHaveLength(0)
    expect(notifiedIds()).toEqual(['swap-cashapp'])
  })

  it('shows the in-app notice but no phone notification when permission is not granted', async () => {
    FakeNotification.permission = 'default'
    addSwap('swap-cashapp', 'funded', nowSec() - 5)
    renderWatcher()
    await flush()
    expect(screen.getByText('Swap refund ready')).toBeTruthy()
    expect(shownNotifications).toHaveLength(0)
  })
})

describe('Wallet refund ready cue', () => {
  function renderPanel() {
    render(
      <MemoryRouter>
        <ArkadeWalletPanel />
      </MemoryRouter>,
    )
  }

  it('marks unlocked open swaps as Refund ready beside Resume / refund', () => {
    addSwap('swap-unlocked', 'funded', nowSec() - 10)
    addSwap('swap-waiting', 'funded', nowSec() + 10_000)
    addSwap('swap-claimed', 'claimed', nowSec() - 10)
    renderPanel()
    const badges = screen.getAllByText('Refund ready')
    expect(badges).toHaveLength(1)
    const row = badges[0].closest('.swap-actions')
    expect(row?.textContent).toContain('Resume / refund')
    expect(screen.getByText('1 refund ready')).toBeTruthy()
  })

  it('shows no Refund ready cue while every open swap is still locked', () => {
    addSwap('swap-waiting', 'funded', nowSec() + 10_000)
    addSwap('swap-refunded', 'refunded', nowSec() - 10)
    renderPanel()
    expect(screen.queryByText('Refund ready')).toBeNull()
  })
})
