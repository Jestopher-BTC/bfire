import { createServer } from 'vite'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
})

try {
  const { computePayoff } = await server.ssrLoadModule('/src/protocol/payoff.ts')
  const engine = await server.ssrLoadModule('/src/sandbox/engine.ts')
  const { sampleListings } = await server.ssrLoadModule('/src/sandbox/samples.ts')

  const listing = sampleListings()[0]
  const payoff = computePayoff(listing.priceSats, listing.bondRatio)

  assert(payoff.cancel.buyer === payoff.buyerLock, 'Mutual cancel must return the buyer full payment')
  assert(payoff.cancel.seller === payoff.sellerBond, 'Mutual cancel must return the seller deposit')
  assert(payoff.cancel.buyer + payoff.cancel.seller === payoff.totalLocked, 'Mutual cancel must return every locked sat')
  assert(payoff.forfeit.donation === payoff.totalLocked, 'Forfeit still donates the locked total')
  assert(payoff.happy.seller === payoff.sellerBond + payoff.priceSats, 'Happy close still pays the seller')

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

  trade = await engine.withdrawMutualCancel(trade, actors, 'buyer')
  assert(!trade.cancelRequest, 'Withdraw should clear the cancel request')

  trade = await engine.requestMutualCancel(trade, actors, 'seller', 'Shipping cost too high')
  trade = await engine.declineMutualCancel(trade, actors, 'buyer')
  assert(!trade.cancelRequest, 'Keep Trade Going should clear the cancel request')
  assert(trade.stage === 'locked', 'Declining a cancel should leave the trade active')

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

  console.log('smoke ok')
} finally {
  await server.close()
}
