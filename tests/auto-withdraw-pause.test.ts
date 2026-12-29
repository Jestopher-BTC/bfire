import { describe, expect, it } from 'vitest'
import { shouldPauseAutoWithdraw } from '../src/lib/autoWithdraw'
import { sampleListings } from '../src/sandbox/samples'
import type { PendingSwapRecord } from '../src/ark/recoveryStore'
import type { Role, StoredTrade, TradeStage } from '../src/types'

const listing = sampleListings()[0]!

function storedTrade(options: {
  role: Role
  stage: TradeStage | 'expired' | 'funding'
  demo?: boolean
  buyerBoarded?: boolean
  sellerBoarded?: boolean
}): StoredTrade {
  const demo = options.demo ?? false
  return {
    id: `trade_${options.role}_${options.stage}`,
    demo,
    userRole: options.role,
    actors: {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey: 'buyer',
      sellerPubkey: 'seller',
      buyerArkSecret: '',
      sellerArkSecret: '',
      buyerArkPk: '',
      sellerArkPk: '',
    },
    trade: {
      tradeId: `trade_${options.role}_${options.stage}`,
      listing,
      stage: options.stage as TradeStage,
      sandbox: demo,
      buyerLud16: 'buyer@strike.me',
      sellerLud16: 'seller@strike.me',
      buyerArkPk: '',
      sellerArkPk: '',
      buyerBoarded: options.buyerBoarded ?? false,
      sellerBoarded: options.sellerBoarded ?? false,
      flakeDeadline: null,
      timeoutAt: null,
      handoffMode: 'meetup',
      handoffDetails: '',
      partialDelta: 0,
      escrow: null,
      payoff: {
        priceSats: listing.priceSats,
        bondRatio: listing.bondRatio,
        sellerBond: 1_000,
        buyerBond: 1_000,
        buyerLock: listing.priceSats + 1_000,
        totalLocked: listing.priceSats + 2_000,
        happy: { seller: listing.priceSats, buyer: 1_000 },
        cancel: { seller: 1_000, buyer: listing.priceSats + 1_000 },
        forfeit: { donation: 2_000, seller: 0, buyer: listing.priceSats },
      },
      handshake: [],
      log: [],
      invoices: {},
      payouts: {},
      clock: 1,
    },
  }
}

describe('shouldPauseAutoWithdraw', () => {
  it('pauses for an open live trade awaiting the buyer deposit', () => {
    expect(shouldPauseAutoWithdraw([storedTrade({ role: 'buyer', stage: 'accepted' })])).toBe(true)
  })

  it('lets a stranger’s offer pause only the buyer who made it', () => {
    expect(shouldPauseAutoWithdraw([storedTrade({ role: 'buyer', stage: 'offered' })])).toBe(true)
    expect(shouldPauseAutoWithdraw([storedTrade({ role: 'seller', stage: 'offered' })])).toBe(false)
  })

  it('pauses for an open live trade awaiting the seller deposit', () => {
    expect(shouldPauseAutoWithdraw([storedTrade({ role: 'seller', stage: 'accepted' })])).toBe(true)
  })

  it('keeps pausing after this user announces a funding share but before escrow finalizes', () => {
    // `trade.fund_psbt` sets buyerBoarded/sellerBoarded while the coin is still in the wallet.
    for (const stage of ['funding', 'boarding', 'boarded', 'proposed', 'fund_init'] as const) {
      expect(
        shouldPauseAutoWithdraw([
          storedTrade({ role: 'buyer', stage, buyerBoarded: true, sellerBoarded: false }),
        ]),
      ).toBe(true)
      expect(
        shouldPauseAutoWithdraw([
          storedTrade({ role: 'seller', stage, buyerBoarded: false, sellerBoarded: true }),
        ]),
      ).toBe(true)
    }
    expect(
      shouldPauseAutoWithdraw([
        storedTrade({ role: 'buyer', stage: 'boarded', buyerBoarded: true, sellerBoarded: true }),
      ]),
    ).toBe(true)
    expect(
      shouldPauseAutoWithdraw([
        storedTrade({ role: 'seller', stage: 'boarded', buyerBoarded: true, sellerBoarded: true }),
      ]),
    ).toBe(true)
    expect(
      shouldPauseAutoWithdraw([
        storedTrade({ role: 'buyer', stage: 'accepted', buyerBoarded: true, sellerBoarded: false }),
      ]),
    ).toBe(true)
  })

  it('stops pausing once the escrow is locked', () => {
    for (const stage of ['locked', 'handoff', 'rolled'] as const) {
      expect(
        shouldPauseAutoWithdraw([
          storedTrade({ role: 'buyer', stage, buyerBoarded: true, sellerBoarded: true }),
        ]),
      ).toBe(false)
      expect(
        shouldPauseAutoWithdraw([
          storedTrade({ role: 'seller', stage, buyerBoarded: true, sellerBoarded: true }),
        ]),
      ).toBe(false)
    }
  })

  it('does not pause for finished trades', () => {
    for (const stage of ['closed', 'partial', 'canceled', 'expired', 'declined'] as const) {
      expect(shouldPauseAutoWithdraw([storedTrade({ role: 'buyer', stage })])).toBe(false)
    }
  })

  it('does not pause for a demo or practice trade', () => {
    expect(shouldPauseAutoWithdraw([storedTrade({ role: 'buyer', stage: 'accepted', demo: true })])).toBe(false)
  })

  it('pauses while an incoming swap-in is still open', () => {
    const pending: PendingSwapRecord[] = [
      {
        id: 'swap-in-1',
        direction: 'in',
        invoice: 'lnbc30440n1lock',
        amountSats: 3_044,
        status: 'pending',
        createdAt: 1,
        updatedAt: 1,
      },
    ]
    expect(shouldPauseAutoWithdraw([], pending)).toBe(true)
    expect(shouldPauseAutoWithdraw([], [{ ...pending[0]!, status: 'claimed' }])).toBe(false)
  })
})
