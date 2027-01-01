import type { TradeRecord } from '../state/v03/record'
import type { RelayActionStatus } from './relayAction'

export interface V03RelayAction extends RelayActionStatus {
  recipient: string
}

let current: V03RelayAction | null = null
const listeners = new Set<() => void>()

export function v03RelayAction(): V03RelayAction | null {
  return current
}

export function subscribeV03RelayAction(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function noteV03RelayAction(next: V03RelayAction | null): void {
  current = next
  for (const listener of listeners) listener()
}

export function resetV03RelayActionForTests(): void {
  noteV03RelayAction(null)
}

/** A chat line is sent only after v0.3 publish returns: two relay acks, or one ack and the grace period. */
export function v03ChatTick(record: TradeRecord, lineId: string, mine: boolean): 'sent' | 'seen' | null {
  if (!mine) return null
  const sent = record.sent.find((item) => item.rumor.id === lineId)
  if (!sent || sent.sentAt <= 0) return null
  const seen = record.received.some((message) => message.re === lineId)
  return seen ? 'seen' : 'sent'
}
