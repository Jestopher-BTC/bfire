import { beforeAll, describe, expect, it } from 'vitest'
import type { RestIndexerProvider } from '@arkade-os/sdk'
import { buildLiveSettlePayload } from '../src/ark/liveTrade'
import { decodePsbt } from '../src/ark/offchain'
import { escrowCheckFor, escrowNeedsCheck, verifyLiveFunding, verifyLiveSettlement } from '../src/ark/verifyLive'
import type { SettlementWrapPayload } from '../src/ark/settlement'
import type { StoredTrade } from '../src/types'
import { BOND, PRICE, lockedLiveTrade, type LockedLiveTrade } from './helpers/lockedLiveTrade'

const TOTAL = PRICE + 2 * BOND
let trade: LockedLiveTrade
let closePsbt: string
let closeTxid: string

beforeAll(async () => {
  trade = await lockedLiveTrade({ shipped: true })
  const payload = await buildLiveSettlePayload({
    context: trade.context,
    action: 'close',
    coinTxid: trade.fundingTxid,
    buyerSecretHex: trade.buyer.arkSecretHex,
    sellerSecretHex: trade.seller.arkSecretHex,
  })
  closePsbt = String(payload.settleArkTxPsbt)
  closeTxid = decodePsbt(closePsbt).id
})

function indexer(coin: Record<string, unknown> | null, txs: string[] = []) {
  const scripts: string[] = []
  const base = {
    txid: trade.fundingTxid,
    vout: 0,
    value: TOTAL,
    script: trade.context.escrow.pkScriptHex,
    createdAt: new Date(),
    status: { confirmed: false },
    isUnrolled: false,
  }
  return {
    scripts,
    getVtxos: async (opts: { scripts?: string[] }) => {
      scripts.push(...(opts.scripts ?? []))
      return { vtxos: coin ? [{ ...base, ...coin }] : [] }
    },
    getVirtualTxs: async () => ({ txs }),
  } as unknown as Pick<RestIndexerProvider, 'getVtxos' | 'getVirtualTxs'> & { scripts: string[] }
}

const fund = (stored: StoredTrade, source: ReturnType<typeof indexer>) =>
  verifyLiveFunding({ stored, network: 'bitcoin', operator: trade.operator, indexer: source })

function withFinalize(body: Record<string, unknown>): StoredTrade {
  const stored = trade.stored('seller')
  return {
    ...stored,
    events: stored.events!.map((event) =>
      event.envelope.type === 'trade.fund_finalize'
        ? { ...event, envelope: { ...event.envelope, body: { ...event.envelope.body, ...body } } }
        : event,
    ),
  }
}

describe('escrow funding check', () => {
  it('passes only when the operator shows the full unspent amount at the locally derived escrow', async () => {
    const source = indexer({})
    expect(await fund(trade.stored('seller'), source)).toEqual({ status: 'verified' })
    expect(source.scripts).toEqual([trade.context.escrow.pkScriptHex])
  })

  it('stays pending when the buyer names a transaction that does not exist', async () => {
    expect((await fund(trade.stored('seller'), indexer(null))).status).toBe('pending')
    expect((await fund(withFinalize({ fundingTxid: 'ee'.repeat(32) }), indexer({}))).status).toBe('pending')
  })

  it('stays pending when the escrow holds less than the agreed total', async () => {
    expect((await fund(trade.stored('seller'), indexer({ value: TOTAL - 1 }))).status).toBe('pending')
  })

  it('rejects a missing txid, a changed deadline, and a spent escrow', async () => {
    expect((await fund(withFinalize({ fundingTxid: undefined }), indexer({}))).status).toBe('rejected')
    const stored = trade.stored('seller')
    const early = { ...stored, trade: { ...stored.trade, timeoutAt: stored.trade.timeoutAt! - 3_600 } }
    expect((await fund(early, indexer({}))).status).toBe('rejected')
    expect((await fund(stored, indexer({ spentBy: 'aa'.repeat(32) }))).status).toBe('rejected')
  })

  it('stays pending, never verified, when the operator is unreachable', async () => {
    const down = { getVtxos: async () => Promise.reject(new Error('offline')), getVirtualTxs: async () => ({ txs: [] }) }
    expect((await fund(trade.stored('seller'), down as never)).status).toBe('pending')
  })

  it('blocks a live handoff until a check passes for the current funding txid', () => {
    const stored = trade.stored('seller')
    expect(escrowNeedsCheck(stored)).toBe(true)
    const checked = { ...stored, escrowCheck: escrowCheckFor(stored, { status: 'verified' }) }
    expect(escrowNeedsCheck(checked)).toBe(false)
    expect(escrowNeedsCheck({ ...checked, escrowCheck: { ...checked.escrowCheck, fundingTxid: 'other' } })).toBe(true)
    expect(escrowNeedsCheck({ ...stored, demo: true })).toBe(false)
  })
})

describe('settlement completion check', () => {
  const complete = (over: Partial<SettlementWrapPayload> = {}): SettlementWrapPayload => ({
    bf: '0.2',
    kind: 'ark.settle',
    type: 'complete',
    tradeId: 'trade_locked_live',
    action: 'close',
    initiatorRole: 'buyer',
    outputs: [],
    arkTxPsbt: '',
    checkpointPsbts: [],
    arkTxid: closeTxid,
    ...over,
  })
  const check = (payload: SettlementWrapPayload, source: ReturnType<typeof indexer>) =>
    verifyLiveSettlement({
      stored: trade.stored('buyer'),
      complete: payload,
      network: 'bitcoin',
      operator: trade.operator,
      indexer: source,
    })
  const spent = { spentBy: 'aa'.repeat(32) }

  it('passes when the escrow is spent by a transaction that pays the agreed amounts', async () => {
    expect(await check(complete(), indexer({ ...spent, arkTxId: closeTxid }, [closePsbt]))).toEqual({ status: 'verified' })
  })

  it('does not pass while the escrow is still locked', async () => {
    expect((await check(complete(), indexer({}, [closePsbt]))).status).toBe('pending')
  })

  it('rejects the wrong payout, the wrong transaction, and an invalid txid', async () => {
    expect((await check(complete({ action: 'cancel' }), indexer(spent, [closePsbt]))).status).toBe('rejected')
    expect((await check(complete(), indexer({ ...spent, arkTxId: 'cc'.repeat(32) }, [closePsbt]))).status).toBe('rejected')
    expect((await check(complete({ arkTxid: 'close-txid' }), indexer(spent))).status).toBe('rejected')
    expect((await check(complete({ action: 'partial' }), indexer(spent, [closePsbt]))).status).toBe('rejected')
  })
})
