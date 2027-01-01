/** What the connection light shows. The dot is the result of communication. The ring shows each relay. */
export type Light = 'good' | 'wait' | 'bad'

export interface ConnectionLight {
  light: Light
  /** Plain words for the same thing, because color alone is not enough. */
  words: string
}

/** A short gap is normal when a page opens or a laptop wakes. */
export const LOST_GRACE_MS = 8_000
/** A failed send stays red until a send works, but not for longer than this. */
export const FAILED_SEND_MS = 5 * 60_000
/** One open relay can carry a message. Two make it likely that the other person gets it. */
const SAFE_RELAYS = 2

interface Send { ok: number; at: number }
let lastSend: (Send & { ticket: number }) | null = null
let tickets = 0
const watchers = new Set<() => void>()

function setLastSend(send: typeof lastSend): void {
  lastSend = send
  for (const tell of watchers) tell()
}

/** Takes a ticket when an attempt starts. The order does not depend on the clock, which can step back. */
export function startSend(): number {
  return ++tickets
}

/**
 * Record-only: how many relays took the last message. It never changes how a message goes out.
 * The newest attempt counts, so a slow result of an older one is ignored.
 */
export function noteSend(ok: number, targets: number, ticket = startSend()): void {
  if (targets > 0 && (!lastSend || ticket >= lastSend.ticket)) setLastSend({ ok, at: Date.now(), ticket })
}

/** One more relay took a message after its result was noted. It counts only while that attempt is still the last one. */
export function noteLateRelay(ticket: number): void {
  if (lastSend?.ticket === ticket) setLastSend({ ...lastSend, ok: lastSend.ok + 1, at: Date.now() })
}

export function onSendResult(tell: () => void): () => void {
  watchers.add(tell)
  return () => void watchers.delete(tell)
}

export function lastSendResult(): Send | null {
  return lastSend
}

export function resetLastSendForTests(): void {
  setLastSend(null)
}

export function connectionLight(input: {
  online: boolean
  connected: number
  total: number
  /** For how long no relay was open. */
  lostForMs: number
  send: Send | null
  now: number
}): ConnectionLight {
  const { online, connected, total, lostForMs, send, now } = input
  if (!online) return { light: 'bad', words: 'You are offline. BFire reconnects by itself.' }
  if (connected === 0) {
    return lostForMs >= LOST_GRACE_MS
      ? { light: 'bad', words: 'BFire cannot connect. It keeps trying.' }
      : { light: 'wait', words: 'Connecting' }
  }
  if (send && send.ok === 0 && now - send.at < FAILED_SEND_MS) return { light: 'bad', words: 'Your last message did not go out.' }
  if (connected < Math.min(SAFE_RELAYS, total)) return { light: 'wait', words: 'The connection is weak. Messages can be slow.' }
  return { light: 'good', words: 'Everything is working' }
}
