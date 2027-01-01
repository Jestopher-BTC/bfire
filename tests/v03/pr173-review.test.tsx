/**
 * @vitest-environment jsdom
 * Proof tests for PR #173 at 2301348. These fail on that commit and should pass after the findings are fixed.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { ChangeSheet } from '../../src/components/v03/ChangeSheet'
import { setPriceUnit } from '../../src/lib/priceUnit'
import { bondParams } from '../../src/ark/bondEscrow1/terms'
import { Table } from './desks'
import { makeWorld, type World } from './world'

/** The live price decides between dollars and sats. Fix it, so that the result does not depend on the network. */
vi.mock('../../src/state/BtcPrice', async (original) => ({
  ...(await original<typeof import('../../src/state/BtcPrice')>()),
  useBtcPrice: () => ({ usdPerBtc: null }),
  BtcPriceProvider: ({ children }: { children: unknown }) => children,
}))

vi.setConfig({ testTimeout: 120_000 })

let w: World
beforeAll(async () => { w = await makeWorld() })

describe('PR 173 claim 4 leftover early payout', () => {
  it('does not propose an early payout after the price is put back and the extra chip is gone', async () => {
    setPriceUnit('sats')
    const t = new Table(w)
    await t.lock()
    const summary = await t.seller.view()
    const agreement = summary.trade.agreement!
    const before = bondParams(agreement)
    const onAsk = vi.fn()
    const user = userEvent.setup()
    render(<BtcPriceProvider><ChangeSheet summary={summary} busy={false} offline={false} onAsk={onAsk} /></BtcPriceProvider>)
    await user.click(screen.getByRole('button', { name: /A different price/ }))
    const box = screen.getByLabelText('Price in sats')
    await user.clear(box)
    await user.type(box, String(agreement.price + 5_000))
    await user.click(screen.getByRole('button', { name: /The extra/ }))
    await user.clear(box)
    await user.type(box, String(agreement.price))

    expect(screen.queryByRole('button', { name: /The extra/ })).toBeNull()
    const ask = screen.getByRole('button', { name: /Ask the buyer/ }) as HTMLButtonElement
    if (!ask.disabled) await user.click(ask)
    const sent = onAsk.mock.calls[0]?.[0] as { amend?: { price: number; params: { buyerDeposit: number; advance?: number } } } | undefined
    if (sent?.amend) {
      expect(sent.amend.price + sent.amend.params.buyerDeposit).toBe(agreement.price + before.buyerDeposit)
      expect(sent.amend.params.advance ?? before.advance).toBe(before.advance)
    } else {
      expect(ask.disabled).toBe(true)
    }
    cleanup()
  })
})
