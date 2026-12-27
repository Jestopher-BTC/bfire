import type { ArkadeNetworkName } from '../protocol/constants'

export interface LightningSolverLimits {
  minSats: number
  maxSats: number
  feeBps: number
}

/** Matches the pinned mainnet `beta-solver` card: 335–400,000 sats at 35 bps. */
export const DEFAULT_LIGHTNING_SOLVER_LIMITS: LightningSolverLimits = {
  minSats: 335,
  maxSats: 400_000,
  feeBps: 35,
}

export function lightningSolverLimitsFor(
  _network: ArkadeNetworkName = 'bitcoin',
  override?: Partial<LightningSolverLimits>,
): LightningSolverLimits {
  return {
    minSats: override?.minSats ?? DEFAULT_LIGHTNING_SOLVER_LIMITS.minSats,
    maxSats: override?.maxSats ?? DEFAULT_LIGHTNING_SOLVER_LIMITS.maxSats,
    feeBps: override?.feeBps ?? DEFAULT_LIGHTNING_SOLVER_LIMITS.feeBps,
  }
}

/** Conservative solver fee in sats, rounded up so quotes never understate cost. */
export function solverFeeSats(amountSats: number, feeBps = DEFAULT_LIGHTNING_SOLVER_LIMITS.feeBps): number {
  if (!Number.isInteger(amountSats) || amountSats <= 0) return 0
  return Math.ceil((amountSats * feeBps) / 10_000)
}

export function swapOutWalletCost(receiveSats: number, feeBps = DEFAULT_LIGHTNING_SOLVER_LIMITS.feeBps): number {
  return receiveSats + solverFeeSats(receiveSats, feeBps)
}

export function clampSwapAmount(
  amountSats: number,
  limits: LightningSolverLimits = DEFAULT_LIGHTNING_SOLVER_LIMITS,
): number {
  if (!Number.isInteger(amountSats) || amountSats <= 0) return 0
  return Math.min(limits.maxSats, Math.max(limits.minSats, amountSats))
}

export function isInvoiceExpiredFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /invoice[_ ]expired|invoice expired|expires too quickly/i.test(message)
}

export function isBudgetFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  const name = error instanceof Error ? error.name : ''
  return (
    name === 'InsufficientFunds' ||
    /insufficient[- ]?(balance|funds)|not enough|over[- ]budget|dust change|330-sat|change rule|wallet (pays|cost)|exceeds (the )?balance/i.test(
      message,
    )
  )
}

export function isLiquidityFailure(error: unknown): boolean {
  if (isInvoiceExpiredFailure(error) || isBudgetFailure(error)) return false
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /liquidit|rout(e|ing)|no.?path|timeout|unavailable|max.?fee|amount.*(max|limit)|too large/i.test(message)
}
