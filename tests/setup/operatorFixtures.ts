/**
 * Offline operator fixtures.
 *
 * Unit tests derive scripts from the operator's public `/v1/info` record. Serving a
 * recorded record keeps the suite deterministic in CI and on a plane. Set
 * `BFIRE_LIVE_TESTS=1` to talk to the real operators instead.
 *
 * Keys, exit delay, and checkpoint script are the Mutinynet values recorded in
 * docs/phase3-c1-escrow-spike.md. The mainnet record reuses those keys, so mainnet
 * tests prove script construction, not the identity of the live mainnet signer.
 */
const RECORDED = {
  signerPubkey: '03301078808e4f7bc0dadfe29e34b1df8eaf0108ef06b1722274075ebc107a127a',
  forfeitPubkey: '02dfcaec558c7e78cf3e38b898ba8a43cfb5727266bae32c5c5b3aeb32c558aa0b',
  unilateralExitDelay: '2048',
  boardingExitDelay: '7776256',
  checkpointTapscript: '03080040b27520dfcaec558c7e78cf3e38b898ba8a43cfb5727266bae32c5c5b3aeb32c558aa0bac',
  dust: '330',
  sessionDuration: '60',
  digest: 'fixture',
  version: 'fixture',
}

const INFO: Record<string, Record<string, unknown>> = {
  'https://mutinynet.arkade.sh/v1/info': { ...RECORDED, network: 'mutinynet', vtxoMinAmount: '1', forfeitAddress: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx' },
  'https://arkade.computer/v1/info': { ...RECORDED, network: 'bitcoin', vtxoMinAmount: '330', forfeitAddress: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4' },
}

export const LIVE_TESTS = process.env.BFIRE_LIVE_TESTS === '1'

if (!LIVE_TESTS) {
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const info = INFO[url]
    if (info) return new Response(JSON.stringify(info), { status: 200, headers: { 'Content-Type': 'application/json' } })
    return realFetch(input, init)
  }) as typeof fetch
}

/**
 * Offline relay transport.
 *
 * Without this, any code path that publishes to relays
 * opens real `wss://` sockets. In the jsdom environment a successful
 * connection makes Node's WebSocket dispatch a Node `Event`, which jsdom's
 * `EventTarget` rejects, and the resulting unhandled error fails the run.
 * This stand-in never touches the network and reports "connection failed"
 * asynchronously, the same outcome as an unreachable relay. Tests that need
 * relay behaviour inject their own `RelayClient`. `BFIRE_LIVE_TESTS=1` keeps
 * the real WebSocket.
 */
class OfflineWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  readonly CONNECTING = 0
  readonly OPEN = 1
  readonly CLOSING = 2
  readonly CLOSED = 3
  readonly url: string
  readyState = 0
  onopen: ((event: unknown) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  onclose: ((event: unknown) => void) | null = null
  onmessage: ((event: unknown) => void) | null = null
  private listeners = new Map<string, Set<(event: unknown) => void>>()

  constructor(url: string | URL) {
    this.url = String(url)
    queueMicrotask(() => {
      if (this.readyState === OfflineWebSocket.CLOSED) return
      this.readyState = OfflineWebSocket.CLOSED
      this.emit('error', { type: 'error', target: this })
      this.emit('close', { type: 'close', code: 1006, reason: '', wasClean: false, message: 'offline test: network disabled', target: this })
    })
  }

  private emit(type: string, event: unknown) {
    const handler = (this as unknown as Record<string, unknown>)[`on${type}`]
    if (typeof handler === 'function') (handler as (event: unknown) => void)(event)
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }

  addEventListener(type: string, listener: (event: unknown) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(listener)
  }

  removeEventListener(type: string, listener: (event: unknown) => void) {
    this.listeners.get(type)?.delete(listener)
  }

  send() {
    // Nothing is connected, so outgoing frames are dropped.
  }

  close() {
    this.readyState = OfflineWebSocket.CLOSED
  }
}

if (!LIVE_TESTS) {
  globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket
}

if (typeof window !== 'undefined') {
  window.scrollTo = (() => {}) as typeof window.scrollTo
}
