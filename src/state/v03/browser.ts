/** Connects the desk to the browser, the relays, the Arkade wallet and the watcher. The screens (package 6) call this. */
import { EsploraProvider, RestIndexerProvider } from '@arkade-os/sdk'
import type { Event as NostrEvent } from 'nostr-tools/pure'
import { fundingCoinFromVtxo } from '../../ark/funding'
import { freeRenewalRemainingSec } from '../../ark/bondEscrow1/feeRule'
import { coinsFreeForWallet, ensureReservedCoinsReady, reservedV03Coins } from '../../ark/v03Reserved'
import type { ManagedArkWallet } from '../../ark/wallet'
import { currentV02TradesAwaitingLock } from '../../lib/v02AwaitingLock'
import type { BondContract } from '../../ark/bondEscrow1/contract'
import { OPERATOR_PINS } from '../../ark/bondEscrow1/pins'
import { BondService } from '../../ark/bondEscrow1/service'
import { bondEscrow1, bondParams } from '../../ark/bondEscrow1/terms'
import { diagLog } from '../../lib/diagLog'
import { currentTabId } from '../../lib/tabId'
import { v03ActionPhase } from '../../lib/relayAction'
import { noteV03RelayAction } from '../../lib/v03RelayAction'
import { onRelayReconnect, publishV03Event, queryEvents, subscribeEvents } from '../../nostr/relays'
import { Desk, type DeskParts, type DeskWallet } from './desk'
import { lazyFeeWallet } from './feeWallet'
import { KeyRing } from './keys'
import { BrowserStore } from './store'

/** Not the operator's own explorer on the main network. A check that the operator can influence proves nothing. */
const EXPLORER = { bitcoin: 'https://mempool.space/api', mutinynet: 'https://mempool.mutinynet.arkade.sh/api' }
/** A sender hides the time of a wrap by up to two days. After a longer absence, the other person still repeats its messages. */
const HISTORY_SEC = 14 * 86_400
const RENEW_WAIT_MS = 2_000
const RENEW_TRIES = 10

function walletFor(wallet: ManagedArkWallet): DeskWallet {
  const lasting = async (until: number) => (await wallet.wallet.getVtxos()).filter(({ expiresAt }) => !until || (expiresAt && expiresAt.getTime() >= until * 1_000))
  return {
    identity: wallet.wallet.identity,
    address: () => wallet.getAddress(),
    async coins(until) {
      if (currentV02TradesAwaitingLock()) {
        throw new Error('Finish the v0.2 funding that is in progress before a v0.3 lock or coin move.')
      }
      const all = await wallet.wallet.getVtxos()
      let coins = await lasting(until)
      if (coins.length < all.length) {
        // Coins that expire too soon can get a new batch first.
        await wallet.renewCoinsExpiringBefore(until)
        for (let i = 0; i < RENEW_TRIES && coins.length < all.length; i++) {
          await new Promise((resolve) => setTimeout(resolve, RENEW_WAIT_MS))
          coins = await lasting(until)
          if (coins.reduce((sum, { value }) => sum + value, 0) >= all.reduce((sum, { value }) => sum + value, 0) * 0.99) break
        }
      }
      return coins.map(fundingCoinFromVtxo)
    },
    renew: (until) => wallet.renewCoinsExpiringBefore(until).then(() => undefined),
    async feeThresholdSec() {
      const info = await wallet.wallet.getOperatorInfo()
      return freeRenewalRemainingSec(info.fees?.intentFee?.offchainInput)
    },
    async refreshOlderCoins(remainingSec, skip) {
      if (currentV02TradesAwaitingLock()) {
        throw new Error('Finish the v0.2 funding that is in progress before a v0.3 lock or coin move.')
      }
      await ensureReservedCoinsReady()
      const held = new Set([...skip, ...reservedV03Coins()])
      const now = Math.floor(Date.now() / 1000)
      const chosen = coinsFreeForWallet(await wallet.wallet.getVtxos()).filter((vtxo) => {
        if (held.has(`${vtxo.txid}:${vtxo.vout}`)) return false
        const expires = vtxo.expiresAt ? Math.floor(vtxo.expiresAt.getTime() / 1000) : 0
        return expires > now && expires - now <= remainingSec
      })
      if (chosen.length === 0) return
      // Single-signer batch: settle only these inputs back to this wallet. Docs: wallet.settle / VtxoManager.renewVtxos.
      // The SDK settles at most 50 virtual outputs in one call.
      const address = await wallet.getAddress()
      for (let start = 0; start < chosen.length; start += 50) {
        const batch = chosen.slice(start, start + 50)
        const amount = batch.reduce((sum, vtxo) => sum + BigInt(vtxo.value), 0n)
        const txid = await wallet.wallet.settle({
          inputs: batch,
          outputs: [{ address, amount }],
        })
        diagLog('arkade', 'vtxo-refresh-older', { txid, remainingSec, count: batch.length })
      }
    },
  }
}

