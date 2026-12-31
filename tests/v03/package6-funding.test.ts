import { afterEach, describe, expect, it, vi } from 'vitest'
import { collectLiveFundingShare } from '../../src/ark/liveTrade'
import { clearReservedV03Coins, setReservedV03Coins } from '../../src/ark/v03Reserved'
import { fundingCoinFromVtxo, selectCoveringCoins } from '../../src/ark/funding'
import { serializeFundingCoin } from '../../src/ark/liveEscrow'
import { coinOutlivesDeadline } from '../../src/ark/coinLife'
import type { ManagedArkWallet } from '../../src/ark/wallet'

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

const collect = (vtxos: ReturnType<typeof coin>[]) =>
  collectLiveFundingShare({
    wallet: wallet(vtxos),
    role: 'buyer',
    amountSats: 10_000,
    pubkey: 'c'.repeat(64),
    operator: { dust: 330n } as never,
    timeoutAt,
  })

afterEach(() => {
  clearReservedV03Coins()
})

describe('package 6 reserved coins', () => {
  it('keeps v0.2 funding byte-for-byte the same when nothing is reserved', async () => {
    const vtxos = [coin('a', 10_000), coin('b', 20_000)]
    clearReservedV03Coins()
    const first = await collect(vtxos)
    setReservedV03Coins([])
    const second = await collect(vtxos)
    expect(JSON.stringify(second)).toBe(JSON.stringify(first))
    const expected = selectCoveringCoins(
      vtxos.filter((vtxo) => coinOutlivesDeadline(vtxo, timeoutAt)).map(fundingCoinFromVtxo),
      10_000,
      330,
    ).map(serializeFundingCoin)
    expect(first.coins).toEqual(expected)
    expect(first.coins.map((item) => item.txid[0])).toEqual(['a'])
  })

  it('does not let v0.2 funding spend a coin that v0.3 reserved', async () => {
    const reserved = coin('a', 10_000)
    const free = coin('b', 20_000)
    setReservedV03Coins([`${reserved.txid}:0`])
    const share = await collect([reserved, free])
    expect(share.coins.map((item) => item.txid)).toEqual([free.txid])
  })
})
