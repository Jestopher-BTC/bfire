import type { Role, TradeState } from '../types'
import { currentUserStep, isTradeFinished, waitingOnRole } from './tradeGuide'

export type GavinFace = 1 | 2 | 3

export function isGavinTrade(trade: TradeState): boolean {
  return trade.listing.scenarioId === 'gavin'
}

/** What Gavin says beside the real trade screen. He explains the step. The screen itself holds every button and amount. */
export function gavinSays(trade: TradeState, role: Role): { line: string; face: GavinFace } {
  const buyer = role === 'buyer'
  if (isTradeFinished(trade)) {
    if (trade.stage === 'canceled') return { face: 1, line: 'Called off, and we both got every cent back. That is always there if a deal feels wrong.' }
    if (trade.stage === 'closed' || trade.stage === 'partial') {
      return {
        face: 3,
        line: buyer
          ? 'Done! You paid for the wheel and your deposit came back. A real purchase works just like this.'
          : 'Done! You got paid and your deposit came back. A real sale works just like this.',
      }
    }
    return { face: 1, line: 'That one is over. Want to try again?' }
  }
  if (trade.cancelRequest || trade.splitRequest) return { face: 1, line: 'Hmm. Give me a second to look at that.' }

  const step = currentUserStep(trade)
  if (step === 1) {
    if (trade.stage === 'idle') return { face: 2, line: 'That is my wagon wheel. Pick how you want to get it, then send me an offer. It costs nothing to ask.' }
    return buyer
      ? { face: 1, line: 'Got your offer. Let me think it over.' }
      : { face: 2, line: 'I want your wagon wheel, and that is my offer. You can say yes or no. Nothing is owed yet.' }
  }
  if (step === 2) {
    return waitingOnRole(trade, role)
      ? { face: 1, line: 'Your part is in. Now I put in mine.' }
      : {
          face: 2,
          line: buyer
            ? 'We do not know each other, so we both put money in a box that neither of us can open alone. You put in the price and a deposit. I put in a deposit too.'
            : 'We do not know each other, so we both put money in a box that neither of us can open alone. I put in the price and a deposit. You put in a deposit too.',
        }
  }
  if (trade.shipped) {
    return buyer
      ? { face: 2, line: 'You have the wheel. Look it over first. Once you pay, it is final. If something is wrong, tap Something is wrong and ask me for a lower price.' }
      : { face: 1, line: 'Nice wheel. Let me check it, then I pay you.' }
  }
  if (buyer) {
    return trade.deliveryReady
      ? { face: 1, line: 'Got it. I am on my way with the wheel.' }
      : { face: 2, line: 'The money is safe in the box. Tell me where to meet you. Pick a public place, in daylight.' }
  }
  return trade.deliveryReady
    ? { face: 2, line: 'Meet me there and hand me the wheel. Then tell the app that you handed it over.' }
    : { face: 1, line: 'The money is safe in the box. Let me find us a good place to meet.' }
}
