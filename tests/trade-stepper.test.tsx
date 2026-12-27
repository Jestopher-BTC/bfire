/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { useState } from 'react'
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

function PracticeExitHarness({ initial, startRole }: { initial: StoredTrade; startRole: Role }) {
  const [stored, setStored] = useState(initial)
  const [role, setRole] = useState<Role>(startRole)

  function act(type: Parameters<typeof applyLocalAction>[3], body: Record<string, unknown> = {}) {
    setStored((current) => {
      let next = applyLocalAction(current, null, role, type, body).stored
      if (next.trade.buyerBoarded && next.trade.sellerBoarded && next.trade.stage === 'boarded') {
        const timeoutAt = (next.trade.acceptedAt ?? 1) + next.trade.listing.timeoutSec
        next = applyLocalAction(next, null, role, 'trade.fund_finalize', { timeoutAt }).stored
      }
      return next
    })
  }

  return (
    <MemoryRouter>
      <div className="role-switch">
        <button type="button" onClick={() => setRole('buyer')}>
          Buyer
        </button>
        <button type="button" onClick={() => setRole('seller')}>
          Seller
        </button>
      </div>
      <TradeStepper
        trade={stored.trade}
        role={role}
        actions={{
          onSendOffer: () => act('trade.offer', offerBodyFor(stored, null)),
          onAccept: () => act('trade.accept', { sellerArkPk: stored.actors.sellerArkPk }),
          onDecline: () => act('trade.decline'),
          onWithdraw: () => act('trade.withdraw'),
          onLock: () =>
            act('trade.fund_psbt', {
              role,
              sats: role === 'buyer' ? stored.trade.payoff.buyerLock : stored.trade.payoff.sellerBond,
            }),
          onDeliveryInfo: (mode, details) => act('trade.delivery_info', { mode, details }),
          onHandoff: (mode, details) => act('trade.fulfill', { mode, details }),
          onRelease: () => act('trade.release'),
          onCancelRequest: (note = '') => {
            const locked =
              stored.trade.buyerBoarded ||
              stored.trade.sellerBoarded ||
              stored.trade.stage === 'locked' ||
              stored.trade.stage === 'handoff' ||
              stored.trade.stage === 'rolled' ||
              stored.trade.stage === 'boarding' ||
              stored.trade.stage === 'boarded'
            if (!locked) {
              if (role === 'buyer') {
                act('trade.withdraw')
                return
              }
              if (stored.trade.stage === 'offered' || stored.trade.stage === 'accepted') {
                act('trade.decline')
                return
              }
              act('trade.cancel_request', { note: '' })
              return
            }
            act('trade.cancel_request', { note })
          },
          onCancelApprove: () => act('trade.cancel_approve'),
          onCancelDecline: () => act('trade.cancel_decline'),
        }}
      />
    </MemoryRouter>
  )
}

function acceptedTrade(): StoredTrade {
  let stored = practice()
  stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
  return applyLocalAction(stored, null, 'seller', 'trade.accept', {}).stored
}

function lockedShippedTrade(): StoredTrade {
  let stored = acceptedTrade()
  stored = applyLocalAction(stored, null, 'buyer', 'trade.fund_psbt', { role: 'buyer' }).stored
  stored = applyLocalAction(stored, null, 'seller', 'trade.fund_psbt', { role: 'seller' }).stored
  const timeoutAt = (stored.trade.acceptedAt ?? 1) + stored.trade.listing.timeoutSec
  stored = applyLocalAction(stored, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
  return applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', {
    mode: 'ship',
    details: '88 Valencia Street',
  }).stored
}

function expandedSteps(container: HTMLElement) {
  return [...container.querySelectorAll('[data-step]')].filter((node) => node.getAttribute('data-expanded') === 'true')
}

