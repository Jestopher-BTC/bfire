/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import {
  planPartialPayoutFromQuotes,
  sizeExactDrainFromQuotes,
  sizePartialPayoutFromQuotes,
  stepDownReceiveForBudget,
} from '../src/ark/partialPayout'
import { DEFAULT_LIGHTNING_SOLVER_LIMITS, isLiquidityFailure } from '../src/ark/solverLimits'
import { isInvoiceExpiredFailure, SOLVER_EXPIRY_HINT, solverExpiryErrorMessage } from '../src/ark/invoiceExpiry'
import { runPayoutSweep, savePayoutSweep, startPayoutSweep, type PayoutSweepRecord } from '../src/ark/payoutSweep'
import type { SwapAdapter } from '../src/ark/swap'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { resetTradeWriteLocksForTests, withTradeWriteLock } from '../src/protocol/tradeWriteLock'
import { committedFundingShare, fundingShareBody, latestFundingShare } from '../src/ark/liveEscrow'
import { exportProtocolSyncLog, protocolSyncLogContainsSecrets } from '../src/lib/protocolSyncLog'
import type { StoredTrade } from '../src/types'

const listing = sampleListings()[0]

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

function liveFee(receiveSats: number): number {
  if (receiveSats >= 1991) return 11
  if (receiveSats >= 335) return 10
  return 0
}

async function liveQuote(receiveSats: number) {
  const feeSats = liveFee(receiveSats)
  return { receiveSats, feeSats, walletCostSats: receiveSats + feeSats }
}

function mockAdapter(overrides: Partial<SwapAdapter> = {}): SwapAdapter {
  return {
    mode: 'mock',
    network: 'bitcoin',
    receiveLightning: async () => {
      throw new Error('unused')
    },
    payLightning: async () => ({ txid: 'swap-paid', mode: 'mock', swapId: 'swap-paid' }),
    quotePayLightning: async (_dest, amountSats) => {
      const quoted = await liveQuote(amountSats ?? 0)
      return {
        destination: 'buyer@wallet.com',
        invoice: 'lnbc1',
        receiveSats: quoted.receiveSats,
        walletCostSats: quoted.walletCostSats,
        feeSats: quoted.feeSats,
      }
    },
    listSwaps: async () => [{ id: 'swap-paid', status: 'paid', amountSats: 1990 }],
    recoverSwap: async (id) => ({ id, status: 'paid' }),
    dispose: async () => undefined,
    ...overrides,
  }
}

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function practiceTrade(tradeId: string): StoredTrade {
  const buyer = keys()
  const seller = keys()
  return createOfferTrade({
    listing: { ...listing, pubkey: seller.pubkey, tradePubkey: seller.pubkey },
    tradeId,
    session: null,
    demo: false,
    userRole: 'buyer',
    actors: {
      buyerSecret: buyer.secret,
      sellerSecret: seller.secret,
      buyerPubkey: buyer.pubkey,
      sellerPubkey: seller.pubkey,
      buyerArkSecret: bytesToHex(generateSecretKey()),
      sellerArkSecret: bytesToHex(generateSecretKey()),
      buyerArkPk: getPublicKey(generateSecretKey()),
      sellerArkPk: getPublicKey(generateSecretKey()),
      buyerTradePubkey: buyer.pubkey,
      sellerTradePubkey: seller.pubkey,
      buyerTradeSecret: buyer.secret,
      sellerTradeSecret: seller.secret,
    },
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true })
  resetTradeWriteLocksForTests()
  savePayoutSweep(null)
})

afterEach(() => {
  savePayoutSweep(null)
  resetTradeWriteLocksForTests()
})