/** The watcher checks the output against these terms (server/watch/README.md). */
export async function askWatcher(url: string, output: { txid: string; vout: number }, contract: BondContract): Promise<void> {
  const { deadline, exitDelay } = bondParams(contract.agreement)
  const response = await fetch(`${url}/watch/v1/trades`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...output, terms: { ...contract.signers, deadline, exitDelay } }), signal: AbortSignal.timeout(25_000),
  })
  if (!response.ok) throw new Error(`The watcher answered ${response.status}`)
}

export function browserDesk(input: { user: string; seedHex: string; wallet: ManagedArkWallet; relays: string[]; watcher?: string; extensions?: ReadonlySet<string> }): Desk {
  const { network } = input.wallet
  if (network !== 'bitcoin' && network !== 'mutinynet') throw new Error('This network has no v0.3 contract')
  const relays = input.relays.filter((url) => /^wss:\/\/[^\s]+$/.test(url))
  if (relays.length === 0) throw new Error('The desk needs the relays of this user')
  const { watcher } = input
  const keys = new KeyRing(input.seedHex)
  const bitcoin = new EsploraProvider(EXPLORER[network], { forcePolling: true })
  const parts: DeskParts = {
    store: new BrowserStore(input.user),
    keys,
    network,
    profiles: new Map([[bondEscrow1.id, bondEscrow1]]),
    relays,
    ...(input.extensions ? { extensions: input.extensions } : {}),
    wallet: walletFor(input.wallet),
    service: (operator) => BondService.connect(operator),
    async publish(wrap, relays, type) {
      const recipient = wrap.tags.find((tag) => tag[0] === 'p')?.[1] ?? ''
      const track = Boolean(type && type !== 'copy')
      const confirmed = new Set<string>()
      const show = (ok: number, returned: boolean) => {
        if (!track || !type) return
        noteV03RelayAction({
          tradeId: recipient,
          recipient,
          type,
          rumorId: wrap.id,
          ok,
          total: relays.length,
          phase: v03ActionPhase(ok, returned),
        })
      }
      show(0, false)
      try {
        const { ok } = await publishV03Event(
          wrap,
          relays,
          undefined,
          undefined,
          type ? { type } : undefined,
          track
            ? {
                onRelay: (relay, accepted) => {
                  if (!accepted) return
                  confirmed.add(relay)
                  show(confirmed.size, false)
                },
              }
            : undefined,
        )
        if (ok.length === 0) throw new Error('No relay took the message')
        show(ok.length, true)
      } catch (error) {
        show(confirmed.size, true)
        throw error
      }
    },
    exit: { indexer: new RestIndexerProvider(OPERATOR_PINS[network][0]!.operator), bitcoin, fees: lazyFeeWallet(keys, network, bitcoin) },
    ...(watcher === undefined ? {} : { watch: (output, contract) => askWatcher(watcher, output, contract) }),
  }
  return new Desk(parts)
}

const CATCH_UP_LOG_MS = 5 * 60_000
let activeDeskStop: (() => void) | null = null

function catchUpLogKey(inboxes: number, wraps: number, failed: number, typeCounts: Record<string, number>): string {
  return JSON.stringify({ inboxes, wraps, failed, typeCounts })
}

