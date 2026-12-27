import { createServer } from 'vite'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
})

try {
  const { computePayoff, isValidPartialDelta, partialPresetDelta } = await server.ssrLoadModule('/src/protocol/payoff.ts')
  const engine = await server.ssrLoadModule('/src/sandbox/engine.ts')
  const { sampleListings } = await server.ssrLoadModule('/src/sandbox/samples.ts')
  const timers = await server.ssrLoadModule('/src/lib/timers.ts')
  const { buildDeadlineIcs } = await server.ssrLoadModule('/src/lib/calendar.ts')

  const listing = sampleListings()[0]
  const payoff = computePayoff(listing.priceSats, listing.bondRatio)

  assert(payoff.cancel.buyer === payoff.buyerLock, 'Mutual cancel must return the buyer full payment')
  assert(payoff.cancel.seller === payoff.sellerBond, 'Mutual cancel must return the seller deposit')
  assert(payoff.cancel.buyer + payoff.cancel.seller === payoff.totalLocked, 'Mutual cancel must return every locked sat')
  assert(payoff.forfeit.donation === payoff.totalLocked, 'Forfeit still donates the locked total')
  assert(payoff.happy.seller === payoff.sellerBond + payoff.priceSats, 'Happy close still pays the seller')

  const discount = partialPresetDelta(listing.priceSats, 25)
  const partial = computePayoff(listing.priceSats, listing.bondRatio, discount)
  assert(isValidPartialDelta(listing.priceSats, discount), '25% preset must be a valid partial refund')
  assert(!isValidPartialDelta(listing.priceSats, 0), 'Zero is not a partial refund')
  assert(!isValidPartialDelta(listing.priceSats, listing.priceSats), 'A full item-price refund is not a partial refund')
  assert(partial.partial.buyer === payoff.buyerBond + discount, 'Buyer partial payout is deposit plus discount')
  assert(partial.partial.seller === payoff.sellerBond + listing.priceSats - discount, 'Seller partial payout is deposit plus remaining price')
  assert(partial.partial.buyer + partial.partial.seller === payoff.totalLocked, 'Partial refund must return every locked sat')

  const actors = engine.createActors(listing)
  let trade = engine.createTrade(listing, actors, 'buyer@wallet.com', 'seller@wallet.com')
  trade = await engine.startBoarding(trade)
  trade = await engine.payBoard(trade, 'buyer')
  trade = await engine.cancelBoarding(trade)
  assert(trade.stage === 'canceled', 'Boarding cancel should finish the trade')
  assert(trade.payouts.buyer === 'buyer@wallet.com', 'Boarding cancel refunds the buyer')
  assert(!trade.payouts.seller, 'Seller had not paid, so there is nothing to refund')

  trade = engine.createTrade(listing, actors, 'buyer@wallet.com', 'seller@wallet.com')
  trade = await engine.startBoarding(trade)
  trade = await engine.payBoard(trade, 'buyer')
  trade = await engine.payBoard(trade, 'seller')
  trade = await engine.proposeTrade(trade, actors)
  trade = await engine.fundInit(trade, actors)
  assert(trade.stage === 'locked', 'Both deposits should lock the trade')

  trade = await engine.requestMutualCancel(trade, actors, 'buyer', "Can't make the meetup")
  assert(trade.cancelRequest?.from === 'buyer', 'Buyer cancel request should be stored')
  assert(trade.handshake.at(-1)?.type === 'trade.cancel_request', 'Cancel request should use the trade message channel')

  let blocked = false
  try {
    await engine.requestPartialRefund(trade, actors, 'seller', discount, 'Scratch')
  } catch {
    blocked = true
  }
  assert(blocked, 'A partial refund cannot be proposed while a cancel request is waiting')

  trade = await engine.withdrawMutualCancel(trade, actors, 'buyer')
  assert(!trade.cancelRequest, 'Withdraw should clear the cancel request')

  trade = await engine.requestMutualCancel(trade, actors, 'seller', 'Shipping cost too high')
  trade = await engine.declineMutualCancel(trade, actors, 'buyer')
  assert(!trade.cancelRequest, 'Keep Trade Going should clear the cancel request')
  assert(trade.stage === 'locked', 'Declining a cancel should leave the trade active')

  blocked = false
  try {
    await engine.requestPartialRefund(trade, actors, 'buyer', 0)
  } catch {
    blocked = true
  }
  assert(blocked, 'A zero-sat partial refund must be rejected')

  trade = await engine.requestPartialRefund(trade, actors, 'buyer', discount, 'Small scratch on the corner')
  assert(trade.partialRequest?.from === 'buyer', 'Buyer partial refund proposal should be stored')
  assert(trade.partialRequest?.delta === discount, 'Proposal should keep the agreed discount')
  assert(trade.handshake.at(-1)?.type === 'trade.partial_request', 'Partial refund proposal should use the trade message channel')
  assert(trade.stage === 'locked', 'A proposal must not close the trade yet')

  blocked = false
  try {
    await engine.requestMutualCancel(trade, actors, 'seller', 'Changed my mind')
  } catch {
    blocked = true
  }
  assert(blocked, 'A cancel cannot be proposed while a partial refund is waiting')

  trade = await engine.withdrawPartialRefund(trade, actors, 'buyer')
  assert(!trade.partialRequest, 'Withdraw should clear the partial refund proposal')

  trade = await engine.requestPartialRefund(trade, actors, 'seller', discount, 'Offer a discount for a delay')
  trade = await engine.declinePartialRefund(trade, actors, 'buyer')
  assert(!trade.partialRequest, 'Decline should clear the partial refund proposal')
  assert(trade.stage === 'locked', 'Declining a partial refund should leave the trade active')

  trade = await engine.requestPartialRefund(trade, actors, 'buyer', discount, 'Small scratch on the corner')
  trade = await engine.agreePartialRefund(trade, actors, 'seller')
  assert(trade.stage === 'partial', 'Agreeing should apply the partial refund')
  assert(trade.partialDelta === discount, 'Settled discount should match the proposal')
  assert(trade.payouts.buyer === 'buyer@wallet.com', 'Buyer partial payout goes to the buyer Lightning Address')
  assert(trade.payouts.seller === 'seller@wallet.com', 'Seller partial payout goes to the seller Lightning Address')
  assert(!trade.payouts.donation, 'Partial refund must not donate funds')
  assert(trade.payoff.partial.buyer === payoff.buyerBond + discount, 'Buyer receives deposit plus discount')
  assert(trade.payoff.partial.seller === payoff.sellerBond + listing.priceSats - discount, 'Seller receives deposit plus remaining price')
  assert(trade.handshake.at(-1)?.type === 'trade.settle', 'Partial refund settles on the cooperative leaf')
  assert(trade.handshake.at(-1)?.payload?.action === 'partial', 'Settle action should be partial')
  assert(!trade.partialRequest, 'Agreeing should clear the proposal')

  trade = engine.createTrade(listing, actors, 'buyer@wallet.com', 'seller@wallet.com')
  trade = await engine.startBoarding(trade)
  trade = await engine.payBoard(trade, 'buyer')
  trade = await engine.payBoard(trade, 'seller')
  trade = await engine.proposeTrade(trade, actors)
  trade = await engine.fundInit(trade, actors)
  const sellerDiscount = partialPresetDelta(listing.priceSats, 10)
  trade = await engine.requestPartialRefund(trade, actors, 'seller', sellerDiscount, 'Shipping delay')
  trade = await engine.agreePartialRefund(trade, actors, 'buyer')
  assert(trade.stage === 'partial', 'Seller offer approved by buyer should apply the partial refund')
  assert(trade.payoff.partial.buyer === payoff.buyerBond + sellerDiscount, 'Buyer still receives deposit plus the seller-offered discount')
  assert(trade.handshake.at(-1)?.from === 'buyer', 'Buyer agreement should settle the cooperative close')

  trade = engine.createTrade(listing, actors, 'buyer@wallet.com', 'seller@wallet.com')
  trade = await engine.startBoarding(trade)
  trade = await engine.payBoard(trade, 'buyer')
  trade = await engine.payBoard(trade, 'seller')
  trade = await engine.proposeTrade(trade, actors)
  trade = await engine.fundInit(trade, actors)
  trade = await engine.requestMutualCancel(trade, actors, 'buyer', "Can't make the meetup")
  trade = await engine.agreeMutualCancel(trade, actors, 'seller')
  assert(trade.stage === 'canceled', 'Agreeing should cancel the trade')
  assert(trade.payouts.buyer === 'buyer@wallet.com', 'Buyer refund goes to the buyer Lightning Address')
  assert(trade.payouts.seller === 'seller@wallet.com', 'Seller refund goes to the seller Lightning Address')
  assert(!trade.payouts.donation, 'Mutual cancel must not donate funds')
  assert(trade.payoff.cancel.buyer === payoff.buyerLock, 'Buyer receives the full payment back')
  assert(trade.payoff.cancel.seller === payoff.sellerBond, 'Seller receives the full deposit back')
  assert(trade.handshake.at(-1)?.type === 'trade.settle', 'Mutual cancel settles on the cooperative leaf')
  assert(trade.handshake.at(-1)?.payload?.action === 'cancel', 'Settle action should be cancel')

  trade = engine.createTrade(listing, actors, 'buyer@wallet.com', 'seller@wallet.com')
  trade = await engine.startBoarding(trade)
  const boardingTimer = timers.readTradeTimer(trade, trade.clock)
  assert(boardingTimer?.kind === 'boarding', 'Boarding trades should show the 12-hour lock timer')
  assert(boardingTimer.label.endsWith('left to lock deposits'), 'Boarding countdown should use plain lock-deposit copy')
  assert(boardingTimer.label.startsWith('12h'), 'A fresh 12-hour boarding countdown should show hours, not mm:ss')
  assert(boardingTimer.remaining === 12 * 60 * 60, 'A fresh boarding trade should start with 12 hours')
  const boardingLow = timers.readTradeTimer(timers.jumpClockToRemaining(trade, 90), trade.clock)
  assert(boardingLow?.runningLow, 'Under 2 minutes should mark the boarding timer as running low')
  assert(timers.dueAlertThresholds(boardingLow).includes('boarding-2m'), 'Boarding should alert under 2 minutes')

  trade = await engine.payBoard(trade, 'buyer')
  trade = await engine.payBoard(trade, 'seller')
  trade = await engine.proposeTrade(trade, actors)
  trade = await engine.fundInit(trade, actors)
  const lockedTimer = timers.readTradeTimer(trade, trade.clock)
  assert(lockedTimer?.kind === 'locked', 'Locked trades should show the escrow deadline timer')
  assert(/left$/.test(lockedTimer.label), 'Locked countdown should end with left')
  assert(!lockedTimer.runningLow, 'A freshly locked 48-hour trade should not already look like the timer is running low')
  const lockedLow = timers.readTradeTimer(timers.jumpClockToRemaining(trade, 23 * 3600), trade.clock)
  assert(lockedLow?.urgency === 'urgent', 'Under 24 hours should use urgent locked-timer styling')
  assert(lockedLow?.runningLow, 'Under 24 hours should mark a 48-hour locked trade as running low')
  assert(timers.dueAlertThresholds(lockedLow, timers.lockedWindowSec(trade)).includes('locked-24h'), 'Locked trades should alert under 24 hours')
  assert(!timers.dueAlertThresholds(lockedTimer, timers.lockedWindowSec(trade)).includes('locked-48h'), 'A 48-hour trade should not fire the 48-hour alert at the start')
  assert(timers.formatCountdownLabel(90 * 60, 'locked') === '1h 30m left', 'Locked timers under a day should stay compact')
  assert(timers.formatCountdownLabel(50 * 60, 'locked') === '50:00 left', 'Locked timers under an hour should tick as mm:ss')
  assert(timers.formatCountdownLabel(2 * 86400 + 3 * 3600, 'locked') === '2d 3h left', 'Locked timers over a day should show days and hours')

  const ics = buildDeadlineIcs(
    {
      tradeId: trade.tradeId,
      title: listing.title,
      deadline: trade.timeoutAt,
      url: `https://bfire.org/trades/${trade.tradeId}`,
    },
    trade.clock,
  )
  assert(ics.includes('BEGIN:VCALENDAR'), 'Calendar reminder should be a valid VCALENDAR')
  assert(ics.includes('BEGIN:VEVENT'), 'Calendar reminder should include the deadline event')
  assert(ics.includes('TRIGGER:-PT24H'), 'Calendar reminder should warn 24 hours before')
  assert(ics.includes('TRIGGER:-PT6H'), 'Calendar reminder should warn 6 hours before')
  const unfolded = ics.replace(/\r\n[ \t]/g, '')
  assert(unfolded.includes(listing.title.replace(/,/g, '\\,')), 'Calendar reminder should include the item title')
  assert(unfolded.includes(`/trades/${trade.tradeId}`), 'Calendar reminder should include the trade URL')
  assert(ics.includes('\r\n'), 'Calendar reminder should use ICS CRLF line endings')

  console.log('smoke ok')
} finally {
  await server.close()
}
