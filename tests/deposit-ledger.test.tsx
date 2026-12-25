/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { DepositLedger } from '../src/components/DepositLedger'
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
})
