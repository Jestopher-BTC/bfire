import type { IWallet } from '@arkade-os/sdk'
import { ensureReservedCoinsReady, reservedV03Coins, v03DeskLoaded } from './v03Reserved'
import { walletSpendableView } from './v03Spend'
import { isLightningAddress } from '../lib/lightning'
import { ARKADE_NETWORK, type ArkadeNetworkName } from '../protocol/constants'
import { arkadeRuntimeConfig, type ArkadeRuntimeMode } from './config'
import { isPendingSwapOpen, loadPendingSwaps, upsertPendingSwap, type PendingSwapRecord } from './recoveryStore'
import { diagLog } from '../lib/diagLog'
import { sanitizeSwapLogText } from './swapLog'
import { swapInQuote } from '../lib/bolt11'
import { invoiceFromLightningAddress } from './lnurlPay'
import { isInvoiceExpiredFailure, solverExpiryErrorMessage } from './invoiceExpiry'
import {
  swapInProgressFromUpdate,
  type SwapInProgress,
  type SwapInUpdateLike,
} from './swapInProgress'

export type SwapAdapterMode = 'live' | 'mock'

export interface LightningReceiveRequest {
  invoice: string
  amountSats: number
  netSats: number
  invoiceSats: number
  feeSats: number
  mode: SwapAdapterMode
  swapId?: string
}

export interface LightningPayResult {
  txid: string
  mode: SwapAdapterMode
  swapId?: string
}

export interface SwapRecordView {
  id: string
  status: string
  amountSats?: number
  invoice?: string
  refundLocktime?: number
  preimageHash?: string
}

export interface LightningPayQuote {
  destination: string
  invoice: string
  receiveSats: number
  walletCostSats: number
  feeSats: number
}

export interface SwapAdapter {
  readonly mode: SwapAdapterMode
  readonly network: ArkadeNetworkName
  receiveLightning(amountSats: number): Promise<LightningReceiveRequest>
  payLightning(invoiceOrLud16: string, amountSats?: number): Promise<LightningPayResult>
  quotePayLightning?(invoiceOrLud16: string, amountSats?: number): Promise<LightningPayQuote>
  listSwaps(): Promise<SwapRecordView[]>
  recoverSwap(id: string): Promise<SwapRecordView>
  watchSwapIn?(swapId: string, listener: (progress: SwapInProgress) => void): () => void
  dispose(): Promise<void>
}

interface LiveSwapClient {
  ready: Promise<void>
  receive(options: { via: 'lightning'; amount: bigint }): Promise<{
    artifact?: { bolt11?: string }
    id?: string
    swap?: { id?: string }
  }>
  pay(destination: string, options?: { maxFee?: { amount: bigint; asset: unknown } }): Promise<{
    kind: string
    txid?: string
    swap?: { id: string }
  }>
  markets(): Promise<Array<{ pair?: string; solver?: string }>>
  quote(input: {
    via?: 'lightning'
    to?: string
    amount?: bigint
    amountOn?: 'give' | 'take'
  }): Promise<{
    fee?: { amount?: bigint }
    give?: { amount?: bigint }
    take?: { amount?: bigint }
    expiresAt?: number
  }>
  swaps(filter?: unknown): Promise<Array<Record<string, unknown>>>
  recover(swapId: string): Promise<unknown>
  onUpdate(fn: (update: SwapInUpdateLike & { swap: { id?: string } }) => void): () => void
  start(): Promise<void>
  stop(): Promise<void>
}

/** Documented mainnet Lightning solver card. The public registry does not list this solver yet. */
export const MAINNET_LIGHTNING_CARD = {
  version: 0,
  name: 'beta-solver',
  discovery_pubkey: '66422c952f8dcb96e4d0c3f049cd1e265b8461b916d9913c65c2494b64b4e3ce',
  transports: {
    nostr: {
      relays: ['wss://nostr.arkade.sh'],
    },
  },
  markets: [
    {
      base_asset: { id: 'arkade:bitcoin/slip44:0', name: 'Bitcoin', ticker: 'BTC', decimals: 8 },
      quote_asset: { id: 'bolt11:bitcoin/slip44:0', name: 'Bitcoin', ticker: 'BTC', decimals: 8 },
      fee_bps: 35,
      min_base_amount: '335',
      max_base_amount: '400000',
      min_quote_amount: '335',
      max_quote_amount: '400000',
    },
  ],
  sig: 'b58e03f81b9533b9c76c16d170d7b092b9c67da77a5361c19b447e8f56086302667a49a620aa42beeeb6646c19de41744711b5561015a153a7feaaf9976e1912',
}