describe('live-quote exact-drain sizing and retry step-down', () => {
  it('sizes a 2,000-sat wallet from a 10-sat live fee to a 1,990 exact drain with 0 change', async () => {
    const drain = await sizeExactDrainFromQuotes({
      balanceSats: 2_000,
      quote: liveQuote,
      limits: DEFAULT_LIGHTNING_SOLVER_LIMITS,
      dustSats: 330,
    })
    expect(drain.receiveSats).toBe(1_990)
    expect(drain.walletCostSats).toBe(2_000)
    expect(drain.leftoverSats).toBe(0)
    expect(drain.exact).toBe(true)
  })

  it('keeps a user-entered 1,990 partial amount that already drains cleanly under the live quote', async () => {
    const partial = await sizePartialPayoutFromQuotes({
      balanceSats: 2_000,
      requestedReceiveSats: 1_990,
      quote: liveQuote,
      limits: DEFAULT_LIGHTNING_SOLVER_LIMITS,
      dustSats: 330,
    })
    expect(partial.receiveSats).toBe(1_990)
    expect(partial.walletCostSats).toBe(2_000)
    expect(partial.leftoverSats).toBe(0)
  })

  it('steps Retry down after an insufficient-balance failure instead of repeating the same amount', async () => {
    const adapter = mockAdapter({
      payLightning: async (_dest, amountSats) => {
        if ((amountSats ?? 0) > 1_990) throw new Error('InsufficientFunds: wallet balance exceeded')
        return { txid: 'swap-paid', mode: 'mock', swapId: 'swap-paid' }
      },
    })
    const record: PayoutSweepRecord = {
      id: 'sweep-retry',
      destination: 'buyer@wallet.com',
      drain: true,
      chunks: [
        {
          id: 'sweep-retry-1',
          receiveSats: 1_993,
          walletCostSats: 2_004,
          status: 'failed',
          error: 'InsufficientFunds: wallet balance exceeded',
        },
      ],
      createdAt: 1,
      updatedAt: 1,
    }
    savePayoutSweep(record)
    const retried = await startPayoutSweep({
      destination: 'buyer@wallet.com',
      balanceSats: 2_000,
      drain: true,
      limits: DEFAULT_LIGHTNING_SOLVER_LIMITS,
      dustSats: 330,
      adapter,
      retryFailed: true,
    })
    expect(retried.chunks[0]?.receiveSats).toBeLessThan(1_993)
    expect(retried.chunks[0]?.receiveSats).toBeGreaterThanOrEqual(335)
    const finished = await runPayoutSweep({ adapter, record: retried, limits: DEFAULT_LIGHTNING_SOLVER_LIMITS, balanceSats: 2_000 })
    expect(finished.chunks[0]?.receiveSats).toBeLessThanOrEqual(1_990)
    expect(stepDownReceiveForBudget({ receiveSats: 1_993, balanceSats: 2_000, feeSats: 10 }).receiveSats).toBe(1_990)
  })
})

describe('short-expiry LNURL invoice_expired handling', () => {
  it('does not treat invoice_expired as a liquidity failure or split below the solver minimum', async () => {
    expect(isInvoiceExpiredFailure(new Error('invoice_expired'))).toBe(true)
    expect(isLiquidityFailure(new Error('invoice_expired'))).toBe(false)
    expect(isLiquidityFailure(new Error('invoice expired'))).toBe(false)

    const adapter = mockAdapter({
      payLightning: async () => {
        throw new Error('invoice_expired')
      },
    })
    const record: PayoutSweepRecord = {
      id: 'sweep-expired',
      destination: 'jestopher@strike.me',
      drain: true,
      chunks: [{ id: 'sweep-expired-1', receiveSats: 1_990, walletCostSats: 2_000, status: 'pending' }],
      createdAt: 1,
      updatedAt: 1,
    }
    savePayoutSweep(record)
    await expect(runPayoutSweep({ adapter, record, limits: DEFAULT_LIGHTNING_SOLVER_LIMITS, balanceSats: 2_000 })).rejects.toThrow(
      solverExpiryErrorMessage(new Error('invoice_expired')),
    )
    const stored = (await import('../src/ark/payoutSweep')).loadPayoutSweep()
    expect(stored?.chunks).toHaveLength(1)
    expect(stored?.chunks.every((chunk) => chunk.receiveSats >= 335)).toBe(true)
    expect(new Set(stored?.chunks.map((chunk) => chunk.id)).size).toBe(stored?.chunks.length)
    expect(stored?.chunks.some((chunk) => chunk.id.endsWith('-rest'))).toBe(false)
    expect(stored?.chunks[0]?.error).toMatch(/invoice_expired/)
    expect(stored?.chunks[0]?.error).toContain(SOLVER_EXPIRY_HINT)
    expect(stored?.chunks[0]?.error).not.toMatch(/Strike/)
  })
})

