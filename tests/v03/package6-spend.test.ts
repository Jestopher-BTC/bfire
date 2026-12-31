/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IWallet } from '@arkade-os/sdk'
import { collectLiveFundingShare } from '../../src/ark/liveTrade'
import { runPayoutSweep, savePayoutSweep, type PayoutSweepRecord } from '../../src/ark/payoutSweep'
import { sendSpendable, walletSpendableView } from '../../src/ark/v03Spend'
import { clearReservedV03Coins, coinsFreeForWallet, setReservedV03Coins } from '../../src/ark/v03Reserved'
import { fundingCoinFromVtxo, selectCoveringCoins } from '../../src/ark/funding'
import { serializeFundingCoin } from '../../src/ark/liveEscrow'
import { coinOutlivesDeadline } from '../../src/ark/coinLife'
import type { ManagedArkWallet } from '../../src/ark/wallet'
import type { SwapAdapter } from '../../src/ark/swap'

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

function fakeWallet(vtxos: ReturnType<typeof coin>[]) {
  const send = vi.fn(async () => 'txid-send')
  const wallet = {
    send,
    getVtxos: vi.fn(async () => vtxos),
    getOperatorInfo: vi.fn(async () => ({ dust: 330n })),
  }
  return { wallet: wallet as unknown as IWallet, send, vtxos }
}

beforeEach(() => {
  localStorage.clear()
  clearReservedV03Coins()
})

afterEach(() => {
  clearReservedV03Coins()
  localStorage.clear()
})

describe('package 6 reserved coins on every spend path', () => {
  it('returns the same coin list when nothing is reserved', () => {
    const vtxos = [coin('a', 10_000), coin('b', 20_000)]
    expect(coinsFreeForWallet(vtxos)).toBe(vtxos)
  })

  it('keeps v0.2 funding byte-for-byte the same when nothing is reserved', async () => {
    const vtxos = [coin('a', 10_000), coin('b', 20_000)]
    const wallet = {
      getAddress: async () => 'ark1test',
      wallet: { getVtxos: async () => vtxos },
      renewCoinsExpiringBefore: vi.fn(),
    } as unknown as ManagedArkWallet
    const share = await collectLiveFundingShare({
      wallet,
      role: 'buyer',
      amountSats: 10_000,
      pubkey: 'c'.repeat(64),
      operator: { dust: 330n } as never,
      timeoutAt,
    })
    const expected = selectCoveringCoins(
      vtxos.filter((vtxo) => coinOutlivesDeadline(vtxo, timeoutAt)).map(fundingCoinFromVtxo),
      10_000,
      330,
    ).map(serializeFundingCoin)
    expect(share.coins).toEqual(expected)
  })

  it('keeps a wallet send byte-for-byte the same when nothing is reserved', async () => {
    const { wallet, send } = fakeWallet([coin('a', 10_000)])
    const args = { address: 'ark1dest', amount: 1_000 } as const
    await sendSpendable(wallet, args)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]).toEqual([args])
  })

  it('does not let a wallet send spend a reserved coin', async () => {
    const reserved = coin('a', 10_000)
    const free = coin('b', 20_000)
    setReservedV03Coins([`${reserved.txid}:0`])
    const { wallet, send } = fakeWallet([reserved, free])
    await sendSpendable(wallet, { address: 'ark1dest', amount: 1_000 })
    const params = send.mock.calls[0]?.[0] as { selectedVtxos: { txid: string }[] }
    expect(params.selectedVtxos.map((item) => item.txid)).toEqual([free.txid])
  })

  it('keeps a Lightning swap send byte-for-byte the same when nothing is reserved', async () => {
    const { wallet, send } = fakeWallet([coin('a', 10_000)])
    const view = walletSpendableView(wallet)
    const params = { recipients: [{ address: 'ark1swap', amount: 1_000 }], maxChangeFee: 0 }
    await view.send(params as never)
    expect(send.mock.calls[0]).toEqual([params])
    expect(await view.getVtxos()).toBe(await wallet.getVtxos())
  })

  it('does not let a Lightning swap spend a reserved coin', async () => {
    const reserved = coin('a', 10_000)
    const free = coin('b', 20_000)
    setReservedV03Coins([`${reserved.txid}:0`])
    const { wallet, send } = fakeWallet([reserved, free])
    const view = walletSpendableView(wallet)
    expect((await view.getVtxos()).map((item) => item.txid)).toEqual([free.txid])
    await view.send({ recipients: [{ address: 'ark1swap', amount: 1_000 }], maxChangeFee: 0 } as never)
    const params = send.mock.calls[0]?.[0] as { selectedVtxos: { txid: string }[] }
    expect(params.selectedVtxos.map((item) => item.txid)).toEqual([free.txid])
  })

  it('keeps a payout sweep byte-for-byte the same when nothing is reserved', async () => {
    const { wallet, send } = fakeWallet([coin('a', 50_000)])
    const view = walletSpendableView(wallet)
    const params = { recipients: [{ address: 'ark1swap', amount: 2_000 }], maxChangeFee: 0 }
    const adapter = {
      mode: 'live',
      network: 'mutinynet',
      receiveLightning: async () => { throw new Error('unused') },
      payLightning: async () => {
        await view.send(params as never)
        return { txid: 'swap-out', mode: 'live' as const, swapId: 'swap-out' }
      },
      listSwaps: async () => [],
      recoverSwap: async (id: string) => ({ id, status: 'pending' }),
      dispose: async () => {},
    } as SwapAdapter
    const record: PayoutSweepRecord = {
      id: 'sweep-1',
      destination: 'jesse@strike.me',
      drain: false,
      chunks: [{ id: 'c1', receiveSats: 2_000, walletCostSats: 2_010, status: 'pending' }],
      createdAt: 1,
      updatedAt: 1,
    }
    savePayoutSweep(record)
    await runPayoutSweep({ adapter, record })
    expect(send.mock.calls[0]).toEqual([params])
  })

  it('does not let a payout sweep spend a reserved coin', async () => {
    const reserved = coin('a', 10_000)
    const free = coin('b', 50_000)
    setReservedV03Coins([`${reserved.txid}:0`])
    const { wallet, send } = fakeWallet([reserved, free])
    const view = walletSpendableView(wallet)
    const adapter = {
      mode: 'live',
      network: 'mutinynet',
      receiveLightning: async () => { throw new Error('unused') },
      payLightning: async () => {
        await view.send({ recipients: [{ address: 'ark1swap', amount: 2_000 }], maxChangeFee: 0 } as never)
        return { txid: 'swap-out', mode: 'live' as const, swapId: 'swap-out' }
      },
      listSwaps: async () => [],
      recoverSwap: async (id: string) => ({ id, status: 'pending' }),
      dispose: async () => {},
    } as SwapAdapter
    const record: PayoutSweepRecord = {
      id: 'sweep-2',
      destination: 'jesse@strike.me',
      drain: false,
      chunks: [{ id: 'c1', receiveSats: 2_000, walletCostSats: 2_010, status: 'pending' }],
      createdAt: 1,
      updatedAt: 1,
    }
    savePayoutSweep(record)
    await runPayoutSweep({ adapter, record })
    const params = send.mock.calls[0]?.[0] as { selectedVtxos: { txid: string }[] }
    expect(params.selectedVtxos.map((item) => item.txid)).toEqual([free.txid])
  })
})
