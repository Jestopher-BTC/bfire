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
import { TradeStepper } from '../src/components/TradeStepper'
import { sampleListings } from '../src/sandbox/samples'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import type { HandoffMode, Role, StoredTrade } from '../src/types'

const listing = sampleListings()[0]

afterEach(() => {
  cleanup()
})

function practice(): StoredTrade {
  const buyer = generateSecretKey()
  const seller = generateSecretKey()
  return createOfferTrade({
    listing,
    tradeId: 'trade_chat_ui',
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

function PracticeTradeHarness({ initial }: { initial: StoredTrade }) {
  const [stored, setStored] = useState(initial)
  const [role, setRole] = useState<Role>('buyer')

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
        }}
      />
      <TradeChat trade={stored.trade} role={role} onSend={(text) => act('trade.chat', { text, msgId: `msg_${role}_${text}` })} />
    </MemoryRouter>
  )
}

describe('trade chat and delivery UI', () => {
  it('sends and shows private chat from both practice-mode roles', async () => {
    const user = userEvent.setup()
    let stored = practice()
    stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
    render(<PracticeTradeHarness initial={stored} />)

    expect(screen.getByLabelText('Private trade chat')).toBeTruthy()
    await user.type(screen.getByLabelText('Message'), 'Can we meet Saturday?')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(screen.getByText('Can we meet Saturday?')).toBeTruthy()
    expect(screen.getByText('You')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Seller' }))
    expect(screen.getByText('Can we meet Saturday?')).toBeTruthy()
    expect(screen.getByText('buyer')).toBeTruthy()
    await user.type(screen.getByLabelText('Message'), 'Saturday works.')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(screen.getByText('Saturday works.')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Buyer' }))
    expect(screen.getByText('Saturday works.')).toBeTruthy()
    expect(screen.getByText('Can we meet Saturday?')).toBeTruthy()
  })

  it('walks practice-mode role switching through delivery, fulfillment, and release', async () => {
    const user = userEvent.setup()
    render(<PracticeTradeHarness initial={practice()} />)

    await user.click(screen.getByRole('button', { name: 'Send offer' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Confirm send offer' }))
    await user.click(screen.getByRole('button', { name: 'Seller' }))
    await user.click(screen.getByRole('button', { name: 'Accept' }))
    await user.click(screen.getByRole('button', { name: 'Confirm accept' }))
    await user.click(screen.getByRole('button', { name: /Lock / }))
    await user.click(screen.getByRole('button', { name: 'Confirm lock deposit' }))
    await user.click(screen.getByRole('button', { name: 'Buyer' }))
    await user.click(screen.getByRole('button', { name: /Lock / }))
    await user.click(screen.getByRole('button', { name: 'Confirm lock deposit' }))

    expect(screen.getByRole('button', { name: 'Send delivery details' })).toBeTruthy()
    await user.selectOptions(screen.getByLabelText('Ship or meetup'), 'ship')
    await user.type(screen.getByLabelText('Shipping address and instructions'), '88 Valencia Street')
    await user.click(screen.getByRole('button', { name: 'Send delivery details' }))
    await user.click(screen.getByRole('button', { name: 'Confirm delivery details' }))
    expect(screen.getByText('88 Valencia Street')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Seller' }))
    expect(screen.getByText('88 Valencia Street')).toBeTruthy()
    await user.type(screen.getByLabelText('Tracking number or shipping note'), 'TRACK-88')
    await user.click(screen.getByRole('button', { name: 'Add shipping update (optional)' }))
    await user.click(screen.getByRole('button', { name: 'Confirm handoff' }))

    await user.click(screen.getByRole('button', { name: 'Buyer' }))
    expect(screen.getByText('TRACK-88')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Release payment' }))
    await user.click(screen.getByRole('button', { name: 'Confirm release' }))
    expect(screen.getByText('Trade complete')).toBeTruthy()
  })
})
