import type { Trade } from '../../protocol/v03/trade'
import { parseRumor } from '../../protocol/v03/transport'
import type { TradeMessage } from '../../protocol/v03/types'
import type { Sent, TradeRecord } from './record'

const MINUTE = 60
/** Relays can lose or delete a message, so the last step repeats two times each day. */
const DELAYS = [30, 2 * MINUTE, 10 * MINUTE, 30 * MINUTE, 2 * 60 * MINUTE, 12 * 60 * MINUTE]
/** A lock has a window of 10 minutes, so its messages repeat faster at the start. */
const LOCK_DELAYS = [15, 15, 30, 30, 60, 60, 60, 2 * MINUTE, 2 * MINUTE, 2 * MINUTE, 10 * MINUTE, 30 * MINUTE, 2 * 60 * MINUTE, 12 * 60 * MINUTE]
/** A `reject` and an extension message get no answer. Six tries cover more than half a day. */
const WITHOUT_ANSWER = 6
/** After a message that this device already had, its answer goes out again, but not more often than this. */
const REPEAT_ANSWER = 30

export const messageOf = ({ rumor }: Sent): TradeMessage => parseRumor(rumor)!
const lockStep = (message: TradeMessage) => (message.type === 'lock' ? (message.body.contract as { step?: string; attempt?: number; proposal?: string } | undefined) : undefined)

/** Does this message still wait for the other person? */
function waits(sent: Sent, record: TradeRecord, trade: Trade): boolean {
  const message = messageOf(sent)
  const answered = (types: string[]) => record.received.some((m) => m.re === message.id && types.includes(m.type))
  const open = trade.state === 'offered' || trade.state === 'accepted'
  switch (message.type) {
    case 'offer':
      return trade.state === 'offered'
    case 'accept':
      // A restored seller sends its accept again, because the old message and its id are lost.
      return (trade.state === 'accepted' && !answered(['lock'])) || (Boolean(record.restored) && trade.state === 'locked' && sent.tries < WITHOUT_ANSWER)
    case 'lock': {
      const data = lockStep(message) ?? {}
      const { step, attempt } = data
      // Caps and a top-up signature go out after the lock, while the trade is still locked.
      if (step === 'caps') return trade.state === 'locked'
      if (step === 'topup-sign') {
        const proposal = trade.proposals.find((item) => item.id === data.proposal)
        return trade.state === 'locked' && Boolean(proposal && !proposal.rejected)
      }
      const current = record.attempts.at(-1)
      if (!open || !current || current.n !== attempt || current.dead) return false
      // The next step of the other person shows that this one arrived.
      const theirs = record.received.map(lockStep).filter((data) => data?.attempt === attempt).map((data) => data!.step)
      return step === 'coins' ? !theirs.includes('fallback') : step === 'fallback' ? record.role === 'seller' || !theirs.includes('sign') : true
    }
    case 'propose':
    case 'approve': {
      if (trade.state !== 'locked') return false
      const id = message.type === 'propose' ? message.id : message.re
      // A completed amendment closes the proposals before it.
      const proposal = trade.proposals.find((item) => item.id === id)
      return Boolean(proposal && !proposal.rejected && (message.type === 'approve' || !proposal.approved))
    }
    case 'reoffer/1/ask':
      return trade.state === 'locked' && !answered(['reoffer/1/agree', 'reoffer/1/decline', 'reoffer/1/withdraw'])
    case 'reoffer/1/agree':
    case 'reoffer/1/decline':
    case 'reoffer/1/withdraw':
      // Stop once the refund is done. A settled trade must not keep publishing the handshake.
      return trade.state === 'locked'
    default:
      return sent.tries < WITHOUT_ANSWER
  }
}

/** The messages to send now. An answered message is checked again later, because the answer can belong to an older state. */
export function due(record: TradeRecord, trade: Trade, now: number): { waiting: Sent[]; changed: boolean } {
  const ready = record.sent.filter((sent) => sent.nextAt <= now)
  const waiting = ready.filter((sent) => waits(sent, record, trade))
  for (const sent of ready) if (!waiting.includes(sent)) sent.nextAt = now + 10 * MINUTE
  return { waiting, changed: ready.length > 0 }
}

export function sentNow(sent: Sent, now: number) {
  sent.sentAt = now
  const delays = ['accept', 'lock'].includes(messageOf(sent).type) ? LOCK_DELAYS : DELAYS
  sent.nextAt = now + delays[Math.min(sent.tries, delays.length - 1)]!
  sent.tries++
}

/** True when no `reject` or extension message must go out again. */
export const finalWords = (record: TradeRecord): boolean =>
  record.sent.every((sent) => sent.tries >= WITHOUT_ANSWER || ['offer', 'accept', 'lock', 'propose', 'approve', 'reoffer/1/ask', 'reoffer/1/agree', 'reoffer/1/decline', 'reoffer/1/withdraw'].includes(messageOf(sent).type))

/** The other person repeated a message, so the answer of this device did not arrive. */
export function repeatAnswer(record: TradeRecord, message: TradeMessage, now: number) {
  const answer = record.sent.findLast((sent) => messageOf(sent).re === message.id)
    ?? record.sent.findLast((sent) => messageOf(sent).type === message.type)
  if (!answer || now < answer.sentAt + REPEAT_ANSWER) return
  answer.nextAt = Math.min(answer.nextAt, now)
  // A `reject` that used all its tries gets one more.
  answer.tries = Math.min(answer.tries, WITHOUT_ANSWER - 1)
}
