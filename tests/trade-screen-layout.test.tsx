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
import { TradeChat } from '../src/components/TradeChat'
import { TradeLedgerStrip } from '../src/components/TradeLedgerStrip'
import { TradeStepper } from '../src/components/TradeStepper'
import { TradeTimeline } from '../src/components/TradeTimeline'
import { sampleListings } from '../src/sandbox/samples'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { readTradeTimer } from '../src/lib/timers'
import type { HandoffMode, Role, StoredTrade } from '../src/types'

const listing = sampleListings()[1]

afterEach(() => {
  cleanup()
})

function practice(): StoredTrade {
  const buyer = generateSecretKey()
  const seller = generateSecretKey()
  return createOfferTrade({
    listing,
    tradeId: 'trade_screen_layout',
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
    buyerLud16: 'maya@strike.me',
    sellerLud16: 'dan@wallet.com',
  })
}

function lockAndShip(stored: StoredTrade): StoredTrade {
  let next = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
  next = applyLocalAction(next, null, 'seller', 'trade.accept', { sellerArkPk: next.actors.sellerArkPk }).stored
  next = applyLocalAction(next, null, 'buyer', 'trade.fund_psbt', { role: 'buyer', sats: next.trade.payoff.buyerLock }).stored
  next = applyLocalAction(next, null, 'seller', 'trade.fund_psbt', { role: 'seller', sats: next.trade.payoff.sellerBond }).stored
  const timeoutAt = (next.trade.acceptedAt ?? 1) + next.trade.listing.timeoutSec
  next = applyLocalAction(next, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
  next = applyLocalAction(next, null, 'buyer', 'trade.delivery_info', { mode: 'meetup', details: '4th & Main' }).stored
  return applyLocalAction(next, null, 'seller', 'trade.fulfill', { mode: 'meetup', details: '4th & Main' }).stored
}

function TradeScreenHarness({ initial, startRole = 'buyer' }: { initial: StoredTrade; startRole?: Role }) {
  const [stored, setStored] = useState(initial)
  const [role, setRole] = useState<Role>(startRole)
  const timer = readTradeTimer(stored.trade)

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
      <p data-stage={stored.trade.stage}>{stored.trade.stage}</p>
      <TradeLedgerStrip trade={stored.trade} role={role} timer={timer} />
      <TradeTimeline trade={stored.trade} variant="desktop" />
      <TradeTimeline trade={stored.trade} variant="mobile" />
      <TradeChat trade={stored.trade} role={role} onSend={(text) => act('trade.chat', { text, msgId: `msg_${text}` })} />
      <TradeStepper
        trade={stored.trade}
        role={role}
        demo
        actions={{
          onSendOffer: () => act('trade.offer', offerBodyFor(stored, null)),
          onAccept: () => act('trade.accept', { sellerArkPk: stored.actors.sellerArkPk }),
          onLock: () =>
            act('trade.fund_psbt', {
              role,
              sats: role === 'buyer' ? stored.trade.payoff.buyerLock : stored.trade.payoff.sellerBond,
            }),
          onDeliveryInfo: (mode: HandoffMode, details: string) => act('trade.delivery_info', { mode, details }),
          onHandoff: (mode: HandoffMode, details: string) => act('trade.fulfill', { mode, details }),
          onRelease: () => act('trade.release'),
          onProposeSplit: (buyerSats, sellerSats) => act('trade.split_propose', { buyerSats, sellerSats }),
          onAcceptSplit: () => act('trade.split_accept'),
          onCancelRequest: (note = '') => act('trade.cancel_request', { note }),
        }}
      />
    </MemoryRouter>
  )
}

