import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { countersignRefusal } from '../src/protocol/settlementPolicy'
import { markTradeSettled } from '../src/protocol/liveSettlement'
import { beginLiveSettlement } from '../src/protocol/liveSettlement'
import { ARRIVED_KIND } from '../src/protocol/tradeReducer'
import { depositBackCopy } from '../src/lib/tradeLedger'
import type { StoredTrade } from '../src/types'
import { lockedLiveTrade } from './helpers/lockedLiveTrade'
import type { SettlementWrapPayload } from '../src/ark/settlement'

const listing = { ...sampleListings()[0]!, fulfillment: 'both' as const }

function practiceTrade(): StoredTrade {
  const buyer = generateSecretKey()
  const seller = generateSecretKey()
  return createOfferTrade({
    listing: { ...listing, tradePubkey: getPublicKey(seller), pubkey: getPublicKey(seller) },
    tradeId: 'trade_topup_safety',
    session: null,
    demo: true,
    userRole: 'buyer',
    actors: {
      buyerSecret: bytesToHex(buyer),
      sellerSecret: bytesToHex(seller),
      buyerPubkey: getPublicKey(buyer),
      sellerPubkey: getPublicKey(seller),
      buyerArkSecret: bytesToHex(generateSecretKey()),
      sellerArkSecret: bytesToHex(generateSecretKey()),
      buyerArkPk: getPublicKey(generateSecretKey()),
      sellerArkPk: getPublicKey(generateSecretKey()),
      buyerTradePubkey: getPublicKey(buyer),
      sellerTradePubkey: getPublicKey(seller),
    },
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
}

function lock(stored: StoredTrade, method: 'meetup' | 'delivery' = 'meetup'): StoredTrade {
  let next = applyLocalAction(
    stored,
    null,
    'buyer',
    'trade.offer',
    offerBodyFor(stored, null, { method, shippingZone: method === 'delivery' ? '90210, CA, US' : undefined }),
  ).stored
  next = applyLocalAction(next, null, 'seller', 'trade.accept', {}).stored
  next = applyLocalAction(next, null, 'buyer', 'trade.fund_psbt', { role: 'buyer' }).stored
  next = applyLocalAction(next, null, 'seller', 'trade.fund_psbt', { role: 'seller' }).stored
  const timeoutAt = (next.trade.acceptedAt ?? 1) + next.trade.listing.timeoutSec
  return applyLocalAction(next, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
}

function topUp(stored: StoredTrade, extra = 2_000) {
  return {
    buyerSats: stored.trade.payoff.happy.buyer - extra,
    sellerSats: stored.trade.payoff.happy.seller + extra,
  }
}

function refund(stored: StoredTrade, delta = 5_000) {
  return {
    buyerSats: stored.trade.payoff.happy.buyer + delta,
    sellerSats: stored.trade.payoff.happy.seller - delta,
  }
}

function confirmReceipt(stored: StoredTrade): StoredTrade {
  let next = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', {
    mode: 'ship',
    details: '12 Market Street',
  }).stored
  next = applyLocalAction(next, null, 'seller', 'trade.fulfill', { mode: 'ship', details: 'Tracking 123' }).stored
  return applyLocalAction(next, null, 'buyer', 'trade.chat', {
    text: 'It arrived.',
    msgId: 'arrived-1',
    kind: ARRIVED_KIND,
  }).stored
}

function partialProposal(
  stored: StoredTrade,
  from: 'buyer' | 'seller',
  outputs: SettlementWrapPayload['outputs'],
): SettlementWrapPayload {
  return {
    bf: '0.2',
    kind: 'ark.settle',
    type: 'propose',
    tradeId: stored.id,
    action: 'partial',
    initiatorRole: from,
    outputs,
    arkTxPsbt: '',
    checkpointPsbts: [],
    buyerSats: stored.trade.splitRequest?.buyerSats,
    sellerSats: stored.trade.splitRequest?.sellerSats,
  }
}

describe('seller top-up release gate', () => {
  it('rejects a shipping top-up at lock, before the buyer confirms receipt', () => {
    const stored = lock(practiceTrade(), 'delivery')
    expect(stored.trade.stage).toBe('locked')
    expect(stored.trade.receivedAt).toBeFalsy()
    const proposed = applyLocalAction(stored, null, 'seller', 'trade.split_propose', topUp(stored)).stored
    expect(proposed.trade.splitRequest).toBeNull()
    expect(proposed.trade.stage).toBe('locked')
  })

  it('lets a shipping top-up settle only after the buyer confirms receipt', () => {
    let stored = confirmReceipt(lock(practiceTrade(), 'delivery'))
    expect(stored.trade.receivedAt).toBeTruthy()
    const split = topUp(stored)
    stored = applyLocalAction(stored, null, 'seller', 'trade.split_propose', split).stored
    expect(stored.trade.splitRequest).toMatchObject(split)
    stored = applyLocalAction(stored, null, 'buyer', 'trade.split_accept').stored
    expect(stored.trade.stage).toBe('partial')
    expect(stored.trade.payoff.partial).toMatchObject({ buyer: split.buyerSats, seller: split.sellerSats })
  })

  it('still lets a refund split settle at lock, before shipping', () => {
    let stored = lock(practiceTrade(), 'delivery')
    const split = refund(stored)
    stored = applyLocalAction(stored, null, 'buyer', 'trade.split_propose', split).stored
    expect(stored.trade.splitRequest).toMatchObject(split)
    stored = applyLocalAction(stored, null, 'seller', 'trade.split_accept').stored
    expect(stored.trade.stage).toBe('partial')
  })
})

describe('live co-sign for payout adjustments', () => {
  it('treats a missing buyer output as 0 so a full-bond top-up can co-sign', () => {
    let stored = lock(practiceTrade(), 'meetup')
    const split = {
      buyerSats: 0,
      sellerSats: stored.trade.payoff.totalLocked,
    }
    stored = applyLocalAction(stored, null, 'seller', 'trade.split_propose', split).stored
    expect(stored.trade.splitRequest).toMatchObject(split)
    const proposal = partialProposal(stored, 'seller', [{ role: 'seller', sats: split.sellerSats, scriptHex: 'aa' }])
    expect(countersignRefusal(stored, 'seller', proposal)).toBeNull()
  })

  it('co-signs a matching top-up and a matching refund, and refuses mismatched amounts', () => {
    let stored = lock(practiceTrade(), 'meetup')
    const extra = topUp(stored)
    stored = applyLocalAction(stored, null, 'seller', 'trade.split_propose', extra).stored
    expect(
      countersignRefusal(
        stored,
        'seller',
        partialProposal(stored, 'seller', [
          { role: 'seller', sats: extra.sellerSats, scriptHex: 'aa' },
          { role: 'buyer', sats: extra.buyerSats, scriptHex: 'bb' },
        ]),
      ),
    ).toBeNull()
    expect(
      countersignRefusal(
        stored,
        'seller',
        partialProposal(stored, 'seller', [
          { role: 'seller', sats: extra.sellerSats + 1, scriptHex: 'aa' },
          { role: 'buyer', sats: extra.buyerSats - 1, scriptHex: 'bb' },
        ]),
      ),
    ).toMatch(/differ/)

    stored = lock(practiceTrade(), 'meetup')
    const cut = refund(stored)
    stored = applyLocalAction(stored, null, 'buyer', 'trade.split_propose', cut).stored
    expect(
      countersignRefusal(
        stored,
        'buyer',
        partialProposal(stored, 'buyer', [
          { role: 'buyer', sats: cut.buyerSats, scriptHex: 'bb' },
          { role: 'seller', sats: cut.sellerSats, scriptHex: 'aa' },
        ]),
      ),
    ).toBeNull()
  })

  it('builds a live top-up settlement the proposer can co-sign, including the full buyer bond', async () => {
    const trade = await lockedLiveTrade()
    let stored = trade.stored('seller')
    const extra = {
      buyerSats: stored.trade.payoff.happy.buyer - 2_000,
      sellerSats: stored.trade.payoff.happy.seller + 2_000,
    }
    stored = applyLocalAction(stored, trade.seller, 'seller', 'trade.split_propose', extra).stored
    const proposed = await beginLiveSettlement({
      stored,
      session: trade.seller,
      role: 'seller',
      action: 'partial',
      network: 'bitcoin',
    })
    expect(proposed.proposal.outputs.some((output) => output.role === 'buyer')).toBe(true)
    expect(countersignRefusal(stored, 'seller', proposed.proposal)).toBeNull()

    stored = trade.stored('seller')
    const fullBond = { buyerSats: 0, sellerSats: stored.trade.payoff.totalLocked }
    stored = applyLocalAction(stored, trade.seller, 'seller', 'trade.split_propose', fullBond).stored
    const full = await beginLiveSettlement({
      stored,
      session: trade.seller,
      role: 'seller',
      action: 'partial',
      network: 'bitcoin',
    })
    expect(full.proposal.outputs.find((output) => output.role === 'buyer')).toBeUndefined()
    expect(countersignRefusal(stored, 'seller', full.proposal)).toBeNull()
  })

  it('builds a live refund settlement the proposer can co-sign', async () => {
    const trade = await lockedLiveTrade()
    let stored = trade.stored('buyer')
    const cut = {
      buyerSats: stored.trade.payoff.happy.buyer + 1_000,
      sellerSats: stored.trade.payoff.happy.seller - 1_000,
    }
    stored = applyLocalAction(stored, trade.buyer, 'buyer', 'trade.split_propose', cut).stored
    const proposed = await beginLiveSettlement({
      stored,
      session: trade.buyer,
      role: 'buyer',
      action: 'partial',
      network: 'bitcoin',
    })
    expect(proposed.proposal.outputs.find((output) => output.role === 'buyer')?.sats).toBe(cut.buyerSats)
    expect(proposed.proposal.outputs.find((output) => output.role === 'seller')?.sats).toBe(cut.sellerSats)
    expect(countersignRefusal(stored, 'buyer', proposed.proposal)).toBeNull()
  })
})

describe('completed live split display', () => {
  it('keeps the agreed split amounts after a live partial settlement', () => {
    let stored = lock(practiceTrade(), 'meetup')
    const extra = topUp(stored)
    stored = applyLocalAction(stored, null, 'seller', 'trade.split_propose', extra).stored
    const settled = markTradeSettled(stored, 'partial', 'ab'.repeat(32))
    expect(settled.trade.stage).toBe('partial')
    expect(settled.trade.payoff.partial).toMatchObject({ buyer: extra.buyerSats, seller: extra.sellerSats })
    expect(settled.trade.payoff.partial?.buyer).not.toBe(settled.trade.payoff.happy.buyer)
    expect(depositBackCopy(settled.trade, 'buyer')).toContain(extra.buyerSats.toLocaleString('en-US'))
  })
})