describe('serialized local trade-event writes and committed Release shares', () => {
  it('never mints duplicate seq numbers when local events are emitted concurrently', async () => {
    let stored = practiceTrade('trade_seq_lock')
    stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.accept', { sellerArkPk: stored.actors.sellerArkPk }).stored

    const writes = await Promise.all([
      withTradeWriteLock(stored.id, async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
        stored = applyLocalAction(stored, null, 'buyer', 'trade.fund_psbt', { role: 'buyer', sats: stored.trade.payoff.buyerLock }).stored
        return stored.events!.at(-1)!.envelope.seq
      }),
      withTradeWriteLock(stored.id, async () => {
        stored = applyLocalAction(stored, null, 'buyer', 'trade.ack', {}).stored
        return stored.events!.at(-1)!.envelope.seq
      }),
    ])
    // Control events (trade.ack) no longer consume state seq numbers, so only state events
    // must carry unique seqs.
    const buyerSeqs = stored.events!
      .filter(
        (event) =>
          event.authorTradePubkey === stored.actors.buyerTradePubkey &&
          event.envelope.type !== 'trade.ack' &&
          event.envelope.type !== 'trade.resync',
      )
      .map((event) => event.envelope.seq)
    expect(new Set(buyerSeqs).size).toBe(buyerSeqs.length)
    expect(writes).toHaveLength(2)
    const fund = stored.events!.find((event) => event.envelope.type === 'trade.fund_psbt')!
    expect(fund.envelope.seq).toBe(2)
  })

  it('lets Release use committed fund_finalize shares after a later divergent fund_psbt', () => {
    let stored = practiceTrade('trade_release_finalize')
    stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.accept', { sellerArkPk: stored.actors.sellerArkPk }).stored
    stored = applyLocalAction(
      stored,
      null,
      'buyer',
      'trade.fund_psbt',
      fundingShareBody({
        role: 'buyer',
        pubkey: stored.actors.buyerArkPk,
        address: 'ark1buyercommitted',
        amountSats: stored.trade.payoff.buyerLock,
        coins: [{ txid: 'aa'.repeat(32), vout: 0, value: 2_000, tapLeafScript: {}, tapTreeHex: '' }],
        fundingAttemptId: 0,
      }),
    ).stored
    stored = applyLocalAction(
      stored,
      null,
      'seller',
      'trade.fund_psbt',
      fundingShareBody({
        role: 'seller',
        pubkey: stored.actors.sellerArkPk,
        address: 'ark1sellercommitted',
        amountSats: stored.trade.payoff.sellerBond,
        coins: [{ txid: 'bb'.repeat(32), vout: 0, value: 1_000, tapLeafScript: {}, tapTreeHex: '' }],
        fundingAttemptId: 0,
      }),
    ).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.fund_finalize', {
      timeoutAt: (stored.trade.acceptedAt ?? 1) + stored.trade.listing.timeoutSec,
      fundingTxid: '1953a256' + 'ab'.repeat(28),
    }).stored
    stored = applyLocalAction(
      stored,
      null,
      'buyer',
      'trade.fund_psbt',
      fundingShareBody({
        role: 'buyer',
        pubkey: stored.actors.buyerArkPk,
        address: 'ark1buyerretry',
        amountSats: stored.trade.payoff.buyerLock,
        coins: [{ txid: 'cc'.repeat(32), vout: 0, value: 2_100, tapLeafScript: {}, tapTreeHex: '' }],
        fundingAttemptId: 1,
      }),
    ).stored

    expect(latestFundingShare(stored, 'buyer')?.fundingAttemptId).toBe(1)
    expect(committedFundingShare(stored, 'buyer')?.coins[0]?.txid).toBe('aa'.repeat(32))
    expect(committedFundingShare(stored, 'seller')?.coins[0]?.txid).toBe('bb'.repeat(32))
    expect(committedFundingShare(stored, 'buyer')?.fundingAttemptId).toBe(0)
  })
})

describe('redacted Protocol & Sync Log export', () => {
  it('exports relay, sequence, and Arkade fields with zero private keys, nsecs, or arkSecretHex', () => {
    let stored = practiceTrade('trade_debug_log')
    stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
    const leaked = {
      ...stored,
      actors: {
        ...stored.actors,
        buyerSecret: '11'.repeat(32),
        buyerArkSecret: '22'.repeat(32),
      },
    } as StoredTrade & { nsec: string; arkSecretHex: string; secretHex: string }
    leaked.nsec = 'nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq'
    leaked.arkSecretHex = '33'.repeat(32)
    leaked.secretHex = '44'.repeat(32)

    const exported = exportProtocolSyncLog({ stored: leaked, localTradePubkey: stored.actors.buyerTradePubkey })
    expect(exported).toMatch(/"appCommit"/)
    expect(exported).toMatch(/"appVersion"/)
    expect(exported).toMatch(/trade_debug_log/)
    expect(exported).toMatch(/buyerSeq/)
    expect(protocolSyncLogContainsSecrets(exported)).toBe(false)
    expect(exported).not.toMatch(/nsec1/)
    expect(exported).not.toMatch(/arkSecretHex/)
    expect(exported).not.toContain(leaked.nsec)
    expect(exported).not.toContain(leaked.arkSecretHex)
    expect(exported).not.toContain(stored.actors.buyerArkSecret)
    expect(exported).not.toContain('11'.repeat(32))
  })
})

describe('live quote plan helper', () => {
  it('plans a drain from live quotes', async () => {
    const plan = await planPartialPayoutFromQuotes({
      balanceSats: 2_000,
      drain: true,
      quote: liveQuote,
      limits: DEFAULT_LIGHTNING_SOLVER_LIMITS,
      dustSats: 330,
      sweepId: 'sweep-live',
    })
    expect(plan.receiveSats).toBe(1_990)
    expect(plan.walletCostSats).toBe(2_000)
    expect(plan.chunks[0]?.id).toBe('sweep-live-1')
  })
})
