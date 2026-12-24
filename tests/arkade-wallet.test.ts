import { describe, expect, it, vi } from 'vitest'
import { availableBalanceSats, validateArkadeSend } from '../src/ark/wallet'
import { sumUnspentVtxoSats } from '../src/ark/escrow'

describe('Arkade send validation', () => {
  it('rejects a mainnet prefix on mutinynet and amounts below the network minimum', () => {
    expect(() => validateArkadeSend({ address: 'ark1qqexample', amount: 10 }, 'mutinynet')).toThrow(/tark1/)
    expect(() => validateArkadeSend({ address: 'tark1qqexample', amount: 0 }, 'mutinynet')).toThrow(/positive/)
    expect(() => validateArkadeSend({ address: 'ark1qqexample', amount: 329 }, 'bitcoin')).toThrow(/330/)
  })

  it('accepts the configured prefix at the network minimum', () => {
    expect(() => validateArkadeSend({ address: 'tark1qqexample', amount: 1 }, 'mutinynet')).not.toThrow()
    expect(() => validateArkadeSend({ address: 'ark1qqexample', amount: 330 }, 'bitcoin')).not.toThrow()
  })
})

describe('Arkade balance mapping', () => {
  it('reads available as the primary wallet balance', () => {
    expect(availableBalanceSats({ available: 42 })).toBe(42)
    expect(availableBalanceSats({ available: 0 })).toBe(0)
  })

  it('sums unspent escrow virtual outputs and skips spent or swept coins', () => {
    const total = sumUnspentVtxoSats([
      { value: 100, isSpent: false, isSwept: false, isUnrolled: false, createdAt: new Date(), script: '51', status: { confirmed: false }, txid: 'a', vout: 0 },
      { value: 50, isSpent: true, isSwept: false, isUnrolled: false, createdAt: new Date(), script: '51', status: { confirmed: false }, txid: 'b', vout: 0 },
      { value: 25, isSpent: false, isSwept: true, isUnrolled: false, createdAt: new Date(), script: '51', status: { confirmed: false }, txid: 'c', vout: 0 },
      { value: 10, isSpent: false, isSwept: false, isUnrolled: false, createdAt: new Date(), script: '51', status: { confirmed: false }, txid: 'd', vout: 1 },
    ])
    expect(total).toBe(110)
  })
})

describe('mocked escrow indexer', () => {
  it('asks the indexer for the escrow script and sums unspent vtxos', async () => {
    const getVtxos = vi.fn(async () => ({
      vtxos: [
        {
          txid: 'aa',
          vout: 0,
          value: 700,
          script: '5120aa',
          createdAt: new Date(),
          isUnrolled: false,
          isSpent: false,
          isSwept: false,
          isPreconfirmed: true,
          spentBy: '',
          commitmentTxIds: [],
          status: { confirmed: false },
        },
        {
          txid: 'bb',
          vout: 1,
          value: 300,
          script: '5120aa',
          createdAt: new Date(),
          isUnrolled: false,
          isSpent: true,
          isSwept: false,
          isPreconfirmed: false,
          spentBy: 'cc',
          commitmentTxIds: [],
          status: { confirmed: true },
        },
      ],
    }))

    const { getEscrowBalance } = await import('../src/ark/escrow')
    const balance = await getEscrowBalance('5120aa', 'https://mutinynet.arkade.sh', { getVtxos })
    expect(getVtxos).toHaveBeenCalled()
    expect(balance.availableSats).toBe(700)
    expect(balance.vtxoCount).toBe(1)
  })
})
