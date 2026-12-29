/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { TradeStepper } from '../src/components/TradeStepper'
import { sampleListings } from '../src/sandbox/samples'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { ARRIVED_KIND } from '../src/protocol/tradeReducer'
import type { StoredTrade } from '../src/types'

const listing = sampleListings()[0]!

afterEach(() => {
  cleanup()
})

function lockedTrade(method: 'meetup' | 'delivery' = 'meetup'): StoredTrade {
  const buyer = generateSecretKey()
  const seller = generateSecretKey()
  let stored = createOfferTrade({
    listing,
    tradeId: 'trade_topup_ui',
    session: null,
    demo: true,
    userRole: 'buyer',
    actors: {
      buyerSecret: bytesToHex(buyer),
      sellerSecret: bytesToHex(seller),
      buyerPubkey: getPublicKey(buyer),
      sellerPubkey: listing.pubkey,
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
    offerBodyFor(stored, null, { method, shippingZone: method === 'delivery' ? '90210, CA, US' : undefined }),
  ).stored
  stored = applyLocalAction(stored, null, 'seller', 'trade.accept', {}).stored
  stored = applyLocalAction(stored, null, 'buyer', 'trade.fund_psbt', { role: 'buyer' }).stored
  stored = applyLocalAction(stored, null, 'seller', 'trade.fund_psbt', { role: 'seller' }).stored
  const timeoutAt = (stored.trade.acceptedAt ?? 1) + stored.trade.listing.timeoutSec
  return applyLocalAction(stored, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
}

function renderStep(trade: StoredTrade['trade'], role: 'buyer' | 'seller', demo = true) {
  return render(
    <MemoryRouter>
      <TradeStepper trade={trade} role={role} demo={demo} actions={{}} />
    </MemoryRouter>,
  )
}

describe('payout adjustment UI safety', () => {
  it('keeps Adjust payout off the main trade screen and under Something is wrong', async () => {
    const user = userEvent.setup()
    renderStep(lockedTrade().trade, 'buyer')
    expect(screen.queryByRole('button', { name: 'Adjust payout (shipping, tip, or partial refund)' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Something is wrong' }))
    expect(screen.getByRole('button', { name: 'Adjust payout (shipping, tip, or partial refund)' })).toBeTruthy()
  })

  it('hides a shipping top-up until the buyer confirms receipt, while refunds stay available', async () => {
    const user = userEvent.setup()
    renderStep(lockedTrade('delivery').trade, 'seller')
    await user.click(screen.getByRole('button', { name: 'Something is wrong' }))
    await user.click(screen.getByRole('button', { name: 'Adjust payout (shipping, tip, or partial refund)' }))
    expect(screen.queryByRole('button', { name: 'Add to seller' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Refund buyer' })).toBeTruthy()
    cleanup()

    let stored = lockedTrade('delivery')
    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', { mode: 'ship', details: '12 Market' }).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.fulfill', { mode: 'ship', details: 'Track 1' }).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.chat', {
      text: 'It arrived.',
      msgId: 'arrived-ui',
      kind: ARRIVED_KIND,
    }).stored
    renderStep(stored.trade, 'seller')
    await user.click(screen.getByRole('button', { name: 'Something is wrong' }))
    await user.click(screen.getByRole('button', { name: 'Adjust payout (shipping, tip, or partial refund)' }))
    expect(screen.getByRole('button', { name: 'Add to seller' })).toBeTruthy()
  })

  it('labels a top-up approval as releasing all funds', async () => {
    const user = userEvent.setup()
    let stored = lockedTrade('meetup')
    const extra = 2_000
    stored = applyLocalAction(stored, null, 'seller', 'trade.split_propose', {
      buyerSats: stored.trade.payoff.happy.buyer - extra,
      sellerSats: stored.trade.payoff.happy.seller + extra,
    }).stored
    renderStep(stored.trade, 'buyer')
    expect(
      screen.getByRole('button', { name: `Approve and release all funds (+${extra.toLocaleString('en-US')} sats to seller)` }),
    ).toBeTruthy()
    await user.click(
      screen.getByRole('button', { name: `Approve and release all funds (+${extra.toLocaleString('en-US')} sats to seller)` }),
    )
    expect(screen.getByRole('dialog', { name: /Approve and release all funds/ })).toBeTruthy()
  })

  it('rejects live dust payouts in the adjust form before propose', async () => {
    const user = userEvent.setup()
    renderStep(lockedTrade('meetup').trade, 'buyer', false)
    await user.click(screen.getByRole('button', { name: 'Something is wrong' }))
    await user.click(screen.getByRole('button', { name: 'Adjust payout (shipping, tip, or partial refund)' }))
    await user.click(screen.getByRole('button', { name: 'Add to seller' }))
    const input = screen.getByLabelText('Extra to seller (sats)')
    await user.clear(input)
    await user.type(input, String(lockedTrade('meetup').trade.payoff.happy.buyer - 100))
    expect(screen.getByText(/at least 330 sats/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Confirm payout adjustment' })).toHaveProperty('disabled', true)
  })

  it('shows the agreed split on the completed trade card', () => {
    let stored = lockedTrade('meetup')
    const extra = 2_000
    const buyerSats = stored.trade.payoff.happy.buyer - extra
    const sellerSats = stored.trade.payoff.happy.seller + extra
    stored = applyLocalAction(stored, null, 'seller', 'trade.split_propose', { buyerSats, sellerSats }).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.split_accept').stored
    stored = {
      ...stored,
      trade: {
        ...stored.trade,
        stage: 'partial',
        payoff: {
          ...stored.trade.payoff,
          partial: { delta: 0, buyer: stored.trade.payoff.happy.buyer, seller: stored.trade.payoff.happy.seller },
        },
      },
    }
    renderStep(stored.trade, 'buyer')
    expect(screen.getByText(new RegExp(`Buyer gets .*${buyerSats.toLocaleString('en-US')}`))).toBeTruthy()
    expect(screen.getByText(new RegExp(`Seller gets .*${sellerSats.toLocaleString('en-US')}`))).toBeTruthy()
  })
})
