// File: tests/v03/pr173-r2-cancel-topup.test.ts
/**
 * @vitest-environment jsdom
 * Round 2 proof for PR #173 at 08b4782. Fails on that commit.
 * "Do not add money" spends the buyer's top-up coins, then rejects. If the spend went through but the
 * reject did not (app closed, or the operator call timed out after it took the spend), a second tap
 * throws ("A coin is not available" on the test desks, or "The top-up coins are already spent") before it rejects. The buyer is then stuck on
 * "Add the money now" with no way to release or change the trade, and the seller still sees an open top-up.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { V03TradeScreen } from '../../src/components/v03/TradeScreen'
import { bindV03RuntimeForTests, type V03RuntimeValue } from '../../src/components/v03/runtime'
import { CHAT_EXT, DELIVERY_EXT } from '../../src/protocol/v03/ext'
import { Table } from './desks'
import { makeWorld, type World } from './world'

vi.setConfig({ testTimeout: 120_000 })
vi.mock('../../src/state/BtcPrice', async (original) => ({
  ...(await original<typeof import('../../src/state/BtcPrice')>()),
  useBtcPrice: () => ({ usdPerBtc: null }),
  BtcPriceProvider: ({ children }: { children: unknown }) => children,
}))
vi.mock('../../src/nostr/relays', async (original) => ({
  ...(await original<typeof import('../../src/nostr/relays')>()),
  currentRelayPool: () => ({ listConnectionStatus: () => new Map([['wss://a.example', true]]) }),
}))

let w: World
beforeAll(async () => { w = await makeWorld() })
beforeEach(() => localStorage.clear())
afterEach(() => { cleanup(); vi.restoreAllMocks() })

async function look(t: Table, side: 'buyer' | 'seller', id: string) {
  cleanup()
  const desk = t[side].desk
  bindV03RuntimeForTests({
    desk, trades: await desk.list(), fault: '', restoring: false, backupNeeded: false, user: '11'.repeat(32), seedHex: '22'.repeat(32),
    relays: ['wss://a.example'], refresh: async () => {}, markBackupNeeded: () => {}, clearBackupNeeded: () => {}, saveBackup: async () => '{}',
    restoreBackup: async () => {}, restoreFromSeed: async () => {}, finishRestore: async () => {}, cancelRestore: async () => {},
  } as V03RuntimeValue)
  render(createElement(BtcPriceProvider, null,
    createElement(MemoryRouter, { initialEntries: [`/v03/${id}`] },
      createElement(Routes, null, createElement(Route, { path: '/v03/:id', element: createElement(V03TradeScreen) })))))
  await screen.findByRole('heading', { level: 1 })
}
const headline = () => screen.getByRole('heading', { level: 1 }).textContent

describe('PR 173 round 2: stopping a top-up after a half-finished first try', () => {
  it('still rejects the top-up when the buyer coins were already spent back to the wallet', async () => {
    const t = new Table(w)
    for (const device of [t.buyer, t.seller]) {
      device.extra = { ...device.extra, extensions: new Set([CHAT_EXT, DELIVERY_EXT]) }
      device.restart()
    }
    await t.seller.desk.addListing(t.listing)
    const id = await t.buyer.desk.offer(t.listing, { ...t.terms(), ext: { [CHAT_EXT]: {}, [DELIVERY_EXT]: { method: 'meetup' } } })
    await t.run(async () => (await t.seller.state()) === 'offered')
    t.mint(w.buyer, 40_000, 'b2')
    await t.seller.desk.accept(id)
    await t.run(t.both('locked'))
    await t.run(async () => Boolean((await t.buyer.view()).topUpSupported && (await t.seller.view()).topUpSupported))

    await t.buyer.desk.propose(id, { amend: { price: 120_000, topUp: 20_000 } })
    await t.run(async () => (await t.seller.view()).trade.proposals.length > 0)
    const proposalId = (await t.seller.view()).trade.proposals[0]!.id
    await t.seller.desk.approve(id, proposalId)
    await t.run(async () => {
      await look(t, 'buyer', id)
      return headline() === 'The seller agreed. Add the money now'
    })

    // First tap: the spend of the top-up coins went through, but the reject was never sent.
    await t.buyer.desk.withdrawTopUp(id, proposalId)

    // Second tap on the same button must finish the job.
    await look(t, 'buyer', id)
    await userEvent.click(screen.getByRole('button', { name: 'Do not add money' }))
    await new Promise((resolve) => setTimeout(resolve, 300))
    // At 08b4782 this tap fails in withdrawTopUp ("A coin is not available") and never sends the reject.
    expect(screen.queryByRole('alert')?.textContent ?? '').not.toMatch(/not available|already spent/i)
    await t.run(async () => (await t.seller.view()).trade.proposals.every((item) => item.rejected))
    await look(t, 'buyer', id)
    expect(headline()).toBe('The money is locked. Where will you meet?')
    expect((await t.seller.view()).trade.agreement!.price).toBe(100_000)
  })
})