describe('trade screen layout', () => {
  it('shows the ledger strip, timeline, chat, and both-parties next step bar', () => {
    const stored = lockAndShip(practice())
    render(<TradeScreenHarness initial={stored} />)

    expect(screen.getByLabelText('Trade ledger')).toBeTruthy()
    expect(screen.getByText('Trade ledger · What')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Breakdown/ })).toBeTruthy()
    expect(document.querySelector('[data-trade-breakdown="true"]')).toBeNull()
    expect(screen.getByText(/2-of-2 Escrow Protected/)).toBeTruthy()

    expect(screen.getByLabelText('Trade timeline')).toBeTruthy()
    expect(screen.getAllByText('Offer agreed').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Both deposits locked').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Meetup set').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Release & payout').length).toBeGreaterThan(0)
    expect(screen.getByText(/Step \d of \d/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Timeline/ })).toBeTruthy()

    expect(screen.getByLabelText('Private trade chat')).toBeTruthy()
    expect(screen.getByPlaceholderText('Message dan…')).toBeTruthy()
    expect(screen.getAllByText(/Both deposits locked/).length).toBeGreaterThan(0)

    expect(screen.getByText(/Your next step · Buyer/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Release payment' })).toBeTruthy()
    expect(screen.getByText(/Seller \(dan\)/)).toBeTruthy()
    expect((document.querySelector('[data-disclosure="trade-more-options"]') as HTMLDetailsElement).open).toBe(false)
  })

  it('expands the ledger breakdown and more-options actions on tap', async () => {
    const user = userEvent.setup()
    const stored = lockAndShip(practice())
    render(<TradeScreenHarness initial={stored} />)

    await user.click(screen.getByRole('button', { name: /Breakdown/ }))
    expect(screen.getByText(/Your cost \(buyer\)/)).toBeTruthy()
    expect(screen.getByText('To get your deposit back')).toBeTruthy()
    expect(screen.getByText('Item price')).toBeTruthy()
    expect(screen.getByText('Refundable bond')).toBeTruthy()
    expect(screen.getByText('Total locked')).toBeTruthy()
    expect(document.querySelector('[data-deposit-ledger="buyer"]')).toBeTruthy()
    expect(screen.getByText(/Withdraw now to maya@strike.me from Payout/)).toBeTruthy()

    await user.click(screen.getByText('More options ▾'))
    expect(screen.getByRole('button', { name: 'Request discount' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Mutual cancel' })).toBeTruthy()
  })

  it('does not advance the trade until the confirmation modal is confirmed', async () => {
    const user = userEvent.setup()
    render(<TradeScreenHarness initial={practice()} />)

    await user.click(screen.getByRole('button', { name: 'Send offer' }))
    expect(screen.getByRole('dialog', { name: 'Send this offer?' })).toBeTruthy()
    expect(screen.getByText('idle')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Cancel / Go back' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText('idle')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Send offer' }))
    await user.keyboard('{Escape}')
    expect(screen.getByText('idle')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Send offer' }))
    await user.click(screen.getByRole('button', { name: 'Confirm send offer' }))
    expect(screen.getByText('offered')).toBeTruthy()
  })

  it('keeps the discount amount inside the confirmation modal and does not propose until confirmed', async () => {
    const user = userEvent.setup()
    const stored = lockAndShip(practice())
    render(<TradeScreenHarness initial={stored} startRole="seller" />)

    await user.click(screen.getByText('More options ▾'))
    await user.click(screen.getByRole('button', { name: 'Request discount' }))
    expect(screen.getByRole('dialog', { name: 'Propose this discount?' })).toBeTruthy()
    expect(screen.getByLabelText('Discount (sats)')).toBeTruthy()
    expect(screen.getByText('handoff')).toBeTruthy()
    await user.clear(screen.getByLabelText('Discount (sats)'))
    await user.type(screen.getByLabelText('Discount (sats)'), '15000')
    expect(document.querySelector('[data-partial-refund-ledgers="true"]')).toBeTruthy()
    expect(screen.getByText('Buyer receives')).toBeTruthy()
    expect(screen.getByText('Seller receives')).toBeTruthy()
    expect(screen.getByText('Partial refund')).toBeTruthy()
    expect(screen.getByText('Remaining item payment')).toBeTruthy()
    await user.clear(screen.getByLabelText('Discount (sats)'))
    await user.type(screen.getByLabelText('Discount (sats)'), '42000')
    expect(screen.getByText('10% item discount')).toBeTruthy()
    expect(screen.getByText('90% item payment')).toBeTruthy()
    await user.clear(screen.getByLabelText('Discount (sats)'))
    await user.type(screen.getByLabelText('Discount (sats)'), '15000')
    await user.click(screen.getByRole('button', { name: 'Confirm discount' }))
    expect(screen.getByText(/Proposed .* partial refund/)).toBeTruthy()
    expect(document.querySelector('[data-partial-refund-ledgers="true"]')).toBeTruthy()
    expect(screen.getByText(/Waiting on the other person/)).toBeTruthy()
  })

  it('shows the stacked partial-refund ledger on the incoming review card and accept modal', async () => {
    const user = userEvent.setup()
    let stored = lockAndShip(practice())
    stored = applyLocalAction(stored, null, 'seller', 'trade.split_propose', {
      buyerSats: stored.trade.payoff.happy.buyer + 15_000,
      sellerSats: stored.trade.payoff.happy.seller - 15_000,
    }).stored
    render(<TradeScreenHarness initial={stored} startRole="buyer" />)

    expect(screen.getByText(/Proposed .* partial refund/)).toBeTruthy()
    expect(screen.getByText('Buyer receives')).toBeTruthy()
    expect(screen.getByText('Seller receives')).toBeTruthy()
    expect(document.querySelector('[data-deposit-ledger="buyer-payout"]')).toBeTruthy()
    expect(document.querySelector('[data-deposit-ledger="seller-payout"]')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: /Approve .* discount & release/ }))
    expect(screen.getByRole('dialog', { name: /Approve the .* discount and release/ })).toBeTruthy()
    expect(document.querySelector('.trade-confirm [data-partial-refund-ledgers="true"]')).toBeTruthy()
    expect(screen.getAllByText('Partial refund').length).toBeGreaterThan(0)
    expect(document.querySelector('.trade-confirm-header')).toBeTruthy()
    expect(document.querySelector('.trade-confirm-body [data-partial-refund-ledgers="true"]')).toBeTruthy()
    expect(document.querySelector('.trade-confirm-actions')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Cancel / Go back' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Confirm approve split' })).toBeTruthy()
  })

  it('does not advance the trade when switching practice-mode views', async () => {
    const user = userEvent.setup()
    const stored = lockAndShip(practice())
    render(<TradeScreenHarness initial={stored} />)
    expect(screen.getByText('handoff')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Seller' }))
    expect(screen.getByText('handoff')).toBeTruthy()
    expect(screen.getByText(/Your next step · Seller/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Buyer' }))
    expect(screen.getByText('handoff')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Release payment' })).toBeTruthy()
  })
})