export function swapDiscoveryFor(network: ArkadeNetworkName) {
  if (network === 'bitcoin') {
    return { localCards: [{ card: MAINNET_LIGHTNING_CARD, network: 'bitcoin' as const }] }
  }
  return undefined
}

export { invoiceFromLightningAddress }

function persistSwap(record: PendingSwapRecord): void {
  const previous = loadPendingSwaps().find((item) => item.id === record.id)
  upsertPendingSwap(record)
  if (!previous || previous.status !== record.status) {
    diagLog('arkade', 'swap-status', {
      swapId: record.id,
      direction: record.direction,
      status: record.status,
      previousStatus: previous?.status,
      amountSats: record.amountSats,
    })
  }
}

function logSwapFailure(event: string, error: unknown, data: Record<string, unknown> = {}): void {
  const message = error instanceof Error ? error.message : String(error ?? 'Lightning swap failed')
  diagLog('arkade', event, { ...data, error: sanitizeSwapLogText(message) }, 'error')
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000)
}

function amountFromUnknown(value: unknown): number | undefined {
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'number') return value
  return undefined
}

function viewFromUnknown(raw: Record<string, unknown>): SwapRecordView {
  const id = String(raw.id ?? raw.swapId ?? '')
  const status = String(raw.status ?? raw.outcome ?? 'pending')
  const take = raw.take && typeof raw.take === 'object' ? (raw.take as { amount?: unknown }) : undefined
  const artifact = raw.artifact && typeof raw.artifact === 'object' ? (raw.artifact as { bolt11?: unknown }) : undefined
  const amount = raw.amount ?? raw.amountSats ?? take?.amount
  const invoice =
    typeof raw.invoice === 'string'
      ? raw.invoice
      : typeof raw.bolt11 === 'string'
        ? raw.bolt11
        : typeof artifact?.bolt11 === 'string'
          ? artifact.bolt11
          : undefined
  return {
    id,
    status,
    amountSats: amountFromUnknown(amount),
    invoice,
    refundLocktime: typeof raw.refundLocktime === 'number' ? raw.refundLocktime : undefined,
    preimageHash: typeof raw.preimageHash === 'string' ? raw.preimageHash : undefined,
  }
}

function persistSwapInProgress(progress: SwapInProgress): void {
  const previous = loadPendingSwaps().find((item) => item.id === progress.id)
  if (!previous) return
  const status =
    progress.phase === 'credited'
      ? 'claimed'
      : progress.phase === 'expired'
        ? 'lapsed'
        : progress.phase === 'failed'
          ? 'failed'
          : progress.phase === 'waiting'
            ? previous.status === 'pending'
              ? 'pending'
              : progress.outcome
            : progress.outcome
  persistSwap({
    ...previous,
    invoice: progress.invoice ?? previous.invoice,
    status,
    updatedAt: nowSec(),
  })
}

function mockAdapter(network: ArkadeNetworkName): SwapAdapter {
  return {
    mode: 'mock',
    network,
    async receiveLightning(amountSats) {
      const invoice = `lnbcrt${amountSats * 10}n1bfiredemomockinvoice`
      const swapId = `swap-in-${nowSec()}-${amountSats}`
      persistSwap({
        id: swapId,
        direction: 'in',
        invoice,
        amountSats,
        netSats: amountSats,
        status: 'pending',
        createdAt: nowSec(),
        updatedAt: nowSec(),
      })
      return {
        invoice,
        amountSats,
        ...swapInQuote(amountSats, invoice),
        mode: 'mock',
        swapId,
      }
    },
    async payLightning(_invoiceOrLud16, amountSats) {
      const swapId = `mock-swap-${Date.now()}`
      persistSwap({
        id: swapId,
        direction: 'out',
        amountSats: amountSats ?? 0,
        status: 'settled',
        createdAt: nowSec(),
        updatedAt: nowSec(),
      })
      return { txid: swapId, mode: 'mock', swapId }
    },
    async quotePayLightning(invoiceOrLud16, amountSats) {
      const receiveSats = amountSats ?? 0
      const feeSats = Math.ceil((receiveSats * 35) / 10_000)
      return {
        destination: invoiceOrLud16,
        invoice: invoiceOrLud16,
        receiveSats,
        walletCostSats: receiveSats + feeSats,
        feeSats,
      }
    },
    async listSwaps() {
      return []
    },
    async recoverSwap(id) {
      return { id, status: 'refunded' }
    },
    watchSwapIn() {
      return () => {}
    },
    async dispose() {},
  }
}

