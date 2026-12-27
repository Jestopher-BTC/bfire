/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import {
  loadPayoutSweep,
  payoutSweepInFlight,
  reconcilePayoutSweep,
  runPayoutSweep,
  savePayoutSweep,
  startPayoutSweep,
  SUBMITTED_SWEEP_GUARD_SEC,
  type PayoutSweepRecord,
} from '../src/ark/payoutSweep'
import { loadPendingSwaps, savePendingSwaps, upsertPendingSwap, isSwapResumable } from '../src/ark/recoveryStore'
import { DEFAULT_LIGHTNING_SOLVER_LIMITS } from '../src/ark/solverLimits'
import type { SwapAdapter } from '../src/ark/swap'
import { sanitizeSwapLogText } from '../src/ark/swapLog'
import { exportDiagnosticLog, resetDiagLogForTests, setDiagEnabled } from '../src/lib/diagLog'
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

const now = () => Math.floor(Date.now() / 1000)

function stuckSweep(ageSec: number): PayoutSweepRecord {
  const at = now() - ageSec
  return {
    id: 'sweep-1798356060',
    destination: 'jestoph@cash.app',
    drain: true,
    chunks: [
      {
        id: 'sweep-1798356060-1',
        receiveSats: 15_092,
        walletCostSats: 15_155,
        status: 'submitted',
        swapId: 'swap-cashapp-15092',
        submittedAt: at,
      },
    ],
    createdAt: at,
    updatedAt: at,
  }
}

function adapter(overrides: Partial<SwapAdapter> = {}): SwapAdapter {
  return {
    mode: 'mock',
    network: 'bitcoin',
    receiveLightning: async () => {
      throw new Error('unused')
    },
    payLightning: async (_dest, amountSats) => ({ txid: 'swap-new', mode: 'mock', swapId: `swap-new-${amountSats}` }),
    quotePayLightning: async (destination, amountSats) => {
      const receiveSats = amountSats ?? 0
      const feeSats = Math.ceil((receiveSats * 35) / 10_000)
      return { destination, invoice: destination, receiveSats, walletCostSats: receiveSats + feeSats, feeSats }
    },
    listSwaps: async () => [],
    recoverSwap: async (id) => ({ id, status: 'refunded' }),
    dispose: async () => undefined,
    ...overrides,
  }
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true })
  savePayoutSweep(null)
  savePendingSwaps([])
  resetDiagLogForTests()
})

afterEach(() => {
  cleanup()
  savePayoutSweep(null)
  savePendingSwaps([])
})

