/**
 * One BFire window runs the wallet, trades, catch-up, and log upload.
 * A second window on the same origin — including the installed PWA beside a
 * browser tab — waits on this lock instead of starting a parallel loop.
 *
 * navigator.locks is shared across a PWA window and a tab. BroadcastChannel
 * carries the steal request, and is the fallback when Web Locks are missing.
 */
import { currentTabId } from './tabId'

export const INSTANCE_LOCK_NAME = 'bfire.app.instance'
export const INSTANCE_CHANNEL_NAME = 'bfire.app.instance'
export const INSTANCE_BEAT_KEY = 'bfire.app.instance.beat'
const BEAT_MS = 1_500
const STALE_MS = 4_000
const STEAL_WAIT_MS = 2_000

export type InstanceRole = 'pending' | 'leader' | 'blocked'

export interface InstanceLockMessage {
  type: 'steal' | 'held' | 'yield' | 'ping'
  tabId: string
}

export interface InstanceLockController {
  role: () => InstanceRole
  start: () => Promise<InstanceRole>
  takeOver: () => Promise<InstanceRole>
  subscribe: (listener: () => void) => () => void
  stop: () => void
}

interface Beat {
  tabId: string
  at: number
}

interface LockLike {
  request: (
    name: string,
    options: { ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<void> | void,
  ) => Promise<unknown>
}

interface ChannelLike {
  postMessage: (message: InstanceLockMessage) => void
  addEventListener: (type: 'message', listener: (event: MessageEvent<InstanceLockMessage>) => void) => void
  removeEventListener: (type: 'message', listener: (event: MessageEvent<InstanceLockMessage>) => void) => void
  close: () => void
}

export interface InstanceLockDeps {
  tabId?: string
  locks?: LockLike | null
  channel?: ChannelLike | null
  now?: () => number
  readBeat?: () => Beat | null
  writeBeat?: (beat: Beat | null) => void
}

function defaultLocks(): LockLike | null {
  try {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
    if (!locks || typeof locks.request !== 'function') return null
    return locks as unknown as LockLike
  } catch {
    return null
  }
}

function defaultChannel(): ChannelLike | null {
  try {
    if (typeof BroadcastChannel === 'undefined') return null
    return new BroadcastChannel(INSTANCE_CHANNEL_NAME)
  } catch {
    return null
  }
}

function defaultReadBeat(): Beat | null {
  try {
    const raw = localStorage.getItem(INSTANCE_BEAT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Beat>
    if (typeof parsed.tabId !== 'string' || typeof parsed.at !== 'number') return null
    return { tabId: parsed.tabId, at: parsed.at }
  } catch {
    return null
  }
}

function defaultWriteBeat(beat: Beat | null): void {
  try {
    if (!beat) localStorage.removeItem(INSTANCE_BEAT_KEY)
    else localStorage.setItem(INSTANCE_BEAT_KEY, JSON.stringify(beat))
  } catch {
    // A private window can still run as the only instance.
  }
}

export function createInstanceLockController(deps: InstanceLockDeps = {}): InstanceLockController {
  const tabId = deps.tabId ?? currentTabId()
  const locks = deps.locks === undefined ? defaultLocks() : deps.locks
  const channel = deps.channel === undefined ? defaultChannel() : deps.channel
  const now = deps.now ?? (() => Date.now())
  const readBeat = deps.readBeat ?? defaultReadBeat
  const writeBeat = deps.writeBeat ?? defaultWriteBeat

  let role: InstanceRole = 'pending'
  let started = false
  let stopped = false
  let holding = false
  let releaseHold: (() => void) | null = null
  let beatTimer: ReturnType<typeof setInterval> | null = null
  let waiters: Array<(role: InstanceRole) => void> = []
  const listeners = new Set<() => void>()

  function notify(): void {
    for (const listener of listeners) {
      try {
        listener()
      } catch {
        // Role listeners must never break the lock.
      }
    }
    const pending = waiters
    waiters = []
    for (const waiter of pending) waiter(role)
  }

  function setRole(next: InstanceRole): void {
    if (role === next) return
    role = next
    notify()
  }

  function otherBeatFresh(): boolean {
    const beat = readBeat()
    if (!beat || beat.tabId === tabId) return false
    return now() - beat.at < STALE_MS
  }

  function writeOwnBeat(): void {
    writeBeat({ tabId, at: now() })
  }

  function clearOwnBeat(): void {
    const beat = readBeat()
    if (beat?.tabId === tabId) writeBeat(null)
  }

  function startBeat(): void {
    writeOwnBeat()
    if (beatTimer != null) return
    beatTimer = setInterval(() => {
      if (role === 'leader') writeOwnBeat()
    }, BEAT_MS)
  }

  function stopBeat(): void {
    if (beatTimer != null) {
      clearInterval(beatTimer)
      beatTimer = null
    }
    clearOwnBeat()
  }

  function becomeLeader(): void {
    if (stopped) return
    holding = true
    startBeat()
    setRole('leader')
    channel?.postMessage({ type: 'held', tabId })
  }

  function becomeBlocked(): void {
    holding = false
    stopBeat()
    setRole('blocked')
  }

  function release(): void {
    const resume = releaseHold
    releaseHold = null
    holding = false
    resume?.()
  }

  async function holdLock(): Promise<void> {
    await new Promise<void>((resolve) => {
      releaseHold = resolve
    })
  }

  function queueLockWait(): void {
    if (!locks || stopped) return
    void locks.request(INSTANCE_LOCK_NAME, {}, async (lock) => {
      if (stopped || !lock) return
      becomeLeader()
      await holdLock()
    })
  }

  async function tryLocks(): Promise<boolean> {
    if (!locks) return false
    return await new Promise<boolean>((resolve) => {
      let settled = false
      const finish = (value: boolean) => {
        if (settled) return
        settled = true
        resolve(value)
      }
      void locks.request(INSTANCE_LOCK_NAME, { ifAvailable: true }, async (lock) => {
        if (!lock) {
          finish(false)
          return
        }
        becomeLeader()
        finish(true)
        await holdLock()
      }).catch(() => finish(false))
    })
  }

  function onMessage(event: MessageEvent<InstanceLockMessage>): void {
    const message = event.data
    if (!message || typeof message !== 'object' || message.tabId === tabId) return
    if (message.type === 'steal' && role === 'leader') {
      channel?.postMessage({ type: 'yield', tabId })
      release()
      becomeBlocked()
      // Let the waiting window take the lock before this one queues again.
      setTimeout(() => {
        if (!stopped && role !== 'leader') queueLockWait()
      }, 0)
      return
    }
    if ((message.type === 'held' || message.type === 'ping') && role === 'leader') {
      channel?.postMessage({ type: 'held', tabId })
    }
    if (message.type === 'held' && role !== 'leader' && !holding) {
      becomeBlocked()
    }
  }

  async function startFallback(): Promise<InstanceRole> {
    channel?.postMessage({ type: 'ping', tabId })
    await new Promise((resolve) => setTimeout(resolve, 40))
    if (otherBeatFresh()) {
      becomeBlocked()
      startFallbackWatch()
      return role
    }
    becomeLeader()
    startFallbackWatch()
    return role
  }

  let fallbackTimer: ReturnType<typeof setInterval> | null = null
  function startFallbackWatch(): void {
    if (fallbackTimer != null || locks) return
    fallbackTimer = setInterval(() => {
      if (stopped) return
      if (role === 'leader') {
        writeOwnBeat()
        return
      }
      if (!otherBeatFresh()) {
        becomeLeader()
      }
    }, BEAT_MS)
  }

  async function start(): Promise<InstanceRole> {
    if (started) return role
    started = true
    channel?.addEventListener('message', onMessage)
    if (locks) {
      const acquired = await tryLocks()
      if (!acquired) {
        becomeBlocked()
        queueLockWait()
      }
      return role
    }
    return startFallback()
  }

  function isLeader(): boolean {
    return role === 'leader'
  }

  async function takeOver(): Promise<InstanceRole> {
    if (isLeader()) return role
    channel?.postMessage({ type: 'steal', tabId })
    const deadline = now() + STEAL_WAIT_MS
    while (now() < deadline) {
      if (isLeader()) return role
      if (!locks && !otherBeatFresh()) {
        becomeLeader()
        return role
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    if (!isLeader() && locks) {
      const acquired = await tryLocks()
      if (acquired) return role
    } else if (!isLeader()) {
      becomeLeader()
    }
    return role
  }

  function stop(): void {
    stopped = true
    release()
    stopBeat()
    if (fallbackTimer != null) {
      clearInterval(fallbackTimer)
      fallbackTimer = null
    }
    channel?.removeEventListener('message', onMessage)
    try {
      channel?.close()
    } catch {
      // Closing a channel twice must not throw into unload.
    }
    listeners.clear()
  }

  return {
    role: () => role,
    start,
    takeOver,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    stop,
  }
}

let appLock: InstanceLockController | null = null

export function getAppInstanceLock(): InstanceLockController {
  if (!appLock) appLock = createInstanceLockController()
  return appLock
}

export function resetAppInstanceLockForTests(): void {
  appLock?.stop()
  appLock = null
}