function solverError(error: unknown): Error {
  if (isInvoiceExpiredFailure(error)) return new Error(solverExpiryErrorMessage(error))
  const message = error instanceof Error ? error.message : 'Lightning solver unreachable'
  if (/invoice[_ ]expired|invoice expired/i.test(message)) return new Error(solverExpiryErrorMessage(error))
  if (/Lightning Address|BOLT11 invoice/i.test(message)) {
    return error instanceof Error ? error : new Error(message)
  }
  if (/solver|unreachable|network|fetch|timeout|ECONN/i.test(message)) {
    return new Error(`Lightning solver unreachable: ${message}`)
  }
  return error instanceof Error ? error : new Error(message)
}

async function liveAdapter(input: {
  wallet: IWallet
  network: ArkadeNetworkName
}): Promise<SwapAdapter> {
  const swap = await import('@arkade-os/swap')
  const repository =
    typeof indexedDB === 'undefined'
      ? new swap.InMemoryAssetSwapRepository()
      : new swap.IndexedDbAssetSwapRepository()
  const client = swap.createSwapClient({
    wallet: v03DeskLoaded() || reservedV03Coins().size > 0 ? walletSpendableView(input.wallet) : input.wallet,
    repository,
    discovery: swapDiscoveryFor(input.network),
  }) as unknown as LiveSwapClient
  await client.ready
  try {
    await client.start()
  } catch {
    // start() is best-effort; receive/pay still surface solver errors.
  }
  for (const pending of loadPendingSwaps().filter(isPendingSwapOpen)) {
    try {
      await client.recover(pending.id)
    } catch (error) {
      // Resume is best-effort; the trade and payout screens can retry recovery.
      logSwapFailure('swap-recover', error, { swapId: pending.id, status: pending.status, amountSats: pending.amountSats })
    }
  }

  return {
    mode: 'live',
    network: input.network,
    async receiveLightning(amountSats) {
      try {
        const request = await client.receive({ via: 'lightning', amount: BigInt(amountSats) })
        const invoice = request.artifact?.bolt11
        if (!invoice) throw new Error('Swap client did not return a Lightning invoice')
        const swapId = request.id ?? request.swap?.id ?? `swap-in-${nowSec()}`
        const quote = swapInQuote(amountSats, invoice)
        persistSwap({
          id: swapId,
          direction: 'in',
          invoice,
          amountSats: quote.invoiceSats,
          netSats: quote.netSats,
          status: 'pending',
          createdAt: nowSec(),
          updatedAt: nowSec(),
        })
        return { invoice, amountSats, ...quote, mode: 'live', swapId }
      } catch (error) {
        logSwapFailure('swap-in-create', error, { amountSats })
        throw solverError(error)
      }
    },
    async payLightning(invoiceOrLud16, amountSats) {
      try {
        const destination = isLightningAddress(invoiceOrLud16)
          ? await invoiceFromLightningAddress(invoiceOrLud16, amountSats ?? 0)
          : invoiceOrLud16
        const swapSdk = await import('@arkade-os/swap')
        const result = await client.pay(destination, {
          maxFee: { amount: 500n, asset: swapSdk.btcOn('arkade', input.network) },
        })
        const swapId = result.swap?.id ?? result.txid ?? `swap-out-${nowSec()}`
        persistSwap({
          id: swapId,
          direction: 'out',
          invoice: destination,
          amountSats: amountSats ?? 0,
          status: result.kind === 'payment' ? 'settled' : result.kind || 'pending',
          createdAt: nowSec(),
          updatedAt: nowSec(),
        })
        return {
          txid: result.txid ?? result.swap?.id ?? 'swap-submitted',
          mode: 'live',
          swapId,
        }
      } catch (error) {
        logSwapFailure('swap-pay', error, { amountSats: amountSats ?? 0 })
        throw solverError(error)
      }
    },
    async quotePayLightning(invoiceOrLud16, amountSats) {
      try {
        const destination = isLightningAddress(invoiceOrLud16)
          ? await invoiceFromLightningAddress(invoiceOrLud16, amountSats ?? 0)
          : invoiceOrLud16
        const quote = await client.quote({ to: destination })
        const feeSats = Number(quote.fee?.amount ?? 0n)
        const receiveSats = Number(quote.take?.amount ?? BigInt(amountSats ?? 0))
        const walletCostSats = Number(quote.give?.amount ?? BigInt(receiveSats + feeSats))
        return {
          destination: invoiceOrLud16,
          invoice: destination,
          receiveSats,
          walletCostSats,
          feeSats,
        }
      } catch (error) {
        throw solverError(error)
      }
    },
    async listSwaps() {
      try {
        const rows = await client.swaps()
        const views = rows.map(viewFromUnknown)
        const existing = new Map(loadPendingSwaps().map((item) => [item.id, item]))
        for (const view of views) {
          if (!view.id) continue
          const previous = existing.get(view.id)
          persistSwap({
            id: view.id,
            direction: previous?.direction ?? 'out',
            amountSats: view.amountSats ?? previous?.amountSats ?? 0,
            netSats: previous?.netSats,
            invoice: view.invoice ?? previous?.invoice,
            refundLocktime: view.refundLocktime ?? previous?.refundLocktime,
            preimageHash: view.preimageHash ?? previous?.preimageHash,
            status: view.status,
            createdAt: previous?.createdAt ?? nowSec(),
            updatedAt: nowSec(),
          })
        }
        return views
      } catch (error) {
        logSwapFailure('swap-list', error)
        throw solverError(error)
      }
    },
    async recoverSwap(id) {
      try {
        await client.recover(id)
        const rows = await client.swaps()
        const found = rows.map(viewFromUnknown).find((item) => item.id === id)
        const previous = loadPendingSwaps().find((item) => item.id === id)
        persistSwap({
          id,
          direction: previous?.direction ?? 'out',
          amountSats: found?.amountSats ?? previous?.amountSats ?? 0,
          netSats: previous?.netSats,
          invoice: found?.invoice ?? previous?.invoice,
          refundLocktime: found?.refundLocktime ?? previous?.refundLocktime,
          preimageHash: found?.preimageHash ?? previous?.preimageHash,
          status: found?.status ?? 'recovering',
          createdAt: previous?.createdAt ?? nowSec(),
          updatedAt: nowSec(),
        })
        const outcome = found ?? { id, status: 'recovering' }
        diagLog('arkade', 'swap-recover', {
          swapId: id,
          status: outcome.status,
          amountSats: outcome.amountSats ?? previous?.amountSats ?? 0,
        })
        return outcome
      } catch (error) {
        logSwapFailure('swap-recover', error, { swapId: id, status: loadPendingSwaps().find((item) => item.id === id)?.status })
        throw solverError(error)
      }
    },
    watchSwapIn(swapId, listener) {
      const emit = (update: SwapInUpdateLike & { swap?: { id?: string } }) => {
        const id = String(update.swap?.id ?? '')
        if (id !== swapId) return
        const progress = swapInProgressFromUpdate(swapId, update)
        persistSwapInProgress(progress)
        listener(progress)
      }
      const unsubscribe = client.onUpdate(emit)
      void client
        .swaps()
        .then((rows) => {
          const found = rows.find((row) => String(row.id ?? '') === swapId)
          if (!found) return
          emit({
            swap: {
              id: swapId,
              outcome: typeof found.outcome === 'string' ? found.outcome : undefined,
              failure: typeof found.failure === 'string' ? found.failure : undefined,
              artifact:
                found.artifact && typeof found.artifact === 'object'
                  ? (found.artifact as { bolt11?: string })
                  : undefined,
            },
            outcome: typeof found.outcome === 'string' ? found.outcome : typeof found.status === 'string' ? found.status : 'open',
            status: typeof found.status === 'string' ? found.status : undefined,
            failure: typeof found.failure === 'string' ? found.failure : undefined,
          })
        })
        .catch(() => {
          // The live onUpdate stream remains the source of truth if this snapshot read fails.
        })
      return unsubscribe
    },
    async dispose() {
      await client.stop()
    },
  }
}

export async function createSwapAdapter(input: {
  wallet?: IWallet
  network?: ArkadeNetworkName
  mode?: ArkadeRuntimeMode | SwapAdapterMode
} = {}): Promise<SwapAdapter> {
  const config = arkadeRuntimeConfig({
    network: input.network ?? ARKADE_NETWORK,
    mode: input.mode === 'mock' ? 'demo' : input.mode,
  })
  if (config.mode === 'demo' || input.mode === 'mock') {
    return mockAdapter(config.network)
  }
  if (!input.wallet) {
    throw new Error('Live Lightning swaps need an Arkade wallet on Bitcoin mainnet or Mutinynet')
  }
  await ensureReservedCoinsReady()
  return liveAdapter({ wallet: input.wallet, network: config.network })
}