describe('stale submitted payout sweeps do not block fresh withdrawals', () => {
  it('starts a new sweep for fresh balance when an old submitted chunk is stuck in funded', async () => {
    savePayoutSweep(stuckSweep(60 * 60))
    upsertPendingSwap({
      id: 'swap-cashapp-15092',
      direction: 'out',
      amountSats: 15_092,
      status: 'funded',
      createdAt: 1,
      updatedAt: 1,
    })
    expect(payoutSweepInFlight()).toBe(false)

    const record = await startPayoutSweep({
      destination: 'jestoph@cash.app',
      balanceSats: 10_131,
      drain: true,
      limits: DEFAULT_LIGHTNING_SOLVER_LIMITS,
      dustSats: 330,
      adapter: adapter(),
    })
    expect(record.id).not.toBe('sweep-1798356060')
    expect(record.chunks.length).toBeGreaterThan(0)
    expect(record.chunks.every((chunk) => chunk.status === 'pending')).toBe(true)
    expect(record.chunks.reduce((sum, chunk) => sum + chunk.walletCostSats, 0)).toBeLessThanOrEqual(10_131)

    const paid: number[] = []
    const finished = await runPayoutSweep({
      adapter: adapter({
        payLightning: async (_dest, amountSats) => {
          paid.push(amountSats ?? 0)
          return { txid: 'swap-new', mode: 'mock', swapId: 'swap-new' }
        },
      }),
      record,
      limits: DEFAULT_LIGHTNING_SOLVER_LIMITS,
      balanceSats: 10_131,
    })
    expect(paid.length).toBe(1)
    expect(paid[0]).toBeGreaterThan(9_000)
    expect(finished.chunks[0]?.status).toBe('submitted')
    // The old stuck swap stays recoverable in Lightning swaps.
    expect(loadPendingSwaps().find((swap) => swap.id === 'swap-cashapp-15092')?.status).toBe('funded')
  })

  it('still guards against a double click right after a chunk was submitted', async () => {
    savePayoutSweep(stuckSweep(5))
    expect(payoutSweepInFlight()).toBe(true)
    const record = await startPayoutSweep({
      destination: 'jestoph@cash.app',
      balanceSats: 10_131,
      drain: true,
      adapter: adapter(),
    })
    expect(record.id).toBe('sweep-1798356060')
    expect(SUBMITTED_SWEEP_GUARD_SEC).toBe(120)
  })

  it('keeps blocking while a chunk is still pending or failed before submission', () => {
    const base = stuckSweep(60 * 60)
    savePayoutSweep({ ...base, chunks: [{ ...base.chunks[0], status: 'pending', swapId: undefined }] })
    expect(payoutSweepInFlight()).toBe(true)
    savePayoutSweep({ ...base, chunks: [{ ...base.chunks[0], status: 'failed', swapId: undefined }] })
    expect(payoutSweepInFlight()).toBe(true)
  })

  it('refreshes swap status from listSwaps and reconciles refunded, failed, and lapsed swaps', async () => {
    for (const status of ['refunded', 'failed', 'lapsed', 'expired', 'canceled']) {
      savePendingSwaps([])
      savePayoutSweep(stuckSweep(10))
      const listSwaps = vi.fn(async () => {
        upsertPendingSwap({
          id: 'swap-cashapp-15092',
          direction: 'out',
          amountSats: 15_092,
          status,
          createdAt: 1,
          updatedAt: 1,
        })
        return [{ id: 'swap-cashapp-15092', status }]
      })
      const record = await startPayoutSweep({
        destination: 'jestoph@cash.app',
        balanceSats: 10_131,
        drain: true,
        adapter: adapter({ listSwaps }),
      })
      expect(listSwaps).toHaveBeenCalled()
      expect(record.id).not.toBe('sweep-1798356060')
      expect(record.chunks.every((chunk) => chunk.status === 'pending')).toBe(true)
    }
  })

  it('marks a submitted chunk failed with a clear error when its swap was refunded', () => {
    savePayoutSweep(stuckSweep(10))
    upsertPendingSwap({
      id: 'swap-cashapp-15092',
      direction: 'out',
      amountSats: 15_092,
      status: 'refunded',
      createdAt: 1,
      updatedAt: 1,
    })
    const reconciled = reconcilePayoutSweep()
    expect(reconciled?.chunks[0]?.status).toBe('failed')
    expect(reconciled?.chunks[0]?.error).toMatch(/refunded/)
    expect(payoutSweepInFlight()).toBe(false)
  })

  it('settles a submitted chunk once the solver reports it paid', async () => {
    savePayoutSweep(stuckSweep(10))
    const listSwaps = vi.fn(async () => {
      upsertPendingSwap({
        id: 'swap-cashapp-15092',
        direction: 'out',
        amountSats: 15_092,
        status: 'claimed',
        createdAt: 1,
        updatedAt: 1,
      })
      return [{ id: 'swap-cashapp-15092', status: 'claimed' }]
    })
    await startPayoutSweep({ destination: 'jestoph@cash.app', balanceSats: 100, drain: true, adapter: adapter({ listSwaps }) })
    // Balance below the solver minimum keeps the reconciled (now settled) sweep instead of replacing it.
    expect(loadPayoutSweep()?.chunks[0]?.status).toBe('settled')
  })
})

