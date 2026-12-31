/**
 * The fee-raise rule of a defense. The watcher and the app both use it, so the two cannot become different.
 *
 * The raised rate belongs to one transaction. Only Bitcoin's fee reasons raise it. A refused fee leaves the record.
 * An uncertain answer stays. The next try comes after 5 minutes. After one day at the limit, a step may use all but
 * 1 sat for each vB of the later steps.
 */
import { FeeTooLow, defendExit, type Bitcoin, type ExitPlan, type ExitStep, type FeeOptions, type FeeWallet } from './exit'

export const FEE_DAY = 86_400
export const FEE_RETRY = 300
/** After this time without a block for a step, pay a higher fee. */
export const FEE_SLOW = 3_600
export const FEE_RAISE = 1.5

/** The step that waits for a block, and the fee rate that this device gave it. */
export interface FeeWait {
  txid: string
  since: number
  rate: number
}

/** Bitcoin refused a fee for this transaction, so its next one pays at least `rate`. */
export interface FeeFloor {
  txid: string
  rate: number
  since: number
}

export interface FeeRaiseState {
  waiting?: FeeWait
  floor?: FeeFloor
}

/**
 * One exit step, with the same raise rule as the watcher.
 * Publish, payout, fallback and defense all use this, so a low fee or a pin cannot stop only one of them.
 */
export async function raiseStep(input: {
  run: (fees: FeeWallet, options: FeeOptions) => Promise<ExitStep>
  fees: FeeWallet
  state: FeeRaiseState
  now: number
  maxFee: number
  feeRate: () => Promise<number | undefined>
}): Promise<ExitStep> {
  const { fees, state, now, maxFee } = input
  let used = 0
  const wallet: FeeWallet = {
    bumpAnchor: (hex, rate) => {
      used = rate
      return fees.bumpAnchor(hex, rate)
    },
    paid: fees.paid,
  }
  /**
   * A refusal must raise the rate. An attacker can send our next transaction first, with a large fee transaction that
   * pays just less than what confirms. Bitcoin then takes ours only if it pays more in total.
   */
  const attempt = async (options: FeeOptions): Promise<ExitStep> => {
    const { floor } = state
    try {
      // After one day at its limit, this step can also use the money of the later steps. Without it, they never start.
      const result = await input.run(wallet, { maxFee, ...options, ...(floor ? { floor: { txid: floor.txid, rate: floor.rate, last: now - floor.since >= FEE_DAY } } : {}) })
      if (result.kind === 'published') delete state.floor
      return result
    } catch (error) {
      if (error instanceof FeeTooLow) {
        const { txid, rate, needed } = error
        state.floor = { txid, rate: Math.max(needed ?? 0, rate * FEE_RAISE), since: floor?.txid === txid ? floor.since : now }
        // Try again soon, and not after one more hour.
        if (state.waiting) state.waiting.since = now - FEE_SLOW + FEE_RETRY
      }
      throw error
    }
  }
  let step = await attempt({})
  if (step.kind === 'waiting') {
    const { txid } = step
    if (state.waiting?.txid !== txid) state.waiting = { txid, since: now, rate: 0 }
    if (now - state.waiting.since >= FEE_SLOW) {
      const rate = Math.max((await input.feeRate()) ?? 1, state.waiting.rate * FEE_RAISE)
      state.waiting.since = now
      step = await attempt({ rate, replace: true })
    }
  }
  if (step.kind === 'published') state.waiting = { txid: step.txid, since: now, rate: used }
  else if (step.kind !== 'waiting' && step.kind !== 'costly') delete state.waiting
  return step
}

/**
 * One defense step, with the same raise rule as the watcher.
 * `used` is the rate of the last `bumpAnchor` of this call, so a published step can record it.
 */
export async function defendWithRaise(input: {
  plan: ExitPlan
  bitcoin: Bitcoin
  fees: FeeWallet
  state: FeeRaiseState
  now: number
  maxFee: number
  feeRate: () => Promise<number | undefined>
}): Promise<ExitStep> {
  const { plan, bitcoin, fees, state, now, maxFee, feeRate } = input
  return raiseStep({
    run: (wallet, options) => defendExit(plan, bitcoin, wallet, options),
    fees, state, now, maxFee, feeRate,
  })
}

/** A share of the trade value, but never more than what remains for this day. */
export function defenseMaxFee(value: number, spent: number, dayFees: number, today: number, share: number): number {
  return Math.min(value * share, spent + Math.max(0, dayFees - today))
}