async function confirmAction(user: ReturnType<typeof userEvent.setup>, confirmName: string | RegExp) {
  await user.click(screen.getByRole('button', { name: confirmName }))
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
    expect(screen.getByRole('button', { name: 'Release payment' })).toBeTruthy()
    cleanup()

    const handoffSeller = renderStep(stored.trade, 'seller')
    expect(expandedSteps(handoffSeller.container)[0].getAttribute('data-step')).toBe('3')
    expect(stepperPrimaryButtons(handoffSeller.container)).toHaveLength(0)
    expect(screen.getByText('Add shipping or handoff update (optional). You can chat, or record what you already agreed.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add handoff update (optional)' })).toBeTruthy()
    cleanup()

    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', {
      mode: 'meetup',
      details: 'Saturday noon at the cafe',
    }).stored
    const waitingBuyer = renderStep(stored.trade, 'buyer')
    expect(stepperPrimaryButtons(waitingBuyer.container)).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Release payment' })).toBeTruthy()
    expect(screen.getByText('Saturday noon at the cafe')).toBeTruthy()
    cleanup()

    const sellerSeesDetails = renderStep(stored.trade, 'seller')
    expect(stepperPrimaryButtons(sellerSeesDetails.container)).toHaveLength(0)
    expect(screen.getByText('Saturday noon at the cafe')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add handoff update (optional)' })).toBeTruthy()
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
    await user.click(screen.getByText('More options ▾'))
    await user.click(screen.getByRole('button', { name: 'Something wrong?' }))
    expect(screen.getByRole('dialog', { name: 'Propose this split?' })).toBeTruthy()
    expect(screen.getByLabelText('You get')).toBeTruthy()
    expect(screen.getByLabelText('Other side gets')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Confirm split' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Cancel / Go back' }))
    await user.click(screen.getByText('More options ▾'))
    await user.click(screen.getByRole('button', { name: 'Mutual cancel' }))
    expect(screen.getByRole('dialog', { name: 'Ask to mutually cancel?' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Confirm mutual cancel' })).toBeTruthy()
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
    expect(screen.getByRole('button', { name: /Approve .* discount & release|Accept/ })).toBeTruthy()
  })

  it('lets buyer and seller exit after accept and before deposits lock, but only after confirm', async () => {
    const user = userEvent.setup()
    render(<PracticeExitHarness initial={acceptedTrade()} startRole="buyer" />)
    await user.click(screen.getByText('More options ▾'))
    expect(screen.getByRole('button', { name: 'Exit trade' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Exit trade' }))
    expect(screen.getByRole('dialog', { name: 'Exit this trade?' })).toBeTruthy()
    expect(screen.queryByText('This trade ended. No sats moved.')).toBeNull()
    await confirmAction(user, 'Confirm exit')
    expect(screen.getByText('This trade ended. No sats moved.')).toBeTruthy()
    cleanup()

    render(<PracticeExitHarness initial={acceptedTrade()} startRole="seller" />)
    await user.click(screen.getByText('More options ▾'))
    expect(screen.getByRole('button', { name: 'Exit trade' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Exit trade' }))
    await confirmAction(user, 'Confirm exit')
    expect(screen.getByText('This trade ended. No sats moved.')).toBeTruthy()
  })

  it('lets the seller cancel from Step 3 with a reason, then approve or resume', async () => {
    const user = userEvent.setup()
    render(<PracticeExitHarness initial={lockedShippedTrade()} startRole="seller" />)

    await user.click(screen.getByText('More options ▾'))
    expect(screen.getByRole('button', { name: 'Mutual cancel' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Something wrong?' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Mutual cancel' }))
    await user.type(screen.getByLabelText('Reason (optional)'), "Can't ship to that address")
    await user.click(screen.getByRole('button', { name: 'Confirm mutual cancel' }))
    expect(screen.getByText('Waiting on the other person')).toBeTruthy()
    expect(screen.getByText("Reason: Can't ship to that address")).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Buyer' }))
    expect(screen.getByText('Your turn: review the cancel request')).toBeTruthy()
    expect(screen.getByText("Reason: Can't ship to that address")).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Decline' }))
    await confirmAction(user, 'Confirm')
    expect(screen.getByRole('button', { name: 'Release payment' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Seller' }))
    await user.click(screen.getByText('More options ▾'))
    await user.click(screen.getByRole('button', { name: 'Mutual cancel' }))
    await user.type(screen.getByLabelText('Reason (optional)'), "Can't ship to that address")
    await user.click(screen.getByRole('button', { name: 'Confirm mutual cancel' }))
    await user.click(screen.getByRole('button', { name: 'Withdraw request' }))
    await confirmAction(user, 'Confirm')
    expect(screen.getByRole('button', { name: 'Add shipping update (optional)' })).toBeTruthy()

    await user.click(screen.getByText('More options ▾'))
    await user.click(screen.getByRole('button', { name: 'Mutual cancel' }))
    await user.click(screen.getByRole('button', { name: 'Confirm mutual cancel' }))
    await user.click(screen.getByRole('button', { name: 'Buyer' }))
    await user.click(screen.getByRole('button', { name: 'Accept' }))
    await confirmAction(user, 'Confirm refund everyone')
    expect(screen.getByText('This trade ended. No sats moved.')).toBeTruthy()
  })
})