describe('Lightning swaps list actions', () => {
  function renderPanel(swaps: Array<{ id: string; status: string; refundLocktime?: number }>) {
    for (const swap of swaps) {
      upsertPendingSwap({
        id: swap.id,
        direction: 'out',
        amountSats: 1_000,
        status: swap.status,
        refundLocktime: swap.refundLocktime,
        createdAt: 1,
        updatedAt: 1,
      })
    }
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
    render(
      <MemoryRouter>
        <ArkadeWalletPanel />
      </MemoryRouter>,
    )
  }

  it('hides Resume / refund on finished swaps and shows it on open ones', () => {
    renderPanel([
      { id: 'swap-claimed', status: 'claimed' },
      { id: 'swap-paid', status: 'paid' },
      { id: 'swap-settled', status: 'settled' },
      { id: 'swap-refunded', status: 'refunded' },
      { id: 'swap-funded', status: 'funded' },
      { id: 'swap-pending', status: 'pending' },
    ])
    expect(screen.getAllByRole('button', { name: 'Resume / refund' })).toHaveLength(2)
    for (const status of ['claimed', 'paid', 'settled', 'refunded', 'completed', 'lapsed']) {
      expect(isSwapResumable({ status })).toBe(false)
    }
    for (const status of ['funded', 'pending', 'recovering', 'refundable']) {
      expect(isSwapResumable({ status })).toBe(true)
    }
  })

  it('shows no Resume / refund button when every swap is finished', () => {
    renderPanel([
      { id: 'swap-claimed', status: 'claimed' },
      { id: 'swap-refunded', status: 'refunded' },
    ])
    expect(screen.queryByRole('button', { name: 'Resume / refund' })).toBeNull()
  })

  it('formats the refund locktime as a readable date instead of a raw Unix timestamp', () => {
    renderPanel([{ id: 'swap-funded', status: 'funded', refundLocktime: 1_799_627_765 }])
    expect(screen.queryByText('Refund locktime 1799627765')).toBeNull()
    const expected = new Date(1_799_627_765 * 1000).toLocaleString()
    expect(screen.getByText(`Refund locktime ${expected}`)).toBeTruthy()
  })
})

describe('swap error logging', () => {
  it('redacts invoices, Lightning Addresses, and wallet addresses from solver errors', () => {
    const invoice = 'lnbc150920n1pjqxyz' + 'q'.repeat(60)
    const text = sanitizeSwapLogText(
      `solver refused ${invoice} for jestoph@cash.app to ark1qqexampleaddress0123456789 and ${'ab'.repeat(32)}`,
    )
    expect(text).not.toContain(invoice)
    expect(text).not.toContain('jestoph@cash.app')
    expect(text).not.toContain('ark1qqexampleaddress0123456789')
    expect(text).not.toContain('ab'.repeat(32))
    expect(text).toContain('[invoice]')
    expect(text).toContain('[lightning-address]')
  })

  it('logs swap status transitions and payout failures to diagLog without invoices or addresses', async () => {
    setDiagEnabled(true)
    upsertPendingSwap({
      id: 'swap-log-1',
      direction: 'out',
      invoice: 'lnbc1' + 'q'.repeat(40),
      amountSats: 2_000,
      status: 'pending',
      createdAt: 1,
      updatedAt: 1,
    })
    savePayoutSweep({
      id: 'sweep-log',
      destination: 'jestoph@cash.app',
      drain: true,
      chunks: [{ id: 'sweep-log-1', receiveSats: 1_990, walletCostSats: 2_000, status: 'pending' }],
      createdAt: now(),
      updatedAt: now(),
    })
    await expect(
      runPayoutSweep({
        adapter: adapter({
          payLightning: async () => {
            throw new Error('solver rejected lnbc19900n1' + 'p'.repeat(50) + ' for jestoph@cash.app')
          },
        }),
        limits: DEFAULT_LIGHTNING_SOLVER_LIMITS,
        balanceSats: 2_000,
      }),
    ).rejects.toThrow()
    const entries = exportDiagnosticLog().entries
    const failure = entries.find((entry) => entry.event === 'payout-sweep-chunk' && entry.level === 'error')
    expect(failure).toBeTruthy()
    expect(failure?.category).toBe('arkade')
    const serialized = JSON.stringify(entries)
    expect(serialized).not.toContain('jestoph@cash.app')
    expect(serialized).not.toContain('p'.repeat(50))
    expect(serialized).not.toContain('lnbc1' + 'q'.repeat(40))
  })
})
