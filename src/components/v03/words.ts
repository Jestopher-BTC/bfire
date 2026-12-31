import { formatWhen } from '../../lib/format'

export function whenWords(unix: number): string {
  return formatWhen(unix)
}

export function lastSafeLockWords(lastLockTime: number, now: number): string {
  if (now >= lastLockTime) return 'It is too late to lock this trade safely.'
  return `The last safe time to lock is ${whenWords(lastLockTime)}. After that, this trade ends if the funds are not locked.`
}

export function deadlineWords(deadline: number, now: number): string {
  if (now >= deadline) {
    return `The deadline was ${whenWords(deadline)}. If the traders do not settle, all locked funds go to the fallback and neither trader gets them.`
  }
  return `Settle before ${whenWords(deadline)}. After that, all locked funds go to the fallback and neither trader gets them.`
}

export function faultWords(fault: string | undefined): string | null {
  if (!fault) return null
  return `This trade has a problem: ${fault}`
}

export function stateWords(state: string, reason: string | null, role?: 'buyer' | 'seller'): string {
  if (state === 'offered' && role === 'seller') return 'The buyer sent an offer. Accept or reject it.'
  if (state === 'offered') return 'Waiting for the seller to answer the offer.'
  if (state === 'accepted') return 'The terms are agreed. The funds are not locked yet.'
  if (state === 'locked') return 'The funds are locked.'
  if (state === 'settled') return 'The funds are paid out. This trade is finished.'
  if (state === 'expired') return 'The deadline passed. The fallback took the funds.'
  if (state === 'ended' && reason === 'rejected') return 'This trade ended because the offer was declined or withdrawn.'
  if (state === 'ended' && reason === 'lapsed') return 'This trade ended because time ran out before the funds locked.'
  if (state === 'ended') return 'This trade has ended.'
  return 'This trade is open.'
}
