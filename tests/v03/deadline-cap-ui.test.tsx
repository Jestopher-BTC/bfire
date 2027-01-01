/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { ChangeSheet } from '../../src/components/v03/ChangeSheet'
import { setPriceUnit } from '../../src/lib/priceUnit'
import { bondParams } from '../../src/ark/bondEscrow1/terms'
import { deadlineWhenWords, latestDeadlineSec } from '../../src/ark/bondEscrow1/deadlineCap'
import { Table } from './desks'
import { makeWorld, type World } from './world'

vi.mock('../../src/state/BtcPrice', async (original) => ({
  ...(await original<typeof import('../../src/state/BtcPrice')>()),
  useBtcPrice: () => ({ usdPerBtc: null }),
  BtcPriceProvider: ({ children }: { children: unknown }) => children,
}))

vi.setConfig({ testTimeout: 120_000 })

let w: World
beforeAll(async () => { w = await makeWorld() })
afterEach(() => cleanup())

describe('capped more-time picker', () => {
  it('caps the picker at the latest safe deadline and disables +1 day when that is past the cap', async () => {
    setPriceUnit('sats')
    const t = new Table(w)
    const id = await t.lock()
    const summary = await t.seller.view()
    const deadline = bondParams(summary.trade.agreement!).deadline
    // 18 hours of extension room: +1 day is past the cap.
    const expiry = deadline + 2 * 86_400 + 18 * 3600
    summary.record.fundsExpireAt = expiry
    const latest = latestDeadlineSec(expiry)
    render(<BtcPriceProvider><ChangeSheet summary={summary} busy={false} offline={false} onAsk={vi.fn()} /></BtcPriceProvider>)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /More time/ }))
    const picker = screen.getByLabelText('New deadline') as HTMLInputElement
    expect(picker.max).toBeTruthy()
    expect(screen.getByText(new RegExp(`Latest possible deadline: ${deadlineWhenWords(latest)}`))).toBeTruthy()
    expect(screen.getByText(/Can extend by up to 18 h/)).toBeTruthy()
    expect((screen.getByRole('button', { name: '1 day' }) as HTMLButtonElement).disabled).toBe(true)
    expect(id).toBe(summary.record.id)
  })

  it('disables a later deadline when the coins leave no room', async () => {
    setPriceUnit('sats')
    const t = new Table(w)
    await t.lock()
    const summary = await t.seller.view()
    const deadline = bondParams(summary.trade.agreement!).deadline
    summary.record.fundsExpireAt = deadline + 2 * 86_400
    render(<BtcPriceProvider><ChangeSheet summary={summary} busy={false} offline={false} onAsk={vi.fn()} /></BtcPriceProvider>)
    expect(screen.queryByRole('button', { name: /More time/ })).toBeNull()
    expect(screen.getByText(/Latest possible deadline:/)).toBeTruthy()
    expect(screen.getByText(/we keep 2 days to get your money out safely/)).toBeTruthy()
  })
})
