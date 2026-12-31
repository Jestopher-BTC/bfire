/**
 * @vitest-environment jsdom
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { collectLiveFundingShare } from '../../src/ark/liveTrade'
import { dropReservedMemoryForTests, ensureReservedCoinsReady, reservedV03Coins, resetReservedV03ForTests, setReservedV03Coins, setV03DeskLoaded, v03DeskLoaded } from '../../src/ark/v03Reserved'
import { currentV02TradesAwaitingLock } from '../../src/lib/v02AwaitingLock'
import { v03OpenWorkCount, setV03OpenTradeCount, v03OpenTradesMarked } from '../../src/lib/v03OpenTrades'
import { resetV03TradesQueryForTests, setV03TradesEnabled, v03TradesEnabled } from '../../src/lib/v03Trades'
import { v03WatcherUrl } from '../../src/lib/v03Watcher'
import type { TradeRecord } from '../../src/state/v03/record'

const storeTrades = vi.hoisted(() => ({ current: [] as TradeRecord[] }))

vi.mock('../../src/state/v03/store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/state/v03/store')>()
  return {
    ...actual,
    BrowserStore: class {
      trades = async () => storeTrades.current
    },
  }
})
import type { ManagedArkWallet } from '../../src/ark/wallet'
import type { StoredTrade } from '../../src/types'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')

const DAY = 24 * 60 * 60
const timeoutAt = Math.floor(Date.now() / 1000) + 14 * DAY
const later = new Date((timeoutAt + 10 * DAY) * 1000)
const coin = (txid: string, value: number) => ({
  txid: txid.repeat(64).slice(0, 64),
  vout: 0,
  value,
  expiresAt: later,
  forfeitTapLeafScript: [{ version: 0xc0, internalKey: new Uint8Array(32), merklePath: [] }, new Uint8Array([0x51, 0xc0])],
  tapTree: new Uint8Array([1]),
})

function wallet(vtxos: ReturnType<typeof coin>[]): ManagedArkWallet {
  return {
    getAddress: async () => 'ark1test',
    wallet: { getVtxos: async () => vtxos },
    renewCoinsExpiringBefore: vi.fn(),
  } as unknown as ManagedArkWallet
}

beforeEach(() => {
  localStorage.clear()
  resetReservedV03ForTests()
  resetV03TradesQueryForTests()
  setV03TradesEnabled(false)
  window.history.replaceState({}, '', '/')
  storeTrades.current = []
})

afterEach(() => {
  localStorage.clear()
  resetReservedV03ForTests()
  vi.unstubAllEnvs()
})

describe('package 6 review fixes', () => {
  it('S2 reads the current v0.2 trades and blocks a v0.3 coin pick', () => {
    const waiting = {
      id: 't1',
      demo: false,
      userRole: 'buyer',
      trade: { stage: 'accepted', sandbox: false },
      actors: {},
    } as StoredTrade
    localStorage.setItem('bfire:trades', JSON.stringify([waiting]))
    expect(currentV02TradesAwaitingLock()).toBe(true)
    localStorage.setItem('bfire:trades', JSON.stringify([]))
    expect(currentV02TradesAwaitingLock()).toBe(false)
    const browser = read('src/state/v03/browser.ts')
    expect(browser).toMatch(/async coins\(until\) \{\s*if \(currentV02TradesAwaitingLock\(\)\)/)
    expect(read('src/components/v03/runtime.tsx')).toMatch(/currentV02TradesAwaitingLock\(\)/)
    expect(read('src/components/v03/runtime.tsx')).not.toMatch(/v02Trades\.some/)
  })

  it('S3 uses one watcher URL per build and never sends Mutinynet to the mainnet watcher', () => {
    expect(v03WatcherUrl('bitcoin')).toBeUndefined()
    expect(v03WatcherUrl('mutinynet')).toBeUndefined()
    vi.stubEnv('VITE_V03_WATCHER_URL', 'https://bfire.org')
    expect(v03WatcherUrl('bitcoin')).toBe('https://bfire.org')
    expect(v03WatcherUrl('mutinynet')).toBeUndefined()
    vi.stubEnv('VITE_V03_WATCHER_URL', 'https://watch.mutinynet.example')
    expect(v03WatcherUrl('mutinynet')).toBe('https://watch.mutinynet.example')
    expect(read('src/components/v03/runtime.tsx')).not.toMatch(/https:\/\/bfire\.org/)
    expect(read('src/components/v03/runtime.tsx')).toMatch(/v03WatcherUrl\(\)/)
  })

  it('S4 ignores the query on mainnet, reads it once, and does not turn the beta back on', () => {
    window.history.replaceState({}, '', '/?v03Trades=1')
    resetV03TradesQueryForTests()
    expect(v03TradesEnabled()).toBe(false)
    setV03TradesEnabled(true)
    setV03TradesEnabled(false)
    expect(v03TradesEnabled()).toBe(false)
  })

  it('S4 reads the Mutinynet query once at startup', async () => {
    vi.stubEnv('VITE_ARKADE_NETWORK', 'mutinynet')
    vi.resetModules()
    window.history.replaceState({}, '', '/?v03Trades=1')
    const first = await import('../../src/lib/v03Trades')
    first.resetV03TradesQueryForTests()
    first.setV03TradesEnabled(false)
    expect(first.v03TradesEnabled()).toBe(true)
    first.setV03TradesEnabled(false)
    expect(first.v03TradesEnabled()).toBe(false)
  })

  it('S5 keeps the last reserved list until the store is read, then reads the store before a payment', async () => {
    const reserved = coin('a', 10_000)
    const free = coin('b', 20_000)
    setReservedV03Coins([`${reserved.txid}:0`])
    dropReservedMemoryForTests()
    expect(reservedV03Coins().size).toBe(0)
    const share = await collectLiveFundingShare({
      wallet: wallet([reserved, free]),
      role: 'buyer',
      amountSats: 10_000,
      pubkey: 'c'.repeat(64),
      operator: { dust: 330n } as never,
      timeoutAt,
    })
    expect(share.coins.map((item) => item.txid)).toEqual([free.txid])

    const user = '11'.repeat(32)
    localStorage.setItem('bfire:session', JSON.stringify({ pubkey: user }))
    setV03OpenTradeCount(user, 1)
    resetReservedV03ForTests()
    const { clearReservedV03Coins } = await import('../../src/ark/v03Reserved')
    clearReservedV03Coins()
    resetReservedV03ForTests()
    storeTrades.current = [{
      id: 'aa'.repeat(32),
      closed: false,
      attempts: [{ n: 1, coins: [{ txid: reserved.txid, vout: 0 }] }],
    } as TradeRecord]
    await ensureReservedCoinsReady()
    expect([...reservedV03Coins()]).toEqual([`${reserved.txid}:0`])
    expect(read('src/ark/liveTrade.ts')).toMatch(/await ensureReservedCoinsReady\(\)/)
    expect(read('src/ark/v03Spend.ts')).toMatch(/await ensureReservedCoinsReady\(\)/)
    expect(read('src/components/v03/runtime.tsx')).not.toMatch(/clearReservedV03Coins/)
  })

  it('S6 counts a restore as open work', () => {
    expect(v03OpenWorkCount(0, true)).toBe(1)
    expect(v03OpenWorkCount(2, false)).toBe(2)
    expect(v03OpenWorkCount(0, false)).toBe(0)
    setV03OpenTradeCount('user', v03OpenWorkCount(0, true))
    expect(v03OpenTradesMarked('user')).toBe(true)
    expect(read('src/components/v03/runtime.tsx')).toMatch(/v03OpenWorkCount/)
  })

  it('gives Lightning the original wallet when the desk is not loaded', () => {
    expect(v03DeskLoaded()).toBe(false)
    setV03DeskLoaded(false)
    const swap = read('src/ark/swap.ts')
    expect(swap).toMatch(/v03DeskLoaded\(\) \|\| reservedV03Coins\(\)\.size > 0 \? walletSpendableView\(input\.wallet\) : input\.wallet/)
  })

  it('writes down that settle and renew stay inside the same wallet', () => {
    const walletSrc = read('src/ark/wallet.ts')
    expect(walletSrc).toMatch(/settle\(\) and renewCoinsExpiringBefore skip coinsFreeForWallet/)
    expect(walletSrc).toMatch(/Same-wallet move: coinsFreeForWallet is not applied/)
  })
})
