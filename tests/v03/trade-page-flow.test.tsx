/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { V03TradeScreen } from '../../src/components/v03/TradeScreen'
import { bindV03RuntimeForTests, type V03RuntimeValue } from '../../src/components/v03/runtime'
import { bondParams } from '../../src/ark/bondEscrow1/terms'
import { CHAT_EXT, DELIVERY_EXT } from '../../src/protocol/v03/ext'
import { Table } from './desks'
import { makeWorld, type World } from './world'

vi.setConfig({ testTimeout: 120_000 })

const pool = vi.hoisted(() => ({ open: true }))
/** The live price decides between dollars and sats. Fix it, so that the result does not depend on the network. */
const price = vi.hoisted(() => ({ usd: null as number | null }))
vi.mock('../../src/state/BtcPrice', async (original) => ({
  ...(await original<typeof import('../../src/state/BtcPrice')>()),
  useBtcPrice: () => ({ usdPerBtc: price.usd }),
  BtcPriceProvider: ({ children }: { children: unknown }) => children,
}))
vi.mock('../../src/nostr/relays', async (original) => ({
  ...(await original<typeof import('../../src/nostr/relays')>()),
  currentRelayPool: () => ({ listConnectionStatus: () => new Map([['wss://a.example', pool.open]]) }),
}))

let w: World
beforeAll(async () => { w = await makeWorld() })
beforeEach(() => {
  localStorage.clear()
  pool.open = true
  price.usd = null
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

type Side = 'buyer' | 'seller'

/** Show the real screen for one person, on that person's real desk. */
async function look(t: Table, side: Side, id: string) {
  cleanup()
  const desk = t[side].desk
  bindV03RuntimeForTests({
    desk, trades: await desk.list(), fault: '', restoring: false, backupNeeded: false, user: '11'.repeat(32), seedHex: '22'.repeat(32),
    relays: ['wss://a.example'], refresh: async () => {}, markBackupNeeded: () => {}, clearBackupNeeded: () => {}, saveBackup: async () => '{}',
    restoreBackup: async () => {}, restoreFromSeed: async () => {}, finishRestore: async () => {}, cancelRestore: async () => {},
  } as V03RuntimeValue)
  render(
    <BtcPriceProvider>
      <MemoryRouter initialEntries={[`/v03/${id}`]}>
        <Routes><Route path="/v03/:id" element={<V03TradeScreen />} /></Routes>
      </MemoryRouter>
    </BtcPriceProvider>,
  )
  await screen.findByRole('heading', { level: 1 })
}

const headline = () => screen.getByRole('heading', { level: 1 }).textContent
const click = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }))

async function offered(method: 'ship' | 'meetup' = 'ship') {
  const t = new Table(w)
  for (const device of [t.buyer, t.seller]) {
    device.extra = { ...device.extra, extensions: new Set([CHAT_EXT, DELIVERY_EXT]) }
    device.restart()
  }
  await t.seller.desk.addListing(t.listing)
  const id = await t.buyer.desk.offer(t.listing, { ...t.terms(), ext: { [CHAT_EXT]: {}, [DELIVERY_EXT]: { method } } })
  await t.run(async () => (await t.seller.state()) === 'offered')
  return { t, id }
}

