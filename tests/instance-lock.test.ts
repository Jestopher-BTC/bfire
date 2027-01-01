/**
 * @vitest-environment jsdom
 *
 * A PWA window and a browser tab share one origin. Only one of them may run
 * the wallet, trade, catch-up, and upload loops.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  INSTANCE_LOCK_NAME,
  createInstanceLockController,
  type InstanceLockMessage,
} from '../src/lib/instanceLock'

function createMemoryLocks() {
  let holder: symbol | null = null
  const waiting: Array<() => void> = []

  async function grant(callback: (lock: unknown) => Promise<void> | void): Promise<void> {
    const token = Symbol('lock')
    holder = token
    try {
      await callback({ name: INSTANCE_LOCK_NAME })
    } finally {
      if (holder === token) holder = null
      const next = waiting.shift()
      next?.()
    }
  }

  return {
    held: () => holder != null,
    async request(
      _name: string,
      options: { ifAvailable?: boolean },
      callback: (lock: unknown) => Promise<void> | void,
    ) {
      if (options?.ifAvailable) {
        if (holder) {
          await callback(null)
          return
        }
        await grant(callback)
        return
      }
      if (!holder) {
        await grant(callback)
        return
      }
      await new Promise<void>((resolve) => {
        waiting.push(() => {
          void grant(callback).then(resolve)
        })
      })
    },
  }
}

function createChannelBus() {
  const listeners = new Set<(event: MessageEvent<InstanceLockMessage>) => void>()
  return {
    open() {
      const self = {
        postMessage(message: InstanceLockMessage) {
          const event = { data: message } as MessageEvent<InstanceLockMessage>
          for (const listener of listeners) listener(event)
        },
        addEventListener(_type: 'message', listener: (event: MessageEvent<InstanceLockMessage>) => void) {
          listeners.add(listener)
        },
        removeEventListener(_type: 'message', listener: (event: MessageEvent<InstanceLockMessage>) => void) {
          listeners.delete(listener)
        },
        close() {
          // Listeners are removed by the controller.
        },
      }
      return self
    },
  }
}

describe('single BFire instance across a PWA window and a tab', () => {
  const controllers: Array<{ stop: () => void }> = []

  afterEach(() => {
    for (const controller of controllers) controller.stop()
    controllers.length = 0
  })

  it('lets the first window lead and blocks the second until Use here instead takes over', async () => {
    const locks = createMemoryLocks()
    const bus = createChannelBus()
    const beats = new Map<string, string>()
    const shared = {
      locks,
      readBeat: () => {
        const raw = beats.get('beat')
        return raw ? (JSON.parse(raw) as { tabId: string; at: number }) : null
      },
      writeBeat: (beat: { tabId: string; at: number } | null) => {
        if (!beat) beats.delete('beat')
        else beats.set('beat', JSON.stringify(beat))
      },
    }

    const pwa = createInstanceLockController({
      ...shared,
      tabId: 'pwa-window',
      channel: bus.open(),
    })
    const tab = createInstanceLockController({
      ...shared,
      tabId: 'browser-tab',
      channel: bus.open(),
    })
    controllers.push(pwa, tab)

    expect(await pwa.start()).toBe('leader')
    expect(await tab.start()).toBe('blocked')
    expect(pwa.role()).toBe('leader')
    expect(tab.role()).toBe('blocked')
    expect(locks.held()).toBe(true)

    expect(await tab.takeOver()).toBe('leader')
    await viWaitFor(() => pwa.role() === 'blocked')
    expect(tab.role()).toBe('leader')
    expect(pwa.role()).toBe('blocked')
  })

  it('falls back to BroadcastChannel when Web Locks are missing', async () => {
    const bus = createChannelBus()
    const beats = new Map<string, string>()
    const shared = {
      locks: null,
      readBeat: () => {
        const raw = beats.get('beat')
        return raw ? (JSON.parse(raw) as { tabId: string; at: number }) : null
      },
      writeBeat: (beat: { tabId: string; at: number } | null) => {
        if (!beat) beats.delete('beat')
        else beats.set('beat', JSON.stringify(beat))
      },
    }
    const pwa = createInstanceLockController({ ...shared, tabId: 'pwa-fallback', channel: bus.open() })
    const tab = createInstanceLockController({ ...shared, tabId: 'tab-fallback', channel: bus.open() })
    controllers.push(pwa, tab)

    expect(await pwa.start()).toBe('leader')
    expect(await tab.start()).toBe('blocked')
    expect(await tab.takeOver()).toBe('leader')
    expect(pwa.role()).toBe('blocked')
  })
})

async function viWaitFor(check: () => boolean, timeoutMs = 1000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('timed out waiting for the other window to yield')
}
