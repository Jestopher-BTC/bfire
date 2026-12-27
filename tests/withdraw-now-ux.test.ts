import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import {
  hasWithdrawableWalletBalance,
  shouldPromptWithdrawSettledBalance,
  WITHDRAW_NOW_BODY,
} from '../src/lib/withdrawNow'
import { tradeAwaitingEscrowLock } from '../src/lib/walletBalance'
import type { StoredTrade } from '../src/types'

const listing = sampleListings()[0]

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function liveTrade(tradeId: string): StoredTrade {
  const buyer = keys()
  const seller = keys()
  return createOfferTrade({
    listing: { ...listing, pubkey: seller.pubkey, tradePubkey: seller.pubkey },
    tradeId,
    session: null,
    demo: false,
    userRole: 'buyer',
    actors: {
      buyerSecret: buyer.secret,
      sellerSecret: seller.secret,
      buyerPubkey: buyer.pubkey,
      sellerPubkey: seller.pubkey,
      buyerArkSecret: bytesToHex(generateSecretKey()),
      sellerArkSecret: bytesToHex(generateSecretKey()),
      buyerArkPk: getPublicKey(generateSecretKey()),
      sellerArkPk: getPublicKey(generateSecretKey()),
      buyerTradePubkey: buyer.pubkey,
      sellerTradePubkey: seller.pubkey,
      buyerTradeSecret: buyer.secret,
      sellerTradeSecret: seller.secret,
    },
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
}

describe('withdraw-now settled balance prompts', () => {
  it('explains that BFire is for active trades and Arkade funds have a refresh window', () => {
    expect(WITHDRAW_NOW_BODY).toMatch(/not long-term storage/i)
    expect(WITHDRAW_NOW_BODY).toMatch(/refresh window/i)
    expect(WITHDRAW_NOW_BODY).toMatch(/withdraw settled sats/i)
  })

  it('prompts when live available balance is outside an active lock step', () => {
    let stored = liveTrade('trade_withdraw_now')
    stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
    expect(
      shouldPromptWithdrawSettledBalance({
        sandbox: false,
        balanceSats: 2_000,
        trades: [stored],
      }),
    ).toBe(true)
  })

  it('does not prompt while an active trade still needs unlocked wallet funds to lock', () => {
    let stored = liveTrade('trade_lock_step')
    stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.accept', { sellerArkPk: stored.actors.sellerArkPk }).stored
    expect(tradeAwaitingEscrowLock(stored)).toBe(true)
    expect(
      shouldPromptWithdrawSettledBalance({
        sandbox: false,
        balanceSats: 2_000,
        trades: [stored],
      }),
    ).toBe(false)
  })

  it('does not prompt in practice mode or with a zero balance', () => {
    expect(shouldPromptWithdrawSettledBalance({ sandbox: true, balanceSats: 2_000, trades: [] })).toBe(false)
    expect(shouldPromptWithdrawSettledBalance({ sandbox: false, balanceSats: 0, trades: [] })).toBe(false)
    expect(shouldPromptWithdrawSettledBalance({ sandbox: false, balanceSats: null, trades: [] })).toBe(false)
  })

  it('treats a loaded positive balance as withdrawable and ignores loading or zero', () => {
    expect(hasWithdrawableWalletBalance(2_000)).toBe(true)
    expect(hasWithdrawableWalletBalance(0)).toBe(false)
    expect(hasWithdrawableWalletBalance(null)).toBe(false)
    expect(hasWithdrawableWalletBalance(undefined)).toBe(false)
  })
})