/** Runs the desk while the app is open. Call the result to stop it. */
export function runDesk(desk: Desk, onFault: (error: unknown) => void = () => {}): () => void {
  activeDeskStop?.()
  const seen = new Set<string>()
  const open = new Map<string, () => void>()
  let stopped = false
  let busy = false
  let lastCatchUpLogAt = 0
  let lastCatchUpLogKey = ''

  const take = (wrap: NostrEvent) => {
    if (seen.has(wrap.id)) return
    seen.add(wrap.id)
    // A message that was not saved must be able to come again.
    desk.receive(wrap).then((id) => {
      // A wrap the desk did not store must be able to come again in this session.
      if (id) void turn()
      else seen.delete(wrap.id)
    }, (error: unknown) => { seen.delete(wrap.id); onFault(error) })
  }
  const inboxFilter = (key: string, since: number | undefined) => ({ kinds: [1059], '#p': [key], ...(since === undefined ? {} : { since }) })
  /** One-shot catch-up. Gift wraps hide created_at by up to two days, so this must not use a last-seen cursor. */
  const catchUp = async (since: number | undefined) => {
    const inboxes = await desk.inboxes()
    let wraps = 0
    let queried = 0
    let failed = 0
    const typeCounts: Record<string, number> = {}
    for (const { key, relays } of inboxes) {
      if (stopped || relays.length === 0) continue
      queried += 1
      try {
        const found = await queryEvents(inboxFilter(key, since), 4_000, relays)
        wraps += found.length
        for (const wrap of found) {
          const type = await desk.wrapType?.(wrap)
          if (type) typeCounts[type] = (typeCounts[type] ?? 0) + 1
          take(wrap)
        }
      } catch (error) {
        failed += 1
        onFault(error)
      }
    }
    // The v0.2 `catch-up` line walks the trade key. This is the v0.3 inbox walk.
    const key = catchUpLogKey(queried, wraps, failed, typeCounts)
    const now = Date.now()
    if (key !== lastCatchUpLogKey || now - lastCatchUpLogAt >= CATCH_UP_LOG_MS) {
      lastCatchUpLogKey = key
      lastCatchUpLogAt = now
      diagLog('trade', 'v03-catch-up', { inboxes: queried, wraps, failed, typeCounts, tabId: currentTabId() }, failed ? 'warn' : 'info')
    }
  }
  const listen = async () => {
    // A trade can last longer than the usual history. While restoring, ask for every wrap that is still there.
    const restoring = await desk.restoring()
    const full = desk.takeFullCatchUp?.() === true
    const since = restoring || full ? undefined : Math.floor(Date.now() / 1000) - HISTORY_SEC
    // The name must not contain the time, or each turn closes and opens all subscriptions again.
    const wanted = new Map((await desk.inboxes()).map(({ key, relays }) => [`${key} ${relays.join(' ')} ${restoring || full ? 'all' : 'recent'}`, { key, relays }]))
    for (const [id, close] of open) if (!wanted.has(id)) { close(); open.delete(id) }
    for (const [id, { key, relays }] of wanted) {
      if (open.has(id) || stopped || relays.length === 0) continue
      open.set(id, subscribeEvents(inboxFilter(key, since), take, relays).close)
    }
    // Live subscribe misses wraps that arrived while the phone was asleep. Catch-up still has to find them.
    await catchUp(since)
  }
  const turn = async () => {
    if (busy || stopped) return
    busy = true
    try {
      await listen()
      await desk.tick()
    } catch (error) {
      onFault(error)
    } finally {
      busy = false
    }
  }
  // Ask the browser not to delete the trades when the disk is full.
  void globalThis.navigator?.storage?.persist?.().catch(() => false)
  void turn()
  const timer = setInterval(() => void turn(), 5_000)
  const stopReconnect = onRelayReconnect(() => {
    void turn()
  })
  const stop = () => {
    stopped = true
    clearInterval(timer)
    stopReconnect()
    open.forEach((close) => close())
    if (activeDeskStop === stop) activeDeskStop = null
  }
  activeDeskStop = stop
  return stop
}
