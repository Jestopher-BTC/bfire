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
import type { Role, StoredTrade, TradeState } from '../src/types'

const listing = sampleListings()[0]

function stepperPrimaryButtons(container: ParentNode): HTMLButtonElement[] {
  return [...container.querySelectorAll('article.trade-step button.primary')] as HTMLButtonElement[]
}

afterEach(() => {
  cleanup()
})

function practice(): StoredTrade {
  const buyer = generateSecretKey()
  const seller = generateSecretKey()
  return createOfferTrade({
    listing,
    tradeId: 'trade_stepper',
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
}

function renderStep(trade: TradeState, role: Role) {
  return render(
    <MemoryRouter>
      <TradeStepper trade={trade} role={role} actions={{}} />
    </MemoryRouter>,
  )
}

function expandedSteps(container: HTMLElement) {
  return [...container.querySelectorAll('[data-step]')].filter((node) => node.getAttribute('data-expanded') === 'true')
}

describe('TradeStepper', () => {
  it('shows only the active step and at most one primary button, including waiting states', async () => {
    let stored = practice()
    const idle = renderStep(stored.trade, 'buyer')
    expect(expandedSteps(idle.container)).toHaveLength(1)
    expect(expandedSteps(idle.container)[0].getAttribute('data-step')).toBe('1')
    expect(stepperPrimaryButtons(idle.container)).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Send offer' })).toBeTruthy()
    cleanup()

    stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
    const waitingSeller = renderStep(stored.trade, 'buyer')
    expect(expandedSteps(waitingSeller.container)).toHaveLength(1)
    expect(stepperPrimaryButtons(waitingSeller.container)).toHaveLength(0)
    expect(screen.getByText('Waiting on seller')).toBeTruthy()
    cleanup()

    const sellerOffer = renderStep(stored.trade, 'seller')
    expect(stepperPrimaryButtons(sellerOffer.container)).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Accept' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Decline' })).toBeTruthy()
    cleanup()

    stored = applyLocalAction(stored, null, 'seller', 'trade.accept', {}).stored
    const lockBuyer = renderStep(stored.trade, 'buyer')
    expect(expandedSteps(lockBuyer.container)[0].getAttribute('data-step')).toBe('2')
    expect(stepperPrimaryButtons(lockBuyer.container)).toHaveLength(1)
    cleanup()

    stored = applyLocalAction(stored, null, 'buyer', 'trade.fund_psbt', { role: 'buyer' }).stored
    const waitingLock = renderStep(stored.trade, 'buyer')
    expect(stepperPrimaryButtons(waitingLock.container)).toHaveLength(0)
    expect(screen.getByText('Waiting on seller')).toBeTruthy()
    cleanup()

    stored = applyLocalAction(stored, null, 'seller', 'trade.fund_psbt', { role: 'seller' }).stored
    const timeoutAt = (stored.trade.acceptedAt ?? 1) + stored.trade.listing.timeoutSec
    stored = applyLocalAction(stored, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
    const deliveryBuyer = renderStep(stored.trade, 'buyer')
    expect(expandedSteps(deliveryBuyer.container)[0].getAttribute('data-step')).toBe('3')
    expect(stepperPrimaryButtons(deliveryBuyer.container)).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Send delivery details' })).toBeTruthy()
    cleanup()

    const handoffSeller = renderStep(stored.trade, 'seller')
    expect(expandedSteps(handoffSeller.container)[0].getAttribute('data-step')).toBe('3')
    expect(stepperPrimaryButtons(handoffSeller.container)).toHaveLength(1)
    expect(screen.getByText("Waiting for the buyer's delivery details. You can chat, or record what you already agreed.")).toBeTruthy()
    cleanup()

    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', {
      mode: 'meetup',
      details: 'Saturday noon at the cafe',
    }).stored
    const waitingBuyer = renderStep(stored.trade, 'buyer')
    expect(stepperPrimaryButtons(waitingBuyer.container)).toHaveLength(0)
    expect(screen.getByText('Saturday noon at the cafe')).toBeTruthy()
    cleanup()

    const sellerSeesDetails = renderStep(stored.trade, 'seller')
    expect(stepperPrimaryButtons(sellerSeesDetails.container)).toHaveLength(1)
    expect(screen.getByText('Saturday noon at the cafe')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Confirm & mark handed off' })).toBeTruthy()
    cleanup()

    stored = applyLocalAction(stored, null, 'seller', 'trade.fulfill', { mode: 'meetup', details: 'Cafe' }).stored
    const release = renderStep(stored.trade, 'buyer')
    expect(expandedSteps(release.container)[0].getAttribute('data-step')).toBe('4')
    expect(stepperPrimaryButtons(release.container)).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Release payment' })).toBeTruthy()
    cleanup()

    const waitingRelease = renderStep(stored.trade, 'seller')
    expect(stepperPrimaryButtons(waitingRelease.container)).toHaveLength(0)
    expect(screen.getByText('Waiting on buyer')).toBeTruthy()
  })

  it('opens Something wrong? with a free-form split and cancel', async () => {
    let stored = practice()
    stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.accept', {}).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.fund_psbt', { role: 'buyer' }).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.fund_psbt', { role: 'seller' }).stored
    const timeoutAt = (stored.trade.acceptedAt ?? 1) + stored.trade.listing.timeoutSec
    stored = applyLocalAction(stored, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', { mode: 'meetup', details: 'Cafe' }).stored

    const user = userEvent.setup()
    renderStep(stored.trade, 'buyer')
    await user.click(screen.getByRole('button', { name: 'Something wrong?' }))
    expect(screen.getByRole('dialog', { name: 'Something wrong?' })).toBeTruthy()
    expect(screen.getByLabelText('You get')).toBeTruthy()
    expect(screen.getByLabelText('Other side gets')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Propose split' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ask for full refund' })).toBeTruthy()
  })

  it('hides the primary action while waiting on a proposed split', () => {
    let stored = practice()
    stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.accept', {}).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.fund_psbt', { role: 'buyer' }).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.fund_psbt', { role: 'seller' }).stored
    const timeoutAt = (stored.trade.acceptedAt ?? 1) + stored.trade.listing.timeoutSec
    stored = applyLocalAction(stored, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', { mode: 'meetup', details: 'Cafe' }).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.fulfill', { mode: 'meetup', details: 'Cafe' }).stored
    const total = stored.trade.payoff.totalLocked
    stored = applyLocalAction(stored, null, 'buyer', 'trade.split_propose', {
      buyerSats: Math.floor(total / 2),
      sellerSats: total - Math.floor(total / 2),
    }).stored

    const waiting = renderStep(stored.trade, 'buyer')
    expect(stepperPrimaryButtons(waiting.container)).toHaveLength(0)
    expect(screen.getByText('Waiting on the other person')).toBeTruthy()
    cleanup()

    const review = renderStep(stored.trade, 'seller')
    expect(stepperPrimaryButtons(review.container)).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Accept' })).toBeTruthy()
  })
})
