/** The Bitcoin fee wallet of the app. Test keys only. */
import { OnchainWallet, SingleKey } from '@arkade-os/sdk'
import { describe, expect, it } from 'vitest'
import { AppFeeWallet } from '../../src/state/v03/feeWallet'
import { COPY_KEY_NAME, FEE_KEY_NAME, KeyRing } from '../../src/state/v03/keys'
import { Desk } from '../../src/state/v03/desk'
import { MemoryStore } from '../../src/state/v03/store'
import { PROFILES } from './world'

const provider = (coins: { value: number; confirmed: boolean }[] = []) => ({
  getCoins: async () => coins.map((coin, index) => ({
    txid: `${index}`.padStart(64, '0'), vout: 0, value: coin.value, status: { confirmed: coin.confirmed },
  })),
  getFeeRate: async () => 2,
  getTxStatus: async () => ({ confirmed: false as const }),
  broadcastTransaction: async () => '00'.repeat(32),
  send: async () => '11'.repeat(32),
})

describe('fee wallet', () => {
  it('takes its key from the seed, and a restore finds the same address', async () => {
    const first = await AppFeeWallet.open(new KeyRing('11'.repeat(32)), 'mutinynet', provider() as never)
    const again = await AppFeeWallet.open(new KeyRing('11'.repeat(32)), 'mutinynet', provider() as never)
    const other = await AppFeeWallet.open(new KeyRing('22'.repeat(32)), 'mutinynet', provider() as never)
    const trade = await AppFeeWallet.open(new KeyRing('11'.repeat(32)), 'mutinynet', provider() as never)
    const keys = new KeyRing('11'.repeat(32))
    const fromFee = await OnchainWallet.create(SingleKey.fromHex(keys.secretHex(FEE_KEY_NAME)), 'mutinynet', provider() as never)
    const fromCopy = await OnchainWallet.create(SingleKey.fromHex(keys.secretHex(COPY_KEY_NAME)), 'mutinynet', provider() as never)
    expect(first.address).toBe(again.address)
    expect(first.address).toBe(fromFee.address)
    expect(first.address).not.toBe(fromCopy.address)
    expect(first.address).not.toBe(other.address)
    expect(keys.secretHex(FEE_KEY_NAME)).not.toBe(keys.secretHex('contract/x'))
    expect(trade.address).toBe(first.address)
  })

  it('shows the address and splits confirmed coins from the rest', async () => {
    const wallet = await AppFeeWallet.open(new KeyRing('11'.repeat(32)), 'mutinynet', provider([
      { value: 8_000, confirmed: true },
      { value: 3_000, confirmed: false },
    ]) as never)
    expect(await wallet.coins()).toEqual({ address: wallet.address, balance: 11_000, confirmed: 8_000 })
  })

  it('sends coins only when the user asks', async () => {
    let sent = 0
    let bumped = 0
    const fees = {
      bumpAnchor: async (hex: string) => { bumped++; return [hex, hex] as [string, string] },
      coins: async () => ({ address: 'tb1qfee', balance: 20_000, confirmed: 20_000 }),
      sendAll: async (address: string) => { sent++; return address },
    }
    const desk = new Desk({
      store: new MemoryStore(), keys: new KeyRing('11'.repeat(32)), network: 'mutinynet', profiles: PROFILES,
      wallet: { identity: { sign: async () => { throw new Error('no') } } as never, address: async () => 'x', coins: async () => [] },
      service: () => ({}) as never, publish: async () => {},
      exit: { indexer: {} as never, bitcoin: provider() as never, fees },
    })
    await desk.tick()
    expect(await desk.canDefend()).toBe(true)
    expect(sent).toBe(0)
    expect(bumped).toBe(0)
    await desk.sendFeeCoins('tb1quser')
    expect(sent).toBe(1)
    expect(bumped).toBe(0)
  })

  it('cannot defend with an empty wallet, or with coins that are not confirmed', async () => {
    const empty = await AppFeeWallet.open(new KeyRing('11'.repeat(32)), 'mutinynet', provider() as never)
    const pending = await AppFeeWallet.open(new KeyRing('11'.repeat(32)), 'mutinynet', provider([{ value: 9_000, confirmed: false }]) as never)
    const desk = (fees: AppFeeWallet) => new Desk({
      store: new MemoryStore(), keys: new KeyRing('11'.repeat(32)), network: 'mutinynet', profiles: PROFILES,
      wallet: { identity: { sign: async () => { throw new Error('no') } } as never, address: async () => 'x', coins: async () => [] },
      service: () => ({}) as never, publish: async () => {},
      exit: { indexer: {} as never, bitcoin: provider() as never, fees },
    })
    expect(await desk(empty).canDefend()).toBe(false)
    expect(await desk(pending).canDefend()).toBe(false)
    expect(await desk(pending).feeWallet()).toMatchObject({ balance: 9_000, confirmed: 0 })
  })
})
