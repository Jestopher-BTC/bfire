/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { DepositLedger, PartialRefundLedgers } from '../src/components/DepositLedger'
import { BtcPriceProvider } from '../src/state/BtcPrice'
import { resetBtcPriceCacheForTests } from '../src/lib/btcPrice'

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('bfire:btcUsd', JSON.stringify({ usdPerBtc: 100_000, fetchedAt: Date.now(), source: 'test' }))
  resetBtcPriceCacheForTests()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  resetBtcPriceCacheForTests()
})

function renderLedger(ui: ReactElement) {
  return render(<BtcPriceProvider>{ui}</BtcPriceProvider>)
}

describe('DepositLedger', () => {
  it('stacks buyer item price and refundable bond into a right-aligned addition', () => {
    renderLedger(<DepositLedger role="buyer" itemSats={18_000} bondSats={18_000} />)

    const ledger = screen.getByRole('table', { name: 'Item price plus Refundable bond equals Total to lock' })
    expect(ledger.getAttribute('data-deposit-ledger')).toBe('buyer')
    expect(screen.getByText('Item price')).toBeTruthy()
    expect(screen.getByText('Refundable bond')).toBeTruthy()
    expect(screen.getByText('+')).toBeTruthy()
    expect(screen.getByText('Total to lock')).toBeTruthy()
    expect(screen.getAllByText('~$18.00')).toHaveLength(2)
    expect(screen.getByText('~$36.00')).toBeTruthy()
    expect(screen.getAllByText('18,000 sats')).toHaveLength(2)
    expect(screen.getByText('36,000 sats')).toBeTruthy()
    expect(screen.getByText('Your bond comes back on mutual sign-off')).toBeTruthy()
    expect(ledger.querySelector('.deposit-ledger-rule')).toBeTruthy()
  })

  it('shows the seller matched-bond view without adding the item price', () => {
    renderLedger(<DepositLedger role="seller" itemSats={18_000} bondSats={18_000} locked />)

    expect(screen.getByRole('table', { name: 'Refundable bond is the total locked' })).toBeTruthy()
    expect(screen.queryByText('Item price')).toBeNull()
    expect(screen.queryByText('+')).toBeNull()
    expect(screen.getByText('Refundable bond')).toBeTruthy()
    expect(screen.getByText('Total locked')).toBeTruthy()
    expect(screen.getAllByText('~$18.00')).toHaveLength(2)
    expect(screen.getAllByText('18,000 sats')).toHaveLength(2)
    expect(screen.queryByText('36,000 sats')).toBeNull()
  })

  it('stacks a 10% partial refund as bond plus discount or remaining payment', () => {
    renderLedger(
      <PartialRefundLedgers
        itemSats={18_000}
        buyerBondSats={18_000}
        sellerBondSats={18_000}
        discountSats={1_800}
        tutorial
      />,
    )

    expect(screen.getByText('You (buyer) receive back')).toBeTruthy()
    expect(screen.getByText('Gavin (seller) receives')).toBeTruthy()
    expect(screen.getByRole('table', { name: 'Refundable bond plus 10% item discount equals Returned to you' })).toBeTruthy()
    expect(screen.getByRole('table', { name: "Seller's bond plus 90% item payment equals Paid to seller" })).toBeTruthy()
    expect(screen.getAllByText('+')).toHaveLength(2)
    expect(screen.getByText('10% item discount')).toBeTruthy()
    expect(screen.getByText('90% item payment')).toBeTruthy()
    expect(screen.getByText('Returned to you')).toBeTruthy()
    expect(screen.getByText('Paid to seller')).toBeTruthy()
    expect(screen.getByText("Seller's bond")).toBeTruthy()
    expect(screen.getByText('~$1.80')).toBeTruthy()
    expect(screen.getByText('1,800 sats')).toBeTruthy()
    expect(screen.getByText('~$19.80')).toBeTruthy()
    expect(screen.getByText('19,800 sats')).toBeTruthy()
    expect(screen.getAllByText('~$16.20').length).toBeGreaterThan(0)
    expect(screen.getAllByText('16,200 sats').length).toBeGreaterThan(0)
    expect(screen.getByText('~$34.20')).toBeTruthy()
    expect(screen.getByText('34,200 sats')).toBeTruthy()
    expect(screen.getAllByText('~$18.00')).toHaveLength(2)
    expect(screen.getAllByText('18,000 sats')).toHaveLength(2)
    expect(screen.getByText('Net item cost: ~$16.20 · 16,200 sats')).toBeTruthy()
    expect(
      screen.getByText(
        'Net sale: ~$16.20 · 16,200 sats. Both bonds return in full. Buyer payout + seller payout equals the total locked pot.',
      ),
    ).toBeTruthy()
    expect(document.querySelectorAll('.deposit-ledger-rule')).toHaveLength(2)
    expect(document.querySelector('[data-partial-refund-ledgers="true"]')).toBeTruthy()
  })

  it('uses generic partial-refund labels when the discount is not a clean percent', () => {
    renderLedger(
      <PartialRefundLedgers
        itemSats={420_000}
        buyerBondSats={420_000}
        sellerBondSats={420_000}
        discountSats={15_000}
        viewerRole="buyer"
      />,
    )

    expect(screen.getByText('Buyer receives')).toBeTruthy()
    expect(screen.getByText('Seller receives')).toBeTruthy()
    expect(screen.getByText('Partial refund')).toBeTruthy()
    expect(screen.getByText('Remaining item payment')).toBeTruthy()
    expect(screen.getByText('Returned to you')).toBeTruthy()
    expect(screen.getByText('Paid to seller')).toBeTruthy()
    expect(screen.queryByText('10% item discount')).toBeNull()
  })
})
