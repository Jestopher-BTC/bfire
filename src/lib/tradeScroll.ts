import { currentUserStep } from './tradeGuide'
import type { TradeState } from '../types'

/** Stage, primary step, and lock/handoff flags. Chat and balance ticks leave this unchanged. */
export function tradeProgressKey(trade: TradeState): string {
  return [
    trade.stage,
    String(currentUserStep(trade)),
    trade.shipped ? '1' : '0',
    trade.buyerBoarded ? '1' : '0',
    trade.sellerBoarded ? '1' : '0',
  ].join('|')
}

export function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function scrollWindowToTop(): void {
  const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth'
  try {
    window.scrollTo({ top: 0, behavior })
  } catch {
    window.scrollTo(0, 0)
  }
}
