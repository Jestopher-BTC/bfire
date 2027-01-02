import { describe, expect, it } from 'vitest'
import { lockAmounts } from '../src/ark/bondEscrow1/transactions'
import {
  contributionOf,
  escrowFromRecords,
  groupHistoryByTrade,
  loadHistoryView,
  saveHistoryView,
  mergeWalletHistory,
  tradeNetSats,
  type WalletHistoryTx,
} from '../src/lib/walletHistory'
import type { TradeRecord } from '../src/state/v03/record'
import type { Agreement } from '../src/protocol/v03/types'

const LOCK = '11'.repeat(32)
const SETTLE = '22'.repeat(32)
const OTHER = '33'.repeat(32)
const COIN = '44'.repeat(32)

const terms = {
  bf: '0.3',
  offer: 'aa'.repeat(32),
  listing: { id: 'bb'.repeat(32), address: '30402:' + 'bb'.repeat(32) + ':oak' },
  price: 10_000,
  contract: 'bond-escrow-arkade/1',
  params: {
    network: 'mutinynet',
    operator: 'https://mutinynet.arkade.sh',
    operatorKey: 'cc'.repeat(32),
    exitDelay: 605184,
    buyerDeposit: 10_000,
    sellerDeposit: 10_000,
    deadline: 2_000_000_000,
    advance: 0,
    fallback: 'tark1fallback',
  },
  buyer: { key: 'dd'.repeat(32), contract: { key: 'ee'.repeat(32), payout: 'tark1buyer' } },
  seller: { key: 'ff'.repeat(32), contract: { key: '99'.repeat(32), payout: 'tark1seller' } },
  ext: {},
} as unknown as Agreement

function record(partial: Partial<TradeRecord> = {}): TradeRecord {
  return {
    v: 1,
    id: 'ab'.repeat(32),
    role: 'buyer',
    peer: 'ff'.repeat(32),
    relays: ['wss://relay.primal.net'],
    tradeKeyName: 'trade',
    contractKeyName: 'contract',
    listing: { tags: [['title', 'Ox']] },
    sent: [],
    received: [],
    lockApproved: true,
    terms,
    attempts: [{ n: 1, coins: [{ txid: COIN, vout: 0, value: 20_000, script: '', forfeitTapLeafScript: '', proofTapLeafScript: '' } as never], txid: LOCK, signedAt: 1_700_000_000 }],
    fallbacks: {},
    place: { kind: 'locked', agreementHash: '00'.repeat(32), txid: LOCK },
    fees: {},
    lookAt: 0,
    slowAt: 0,
    ...partial,
  }
}

function tx(partial: Partial<WalletHistoryTx> & Pick<WalletHistoryTx, 'type' | 'amount'>): WalletHistoryTx {
  return {
    key: { boardingTxid: '', commitmentTxid: '', arkTxid: OTHER },
    settled: true,
    createdAt: 1_700_000_100_000,
    tag: 'offchain',
    ...partial,
  }
}

