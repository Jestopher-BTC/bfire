/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { TradeStepper } from '../src/components/TradeStepper'
import { sampleListings } from '../src/sandbox/samples'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { countersignRefusal } from '../src/protocol/settlementPolicy'
import { proposalRejectionCopy } from '../src/protocol/payoutAdjust'
import { ARRIVED_KIND } from '../src/protocol/tradeReducer'
import type { StoredTrade } from '../src/types'
import type { SettlementWrapPayload } from '../src/ark/settlement'

const listing = { ...sampleListings()[0]!, fulfillment: 'both' as const }

afterEach(() => {
  cleanup()
})

function lockedDelivery(): StoredTrade {
  const buyer = generateSecretKey()
  const seller = generateSecretKey()
  let stored = createOfferTrade({
    listing: { ...listing, tradePubkey: getPublicKey(seller), pubkey: getPublicKey(seller) },
    tradeId: 'trade_amend',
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
  stored = applyLocalAction(
    stored,
    null,
    'buyer',
    'trade.offer',
    offerBodyFor(stored, null, { method: 'delivery', shippingZone: 'Charlotte, NC' }),
  ).stored
  stored = applyLocalAction(stored, null, 'seller', 'trade.accept', {}).stored
  stored = applyLocalAction(stored, null, 'buyer', 'trade.fund_psbt', { role: 'buyer' }).stored
  stored = applyLocalAction(stored, null, 'seller', 'trade.fund_psbt', { role: 'seller' }).stored
  const timeoutAt = (stored.trade.acceptedAt ?? 1) + stored.trade.listing.timeoutSec
  return applyLocalAction(stored, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
}

function amendBody(stored: StoredTrade, extra = 2_000) {
  return {
    buyerSats: stored.trade.payoff.happy.buyer - extra,
    sellerSats: stored.trade.payoff.happy.seller + extra,
    amendRelease: true,
    note: 'Postage went up',
  }
}

function renderStep(trade: StoredTrade['trade'], role: 'buyer' | 'seller') {
  return render(
    <MemoryRouter>
      <TradeStepper trade={trade} role={role} demo actions={{}} />
    </MemoryRouter>,
  )
}

describe('incoming payout proposals', () => {
  it('records an ignored shipping top-up and shows the proposer a rejection after decline', () => {
    let stored = lockedDelivery()
    const topUp = {
      buyerSats: stored.trade.payoff.happy.buyer - 2_000,
      sellerSats: stored.trade.payoff.happy.seller + 2_000,
    }
    stored = applyLocalAction(stored, null, 'buyer', 'trade.split_propose', topUp).stored
    expect(stored.trade.splitRequest).toBeNull()
    expect(stored.trade.ignoredProposal?.reason).toMatch(/receipt/)

    const sellerView = stored
    stored = applyLocalAction(sellerView, null, 'seller', 'trade.split_decline', {
      reason: sellerView.trade.ignoredProposal!.reason,
      notAccepted: true,
    }).stored
    expect(stored.trade.proposalRejection?.reason).toMatch(/receipt/)
    expect(proposalRejectionCopy(stored.trade.proposalRejection!.reason, stored.trade.proposalRejection!.notAccepted)).toMatch(
      /^Not accepted by the other app:/,
    )
    expect(stored.trade.proposalRejection?.notAccepted).toBe(true)
  })

  it('shows a normal decline without the other-app rejection prefix', () => {
    let stored = lockedDelivery()
    stored = applyLocalAction(stored, null, 'buyer', 'trade.split_propose', {
      buyerSats: stored.trade.payoff.happy.buyer + 1_000,
      sellerSats: stored.trade.payoff.happy.seller - 1_000,
    }).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.split_decline', {}).stored
    expect(stored.trade.proposalRejection?.notAccepted).toBeFalsy()
    expect(proposalRejectionCopy(stored.trade.proposalRejection!.reason, stored.trade.proposalRejection!.notAccepted)).toBe(
      'The other person declined this request.',
    )
  })

  it('shows an incoming proposal banner on the main trade screen', () => {
    let stored = lockedDelivery()
    const refund = {
      buyerSats: stored.trade.payoff.happy.buyer + 1_000,
      sellerSats: stored.trade.payoff.happy.seller - 1_000,
    }
    stored = applyLocalAction(stored, null, 'buyer', 'trade.split_propose', refund).stored
    renderStep(stored.trade, 'seller')
    expect(screen.getByRole('alert').textContent).toMatch(/Needs your answer/)
    expect(screen.getByRole('alert').textContent).toMatch(/payout request/i)
    expect(screen.getByRole('button', { name: /Approve .* discount & release/ })).toBeTruthy()
  })
})

describe('early shipping amendment', () => {
  it('lets the seller request extra shipping before shipment and records approval without settling', () => {
    let stored = lockedDelivery()
    const body = amendBody(stored)
    stored = applyLocalAction(stored, null, 'seller', 'trade.split_propose', body).stored
    expect(stored.trade.splitRequest).toMatchObject({ amendRelease: true, sellerSats: body.sellerSats })
    expect(stored.trade.stage).toBe('locked')

    stored = applyLocalAction(stored, null, 'buyer', 'trade.split_accept').stored
    expect(stored.trade.stage).toBe('locked')
    expect(stored.trade.agreedReleaseSplit).toMatchObject({
      buyerSats: body.buyerSats,
      sellerSats: body.sellerSats,
      extraSats: 2_000,
    })
    expect(stored.trade.stage).toBe('locked')
    expect(stored.trade.settleArkTxid).toBeFalsy()
  })

  it('uses the amended split at release and refuses a close that ignores it', () => {
    let stored = lockedDelivery()
    const body = amendBody(stored)
    stored = applyLocalAction(stored, null, 'seller', 'trade.split_propose', body).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.split_accept').stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', { mode: 'ship', details: '12 Market' }).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.fulfill', { mode: 'ship', details: 'Track 1' }).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.chat', {
      text: 'It arrived.',
      msgId: 'arrived-amend',
      kind: ARRIVED_KIND,
    }).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.release').stored
    expect(stored.trade.stage).toBe('partial')
    expect(stored.trade.payoff.partial).toMatchObject({ buyer: body.buyerSats, seller: body.sellerSats })

    const close: SettlementWrapPayload = {
      bf: '0.2',
      kind: 'ark.settle',
      type: 'propose',
      tradeId: stored.id,
      action: 'close',
      initiatorRole: 'buyer',
      outputs: [],
      arkTxPsbt: '',
      checkpointPsbts: [],
    }
    const agreed = lockedDelivery()
    let pending = applyLocalAction(agreed, null, 'seller', 'trade.split_propose', amendBody(agreed)).stored
    pending = applyLocalAction(pending, null, 'buyer', 'trade.split_accept').stored
    expect(countersignRefusal(pending, 'seller', close)).toMatch(/amendment/)
  })

  it('shows the seller request and the buyer approval copy', () => {
    const stored = lockedDelivery()
    renderStep(stored.trade, 'seller')
    expect(screen.getByRole('button', { name: 'Request extra shipping' })).toBeTruthy()
    cleanup()

    const requested = applyLocalAction(stored, null, 'seller', 'trade.split_propose', amendBody(stored)).stored
    renderStep(requested.trade, 'buyer')
    expect(
      screen.getAllByText(
        new RegExp(
          `Seller gets .*${requested.trade.splitRequest!.sellerSats.toLocaleString('en-US')}.* at release instead of`,
        ),
      ).length,
    ).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: 'Approve extra shipping' }).length).toBeGreaterThan(0)
  })
})