describe('v0.3 trade page, on real desks', () => {
  it('takes a buyer and a seller from offer to paid, with one clear step at a time', async () => {
    const { t, id } = await offered()
    await look(t, 'buyer', id)
    expect(headline()).toBe('Your offer is with the seller')
    expect(screen.getByText('Step 1 of 4: Waiting for the seller')).toBeTruthy()

    await look(t, 'seller', id)
    expect(headline()).toBe('Someone wants to buy this')
    await click('Accept the offer')
    await waitFor(() => expect(headline()).toBe('You said yes. Keep the item for now'))
    await look(t, 'buyer', id)
    await t.run(t.both('locked'))

    await look(t, 'seller', id)
    expect(headline()).toBe('The money is locked. Waiting for the address')
    await look(t, 'buyer', id)
    expect(headline()).toBe('The money is locked. Where should it go?')
    expect(screen.queryByRole('button', { name: /pay/i })).toBeNull()
    await userEvent.type(screen.getByLabelText('Your address'), '14 Market Street')
    await click('Send my address')
    await waitFor(() => expect(headline()).toBe('The money is locked. Waiting for the seller to send it'))
    await t.run(async () => (await t.seller.view()).record.received.some((m) => m.type === 'delivery/1/details'))

    await look(t, 'seller', id)
    expect(headline()).toBe('The money is locked. Send the item')
    expect(screen.getByText('14 Market Street')).toBeTruthy()
    await userEvent.type(screen.getByLabelText('Tracking number, if you have one'), '1Z999')
    await click('I sent it')
    await waitFor(() => expect(headline()).toBe('Sent. Now the buyer checks it'))
    await click('I need something changed')
    await click(/Cancel and refund/)
    expect(screen.getByText('You already sent the item.')).toBeTruthy()
    await t.run(async () => (await t.buyer.view()).record.received.some((m) => m.type === 'delivery/1/handoff'))

    await look(t, 'buyer', id)
    expect(headline()).toBe('Your item is on its way')
    expect(screen.getByText('1Z999')).toBeTruthy()
    await click('It arrived')
    await waitFor(() => expect(headline()).toBe('It is here. Check it before you pay'))
    expect(screen.getByText('Step 4 of 4: Check and pay')).toBeTruthy()
    await click('It is good, pay the seller')
    expect(await t.buyer.state()).toBe('locked')
    await click('Pay the seller')
    await waitFor(() => expect(headline()).toBe('You paid. Waiting for the seller'))

    await t.run(t.both('settled'))
    await look(t, 'buyer', id)
    expect(headline()).toBe('It is yours. Enjoy it')
    await look(t, 'seller', id)
    expect(headline()).toBe('You are paid')
  })

  it('cancels a trade: the request shows both amounts, and each side ends with its own money', async () => {
    const { t, id } = await offered('meetup')
    await t.seller.desk.accept(id)
    await t.run(t.both('locked'))
    await look(t, 'buyer', id)
    expect(headline()).toBe('The money is locked. Where will you meet?')
    await userEvent.type(screen.getByLabelText('Place and time'), 'Library, 3 PM')
    await click('Send the place')
    await waitFor(() => expect(headline()).toBe('Meet the seller and check the item'))
    await click('Something is wrong')
    await click(/Cancel and refund/)
    await userEvent.type(screen.getByLabelText('Tell them why'), 'The screen is cracked')
    await click('Ask the seller')
    await waitFor(() => expect(screen.getByText('You asked to end this trade')).toBeTruthy())
    await t.run(async () => (await t.seller.view()).trade.proposals.length === 1)

    await look(t, 'seller', id)
    expect(headline()).toBe('The buyer asks to cancel')
    expect(screen.getByText('The screen is cracked')).toBeTruthy()
    await click('Agree and end the trade')
    await t.run(t.both('settled'))
    await look(t, 'buyer', id)
    expect(headline()).toBe('Canceled. Your money is back')
  })

  it('changes the price inside the locked money, and pays the extra to the seller now', async () => {
    const { t, id } = await offered()
    await t.seller.desk.accept(id)
    await t.run(t.both('locked'))
    const before = (await t.seller.view()).trade.agreement!
    await look(t, 'seller', id)
    await click('I need something changed')
    await click(/A different price/)
    const box = screen.getByLabelText('Price in sats')
    await userEvent.clear(box)
    await userEvent.type(box, String(before.price + 1_000))
    await click(/The extra/)
    await click('Ask the buyer')
    await t.run(async () => (await t.buyer.view()).trade.proposals.length === 1)
    await look(t, 'buyer', id)
    expect(headline()).toBe('The seller asks for a change')
    expect(screen.getByText(/does not come back, even if you cancel later/)).toBeTruthy()
    await click('Agree to the change')
    await t.run(async () => (await t.buyer.view()).trade.agreement?.price === before.price + 1_000)
    const after = (await t.buyer.view()).trade.agreement!
    expect(bondParams(after).buyerDeposit).toBe(bondParams(before).buyerDeposit - 1_000)
    expect(bondParams(after).advance).toBe(1_000)
    expect(await t.buyer.state()).toBe('locked')
  })

  it('takes a new price in dollars, and still moves exact sats inside the locked money', async () => {
    const { t, id } = await offered()
    await t.seller.desk.accept(id)
    await t.run(t.both('locked'))
    const before = (await t.seller.view()).trade.agreement!
    price.usd = 100_000
    await look(t, 'seller', id)
    expect(screen.getAllByText('~$100 (100,000 sats)').length).toBeGreaterThan(0)
    await click('I need something changed')
    await click(/A different price/)
    const box = screen.getByLabelText('Price in dollars')
    await userEvent.clear(box)
    await userEvent.type(box, '106')
    expect(screen.getByText('106,000 sats')).toBeTruthy()
    await click('Ask the buyer')
    await t.run(async () => (await t.buyer.view()).trade.proposals.length === 1)
    const { action } = (await t.buyer.view()).trade.proposals[0]!
    expect(action.kind === 'amend' && action.next.price).toBe(106_000)
    expect(action.kind === 'amend' && bondParams(action.next).buyerDeposit).toBe(bondParams(before).buyerDeposit - 6_000)
  })

  it('offline: says that the money is locked, and holds every button that moves the trade', async () => {
    const { t, id } = await offered()
    await t.seller.desk.accept(id)
    await t.run(t.both('locked'))
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await look(t, 'buyer', id)
    expect(document.querySelector('[data-v03-strip="offline"]')?.textContent).toMatch(/Your money is still locked/)
    await userEvent.type(screen.getByLabelText('Your address'), 'x')
    expect((screen.getByRole('button', { name: 'Needs internet' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows a message that no relay took as not sent', async () => {
    const { t, id } = await offered()
    await t.seller.desk.accept(id)
    await t.run(t.both('locked'))
    await look(t, 'buyer', id)
    await userEvent.click(document.querySelector('[data-v03-open-chat]') as HTMLElement)
    expect(headline()).toBe('Chat with the seller')
    vi.spyOn(t, 'publish').mockImplementation(() => { throw new Error('no relay took it') })
    await userEvent.type(screen.getByLabelText('Message'), 'Hello')
    await click('Send')
    expect(await screen.findByText('Not sent yet. Trying again')).toBeTruthy()
    // The address of a buyer must not look sent when it is not.
    await click('Back to the trade')
    await userEvent.type(screen.getByLabelText('Your address'), '14 Market Street')
    await click('Send my address')
    vi.spyOn(Date, 'now').mockReturnValue((t.now + 60) * 1000)
    await waitFor(() => expect(document.querySelector('[data-v03-strip="unsent"]')).toBeTruthy(), { timeout: 8_000 })
  })

  async function lockedMeetup(funds = false) {
    const made = await offered('meetup')
    if (funds) made.t.mint(w.buyer, 40_000, 'b2')
    await made.t.seller.desk.accept(made.id)
    await made.t.run(made.t.both('locked'))
    if (funds) await made.t.run(async () => Boolean((await made.t.buyer.view()).topUpSupported && (await made.t.seller.view()).topUpSupported))
    return made
  }
  const askPrice = async (t: Table, side: Side, id: string, to: number) => {
    await look(t, side, id)
    await click(side === 'buyer' ? 'Something is wrong' : 'I need something changed')
    await click(/A different price/)
    await userEvent.clear(screen.getByLabelText('Price in sats'))
    await userEvent.type(screen.getByLabelText('Price in sats'), String(to))
  }

  it('adds money: both agree, and the buyer taps once more before the money moves', async () => {
    const { t, id } = await lockedMeetup(true)
    await askPrice(t, 'seller', id, 130_000)
    await click('Ask the buyer')
    await t.run(async () => (await t.buyer.view()).trade.proposals.length > 0)

    await look(t, 'buyer', id)
    expect(headline()).toBe('The seller asks you to add money')
    expect(document.querySelector('[data-v03-change-rows]')!.textContent).toMatch(/You add.*30,000/)
    await click('Agree to the change')
    await waitFor(() => expect(document.querySelector('[data-v03-topup-waiting]')).toBeTruthy())
    await t.run(async () => {
      await look(t, 'buyer', id)
      return headline() === 'The seller agreed. Add the money now'
    })
    expect((await t.buyer.view()).trade.agreement!.price).toBe(100_000)
    await click(/^Add /)
    await t.run(async () => (await t.buyer.view()).trade.agreement!.price === 130_000 && (await t.seller.view()).trade.agreement!.price === 130_000)
    await look(t, 'buyer', id)
    expect(headline()).toBe('The money is locked. Where will you meet?')
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
    expect(t.balances()).toEqual([70_000, 230_000])
  })

  it('lets the buyer stop a top-up at the last tap, and the old trade continues with no question left', async () => {
    const { t, id } = await lockedMeetup(true)
    await t.buyer.desk.propose(id, { amend: { price: 120_000, topUp: 20_000 } })
    await t.run(async () => (await t.seller.view()).trade.proposals.length > 0)
    await look(t, 'seller', id)
    expect(headline()).toBe('The buyer wants to add money')
    await click('Agree to the change')
    await t.run(async () => {
      await look(t, 'buyer', id)
      return headline() === 'The seller agreed. Add the money now'
    })
    await click('Do not add money')
    await waitFor(() => expect(headline()).toBe('The money is locked. Where will you meet?'))
    await t.run(async () => (await t.seller.view()).trade.proposals.every((item) => item.rejected))
    expect(await t.both('locked')()).toBe(true)
    expect((await t.seller.view()).trade.agreement!.price).toBe(100_000)
    await look(t, 'seller', id)
    expect(document.querySelector('[data-v03-topup-waiting]')).toBeNull()
  })

  it('starts again at a new price only after the buyer agrees, and leads the buyer to the new offer', async () => {
    const { t, id } = await lockedMeetup()
    await t.seller.desk.askReoffer(id, 180_000)
    await look(t, 'seller', id)
    expect(document.querySelector('[data-v03-start-again-asked]')).toBeTruthy()
    await t.run(async () => {
      await look(t, 'buyer', id)
      return headline() === 'The seller asks for a higher price'
    })
    expect(await t.buyer.state()).toBe('locked')
    await click('End and get my money back')
    await waitFor(() => expect(headline()).toBe('You agreed to start again'))
    await t.run(async () => {
      await look(t, 'seller', id)
      return headline() === 'The buyer agreed to start again'
    })
    expect(await t.both('locked')()).toBe(true)
    await click('Refund and start again')
    await t.run(t.both('settled'))
    await look(t, 'buyer', id)
    expect(headline()).toBe('Canceled. Your money is back')
    expect(screen.getByRole('link', { name: /^Offer/ }).getAttribute('href')).toMatch(/^\/l\//)
  })

  it('keeps the trade when the buyer does not want to start again', async () => {
    const { t, id } = await lockedMeetup()
    await t.seller.desk.askReoffer(id, 180_000)
    await t.run(async () => {
      await look(t, 'buyer', id)
      return headline() === 'The seller asks for a higher price'
    })
    await click('No, keep existing terms')
    await waitFor(() => expect(headline()).toBe('The money is locked. Where will you meet?'))
    await t.run(async () => {
      await look(t, 'seller', id)
      return document.querySelector('[data-v03-start-again-declined]') !== null
    })
    expect(await t.both('locked')()).toBe(true)
  })

  it('refunds a buyer in full without a question, and says so to the seller first', async () => {
    const { t, id } = await lockedMeetup()
    await look(t, 'seller', id)
    await click('I need something changed')
    await click(/Cancel and refund/)
    expect(screen.getByText(/does not have to agree to a full refund/)).toBeTruthy()
    await click('Refund the buyer')
    await waitFor(() => expect(screen.getByText('You refunded the buyer')).toBeTruthy())
    await t.run(t.both('settled'))
    await look(t, 'buyer', id)
    expect(headline()).toBe('Canceled. Your money is back')
  })
})