describe('wallet history merge', () => {
  it('matches a wallet send to a trade lock and keeps the split for this device', () => {
    const rows = mergeWalletHistory({
      walletTxs: [tx({ type: 'SENT', amount: 20_000, key: { boardingTxid: '', commitmentTxid: '', arkTxid: LOCK } })],
      records: [record()],
      tradeLabels: true,
      network: 'mutinynet',
      swaps: [],
    })
    const lock = rows.find((row) => row.kind === 'lock')
    expect(lock?.label).toBe('Locked in trade: Ox')
    expect(lock?.signedSats).toBe(-20_000)
    expect(lock?.status).toBe('In escrow')
    expect(lock?.tradePath).toBe(`/v03/${'ab'.repeat(32)}`)
    expect(lock?.split).toEqual({ price: 10_000, deposit: 10_000 })
    expect(contributionOf(record())).toBe(lockAmounts(terms).buyer)
  })

  it('still shows an unmatched wallet receive with a generic label', () => {
    const rows = mergeWalletHistory({
      walletTxs: [tx({ type: 'RECEIVED', amount: 5_000, tag: 'boarding', key: { boardingTxid: OTHER, commitmentTxid: '', arkTxid: '' } })],
      records: [record()],
      tradeLabels: true,
      network: 'bitcoin',
      swaps: [],
    })
    expect(rows.some((row) => row.txid === OTHER && row.label === 'Received onchain' && row.signedSats === 5_000)).toBe(true)
    expect(rows.every((row) => row.label !== undefined)).toBe(true)
  })

  it('restores trade context from local records when the wallet row matches the lock txid', () => {
    const restored = record({ restored: true, place: { kind: 'settled', agreementHash: '00'.repeat(32), txid: SETTLE, allocation: { buyer: 20_000, seller: 0 } } })
    const rows = mergeWalletHistory({
      walletTxs: [
        tx({ type: 'SENT', amount: 20_000, createdAt: 1_700_000_000_000, key: { boardingTxid: '', commitmentTxid: '', arkTxid: LOCK } }),
        tx({ type: 'RECEIVED', amount: 10_000, createdAt: 1_700_000_200_000, key: { boardingTxid: '', commitmentTxid: '', arkTxid: SETTLE } }),
      ],
      records: [restored],
      tradeLabels: true,
      network: 'mutinynet',
      swaps: [],
    })
    expect(rows.find((row) => row.txid === LOCK)?.label).toBe('Locked in trade: Ox')
    expect(rows.find((row) => row.txid === SETTLE)?.label).toBe('Refund')
    expect(escrowFromRecords({ records: [restored] }).sats).toBe(0)
  })

  it('adds a trade lock from the restored record when the wallet has not shown that tx yet', () => {
    const rows = mergeWalletHistory({
      walletTxs: [],
      records: [record({ restored: true })],
      tradeLabels: true,
      network: 'mutinynet',
      swaps: [],
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.label).toBe('Locked in trade: Ox')
    expect(rows[0]?.signedSats).toBe(-20_000)
  })

  it('uses generic labels when trade labels are off, and never drops the wallet row', () => {
    const rows = mergeWalletHistory({
      walletTxs: [tx({ type: 'SENT', amount: 20_000, key: { boardingTxid: '', commitmentTxid: '', arkTxid: LOCK } })],
      records: [record()],
      tradeLabels: false,
      network: 'mutinynet',
      swaps: [],
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.label).toBe('Sent')
    expect(rows[0]?.tradePath).toBeUndefined()
  })

  it('marks a paired batch send and receive as a zero-net refresh', () => {
    const rows = mergeWalletHistory({
      walletTxs: [
        tx({ type: 'SENT', amount: 8_000, createdAt: 1_700_000_000_000, tag: 'batch', key: { boardingTxid: '', commitmentTxid: OTHER, arkTxid: '' } }),
        tx({ type: 'RECEIVED', amount: 8_000, createdAt: 1_700_000_001_000, tag: 'batch', key: { boardingTxid: '', commitmentTxid: SETTLE, arkTxid: '' } }),
      ],
      records: [],
      tradeLabels: false,
      network: 'bitcoin',
      swaps: [],
    })
    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.refresh && row.signedSats === 0 && row.label === 'Arkade refresh')).toBe(true)
  })

  it('groups matched rows by trade id and leaves a same-amount receive in other activity', () => {
    const first = record({ id: 'a1'.repeat(32), listing: { tags: [['title', '8bit Keyboard']] } })
    const secondLock = '55'.repeat(32)
    const second = record({
      id: 'b2'.repeat(32),
      role: 'seller',
      listing: { tags: [['title', '8bit Keyboard']] },
      attempts: [{ n: 1, coins: [], txid: secondLock, signedAt: 1_700_000_400 }],
      place: { kind: 'settled', agreementHash: '00'.repeat(32), txid: SETTLE, allocation: { buyer: 10_000, seller: 10_000 } },
    })
    const rows = mergeWalletHistory({
      walletTxs: [
        tx({ type: 'SENT', amount: 20_000, createdAt: 1_700_000_000_000, key: { boardingTxid: '', commitmentTxid: '', arkTxid: LOCK } }),
        tx({ type: 'SENT', amount: 10_000, createdAt: 1_700_000_400_000, key: { boardingTxid: '', commitmentTxid: '', arkTxid: secondLock } }),
        tx({ type: 'RECEIVED', amount: 10_000, createdAt: 1_700_000_500_000, key: { boardingTxid: '', commitmentTxid: '', arkTxid: SETTLE } }),
        tx({ type: 'RECEIVED', amount: 20_000, createdAt: 1_700_000_600_000, key: { boardingTxid: '', commitmentTxid: '', arkTxid: OTHER } }),
      ],
      records: [first, second],
      tradeLabels: true,
      network: 'mutinynet',
      swaps: [],
    })
    const grouped = groupHistoryByTrade({ rows, records: [first, second] })
    expect(grouped.trades.map((card) => card.tradeId)).toEqual([first.id, second.id])
    expect(grouped.trades[0]?.status).toBe('Open')
    expect(grouped.trades[0]?.open).toBe(true)
    expect(grouped.trades[0]?.roleLabel).toBe('Bought')
    expect(grouped.trades[1]?.status).toBe('Split')
    expect(grouped.trades[1]?.open).toBe(false)
    expect(grouped.trades[1]?.roleLabel).toBe('Sold')
    expect(grouped.trades[1]?.rows.map((row) => row.kind)).toEqual(['lock', 'split'])
    expect(grouped.trades[1]?.netSats).toBe(tradeNetSats(grouped.trades[1]!.rows))
    expect(grouped.other).toHaveLength(1)
    expect(grouped.other[0]?.txid).toBe(OTHER)
    expect(grouped.other[0]?.tradeId).toBeUndefined()
    expect(grouped.other[0]?.label).toBe('Received')
    const ids = [...grouped.trades.flatMap((card) => card.rows), ...grouped.other].map((row) => row.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('puts open trades before newer settled trades', () => {
    const open = record({ id: 'c3'.repeat(32) })
    const settledLock = '66'.repeat(32)
    const settled = record({
      id: 'd4'.repeat(32),
      listing: { tags: [['title', 'Lamp']] },
      attempts: [{ n: 1, coins: [], txid: settledLock, signedAt: 1_700_000_100 }],
      place: { kind: 'settled', agreementHash: '00'.repeat(32), txid: SETTLE, allocation: { buyer: 20_000, seller: 0 } },
    })
    const rows = mergeWalletHistory({
      walletTxs: [
        tx({ type: 'SENT', amount: 20_000, createdAt: 1_700_000_000_000, key: { boardingTxid: '', commitmentTxid: '', arkTxid: LOCK } }),
        tx({ type: 'SENT', amount: 20_000, createdAt: 1_700_000_100_000, key: { boardingTxid: '', commitmentTxid: '', arkTxid: settledLock } }),
        tx({ type: 'RECEIVED', amount: 20_000, createdAt: 1_800_000_000_000, key: { boardingTxid: '', commitmentTxid: '', arkTxid: SETTLE } }),
      ],
      records: [open, settled],
      tradeLabels: true,
      network: 'mutinynet',
      swaps: [],
    })
    const grouped = groupHistoryByTrade({ rows, records: [open, settled] })
    expect(grouped.trades.map((card) => card.status)).toEqual(['Open', 'Refunded'])
    expect(grouped.trades[1]?.netSats).toBe(0)
  })

  it('defaults the history layout to by trade and remembers chronological', () => {
    const memory = new Map<string, string>()
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => void memory.set(key, value),
      removeItem: (key: string) => void memory.delete(key),
    }
    Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })
    expect(loadHistoryView()).toBe('trade')
    saveHistoryView('chrono')
    expect(loadHistoryView()).toBe('chrono')
    expect(storage.getItem('bfire:walletHistoryView')).toBe('"chrono"')
  })

  it('counts in-escrow from this device contribution on open locked records', () => {
    const buyer = escrowFromRecords({ records: [record()] })
    expect(buyer.sats).toBe(20_000)
    const seller = escrowFromRecords({ records: [record({ role: 'seller' })] })
    expect(seller.sats).toBe(10_000)
  })
})
